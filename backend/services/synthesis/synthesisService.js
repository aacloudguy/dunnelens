const usageContext = require('../ai/usageContext');
const { callOpenRouterWithBackoff } = require('../ai/openrouterProvider');
const outlineRepository = require('../../repositories/outlineRepository');
const chapterRepository = require('../../repositories/chapterRepository');
const smartChapterRepository = require('../../repositories/smartChapterRepository');
const semanticChunkRepository = require('../../repositories/semanticChunkRepository');
const bookRepository = require('../../repositories/bookRepository');
const contextBuilder = require('../semantic/contextBuilder');
const retrievalService = require('../semantic/retrievalService');
const aiNormalizer = require('../ai/aiNormalizer');
const aiService = require('../ai/aiService');
const aiRetryGuard = require('../ai/aiRetryGuard');
const { isTimeoutError } = require('../ai/modelCallQueue');
const config = require('../../config');
const { countWords } = require('../../utils/wordCount');
const { maskMath, findMathSpans, restoreBrokenFormulas } = require('../../utils/mathSpans');
const fidelity = require('./fidelity');
const sourceLists = require('./sourceLists');
const sourceNames = require('./names');
const sourceNotes = require('./sourceNotes');
const glossary = require('../lens/glossary');

/** Roadmap 5a: how the model must treat mathematics (added only when the source has some). */
const MATH_NOTATION_RULE = '- Mathematics: the source writes formulas in LaTeX between $…$, $$…$$, \\(…\\) or \\[…\\]. Copy every formula you keep exactly as written, with the same delimiters. Never rewrite a formula in Unicode symbols or in words, and never leave a delimiter unclosed. A display formula ($$…$$ or \\[…\\]) may stand on its own line inside its paragraph; cite the sentence that introduces it.';

/** Figures are copied, never worked out (2026-12-22). */
const FIGURE_RULE = '- Figures: copy each number, unit and range exactly as the source writes it, for the same subject and the same measure. Never round, convert or combine figures. If you are not sure what a figure measures, leave it out.';

class PreLLMValidationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'PreLLMValidationError';
    this.details = details;
  }
}
const { getDatabase } = require('../../db/database');

// "[Source 3]", "[Sources 1, 2]", "[Source 1; Source 2]", "[Sources 1 and 2]", "[Source 4–6]".
const SOURCE_TAG = /\[Sources?\s+(?:Sources?|and|&|[\d\s,;–-])+\]/gi;

/** The source numbers a sentence cites, from every form of source tag. */
function citedSourceNumbers(text) {
  const out = [];
  for (const m of String(text || '').matchAll(SOURCE_TAG)) {
    const body = m[0];
    for (const r of body.matchAll(/(\d+)\s*[–-]\s*(\d+)|(\d+)/g)) {
      if (r[3]) out.push(parseInt(r[3], 10));
      else {
        const a = parseInt(r[1], 10);
        const b = parseInt(r[2], 10);
        for (let n = a; n <= b && n - a < 50; n++) out.push(n);
      }
    }
  }
  return out;
}

/** The text a reader sees: no source tags, title marker or INSUFFICIENT marker. */
function stripMarkers(text) {
  return String(text || '')
    .replace(SOURCE_TAG, '')
    .replace(/\s*\[INSUFFICIENT_M[^\]]*\]/gi, '')
    .replace(/\[Source\s*$/i, '')
    .trim();
}

/** Text cut off by the token limit, without its unfinished last sentence. */
function upToLastSentence(text) {
  const end = [...text.matchAll(/[.!?]["”’)]?(?:\s*\[Sources?[^\]]*\])*(?=\s|$)|\[Sources?[^\]]*\]\.?(?=\s|$)/gi)].pop();
  return end ? text.slice(0, end.index + end[0].length) : text;
}

/** A chapter row's metadata as stored (a JSON string). */
function previousMetadata(chapter) {
  const m = chapter && (chapter.metadata_json !== undefined ? chapter.metadata_json : chapter.metadata);
  return typeof m === 'string' ? m : JSON.stringify(m || {});
}

/** Plain words for a chapter the model could not write. */
function modelFailureMessage(reason) {
  if (reason === 'only_notes') {
    return 'This part of the book has only notes that name sources, so there is nothing to compress. You can read them in Research.';
  }
  if (reason === 'provider_timeout') {
    return 'The language model took too long to answer, so this chapter was not compressed. Try again; if it keeps happening, check the model in Settings → Language model.';
  }
  return 'The language model did not answer, so this chapter was not compressed. Check the model in Settings → Language model, then try again.';
}

/** Kinds of book that may tell a story (books.content_type). */
const STORY_TYPES = new Set(['novel', 'fiction', 'narrative']);

/** How a list is written, so that it is stored and shown as one (aiNormalizer). */
const LIST_RULE = '- Lists: write a list of the source as a list. First a sentence that says what it lists, and whose advice, plan or view it is when it is one ("The authors recommend that the Navy:"), ending with a colon and its [Source N] (once: not also at the end of the paragraph before); then an empty line; then one line for each item, starting with "- " (or "1. ", "2. " when the source numbers them), and an empty line after the last. Put each item in the fewest words that keep its point, its terms and its figures: do not copy a long item word for word. An item with a name starts with the name in bold and a colon. End each item with [Source N]. An item is one line, however much it holds; never make it a paragraph. Three or fewer short items may be one sentence instead. Everything that is not a list stays in paragraphs.';

const KEEP_RULE = `ALWAYS KEEP:
- Every term the source introduces, with the meaning the source gives it.
- Every distinct claim, argument, cause and effect, condition, exception and piece of evidence.
- Every figure, with what it measures.
- Every list the source makes, with all its items, in the source's order. Its writer collected them for the reader.
- Named people, organizations, places, laws and works, with the role the source gives them.
- What kind of statement it is. A guess, a question, an "if", an opinion or a recommendation must not turn into a fact: say whose it is.`;

/** In a story what matters is what happens, not every fact on the page (trial of 2026-12-27). */
const STORY_RULE = `WHEN THE SOURCE TELLS A STORY, with characters and scenes, these rules decide what stays:
- Keep what happens and why: events, decisions, discoveries, what characters want, learn, believe and tell each other, and what changes between them. A turning point or revelation always stays, stated plainly.
- Keep who says or thinks it. A character's guess, plan or "if" stays a guess, plan or "if".
- Keep named people and places, and the terms and figures the story turns on.
- Leave out stage business: gestures, equipment being handled, treatments and doses, readings, clothing, the look of a room. Keep such a detail, or a figure, only when something in the story turns on it.
- Tell it as connected narrative in which one thing leads to the next, not as a list of observations.`;

/** Whether people speak in the text: at least three spoken phrases in a thousand words. */
function hasDialogue(chunks) {
  const text = chunks.map((c) => c.textContent || c.content || c.text_content || '').join('\n');
  const spoken = text.match(/["“][^"“”\n]{12,}?[,.!?…—]["”]/g) || [];
  return spoken.length >= Math.max(3, (countWords(text) / 1000) * 3);
}

/**
 * Room for the answer, in tokens: enough for a chapter as long as its source, since nothing but
 * the source sets its length. About 3 characters a token, as for the context window.
 */
function outputBudget(sourceMaterial) {
  return Math.min(8000, Math.max(2000, Math.ceil(sourceMaterial.length / 3) + 500));
}

class SynthesisService {
  /**
   * Synthesize an editorial chapter across source materials.
   * Input: (outlineId, chapterId, options) or ({ outlineId, chapterId, ...options })
   */
  async synthesizeChapter(arg1, arg2, arg3 = {}) {
    let outlineId, chapterId, options;
    if (typeof arg1 === 'object' && arg1 !== null) {
      outlineId = arg1.outlineId;
      chapterId = arg1.chapterId;
      options = arg1;
    } else {
      outlineId = arg1;
      chapterId = arg2;
      options = arg3 || {};
    }

    const outline = outlineRepository.getById(outlineId);
    if (!outline) {
      throw new Error(`Editorial outline not found: ${outlineId}`);
    }

    const chapter = outline.chapters.find((c) => (
      c.chapterId === chapterId ||
      c.id === chapterId ||
      (typeof c.chapterId === 'string' && c.chapterId.endsWith(`-${chapterId}`)) ||
      (typeof c.id === 'string' && c.id.endsWith(`-${chapterId}`))
    ));
    if (!chapter) {
      throw new Error(`Chapter ${chapterId} not found in outline ${outlineId}`);
    }

    const targetSmartId = chapter.chapterId || chapter.id || chapterId;
    const claimed = smartChapterRepository.claimForSynthesis(targetSmartId);
      if (!claimed) {
        console.log(`[SynthesisService] Chapter ${targetSmartId} not pending or already claimed; skipping`);
        return { skipped: true };
      }

    try {
      return await this._executeSynthesizeChapter(outline, chapter, targetSmartId, options);
    } catch (err) {
      if (smartChapterRepository.getById(targetSmartId)) {
        const existing = smartChapterRepository.getById(targetSmartId);
        let existingMeta = {};
        try {
          existingMeta = typeof existing.metadata_json === 'string'
            ? JSON.parse(existing.metadata_json)
            : (existing.metadata || {});
        } catch {}
        if (!err.chapterSettled && (existing.status !== 'failed' || !existingMeta.fallback_reason)) {
          smartChapterRepository.update(targetSmartId, {
            status: 'failed',
            metadata_json: { error: err.message, failedAt: new Date().toISOString() },
          });
        }
      }
      throw err;
    }
  }

  /**
   * Manually resynthesize an existing smart chapter (status 'failed' or 'pending', or 'generated' if force: true).
   * Reuses the chapter's planned_source_section_ids without re-planning or re-slicing.
   *
   * @param {string} targetSmartId
   * @param {Object} [options={}]
   * @returns {Promise<Object>}
   */
  async resynthesizeChapter(targetSmartId, options = {}) {
    const smartChapter = smartChapterRepository.getById(targetSmartId);
    if (!smartChapter) {
      const err = new Error(`Smart chapter not found: ${targetSmartId}`);
      err.statusCode = 404;
      throw err;
    }

    if (smartChapter.status === 'generating') {
      const err = new Error(`Chapter ${targetSmartId} is currently generating`);
      err.statusCode = 409;
      throw err;
    }

    // The reader's edits (chunk 4a) are never replaced without saying so; they stay in history.
    const lensEditService = require('../lens/lensEditService');
    if (lensEditService.hasEdits(smartChapter)) {
      if (options.confirmReplaceEdits !== true) {
        const err = new Error('This chapter has your edits. Writing it again replaces them; the edited version stays in its history.');
        err.statusCode = 409;
        err.code = 'has_edits';
        throw err;
      }
      lensEditService.snapshot(smartChapter, 'resynthesis');
    }

    const claimed = smartChapterRepository.forceClaimForSynthesis(targetSmartId, options);
    if (!claimed) {
      const err = new Error(`Cannot claim chapter ${targetSmartId} (status: ${smartChapter.status})`);
      err.statusCode = 409;
      throw err;
    }

    let meta = {};
    try {
      meta = typeof smartChapter.metadata_json === 'string'
        ? JSON.parse(smartChapter.metadata_json)
        : (smartChapter.metadata || {});
    } catch {}

    let outline = null;
    if (meta.outlineId) {
      outline = outlineRepository.getById(meta.outlineId);
    }
    if (!outline && smartChapter.book_id) {
      outline = outlineRepository.getByBookId(smartChapter.book_id);
    }
    if (!outline) {
      outline = {
        outlineId: meta.outlineId || `book-editorial-${smartChapter.book_id}`,
        collectionId: smartChapter.book_id,
        type: smartChapter.synthesis_type || 'single_book',
        chapters: [],
      };
    }

    let sourceSectionIds = [];
    if (smartChapter.planned_source_section_ids) {
      try {
        sourceSectionIds = typeof smartChapter.planned_source_section_ids === 'string'
          ? JSON.parse(smartChapter.planned_source_section_ids)
          : smartChapter.planned_source_section_ids;
      } catch {}
    }
    if (!Array.isArray(sourceSectionIds) || sourceSectionIds.length === 0) {
      if (Array.isArray(meta.provenance) && meta.provenance.length > 0) {
        sourceSectionIds = meta.provenance;
      }
    }

    const existingOutlineChapter = Array.isArray(outline.chapters)
      ? outline.chapters.find((c) => (
          c.chapterId === targetSmartId ||
          c.id === targetSmartId ||
          (typeof c.chapterId === 'string' && c.chapterId.endsWith(`-${targetSmartId}`)) ||
          (typeof c.id === 'string' && c.id.endsWith(`-${targetSmartId}`)) ||
          (typeof targetSmartId === 'string' && targetSmartId.endsWith(`-${c.chapterId || c.id}`))
        ))
      : null;

    const chapterObj = {
      ...(existingOutlineChapter || {}),
      id: targetSmartId,
      chapterId: targetSmartId,
      title: smartChapter.title || (existingOutlineChapter && existingOutlineChapter.title) || null,
      sequence: smartChapter.sequence !== undefined ? smartChapter.sequence : (existingOutlineChapter && existingOutlineChapter.sequence),
      targetWordCount: smartChapter.planned_word_count || (existingOutlineChapter && existingOutlineChapter.targetWordCount) || meta.target_word_count || meta.assessed_target_words,
      sourceSectionIds: sourceSectionIds.length > 0 ? sourceSectionIds : (existingOutlineChapter?.sourceSectionIds || []),
    };

    try {
      return await this._executeSynthesizeChapter(outline, chapterObj, targetSmartId, {
        ...options,
        resynthesis_source: options.resynthesis_source || 'manual',
        previousChapter: smartChapter,
      });
    } catch (err) {
      const existing = smartChapterRepository.getById(targetSmartId);
      if (existing && !err.chapterSettled) {
        // A chapter that had a reading starts from the metadata it had before this run: an
        // auto-retry may have stored a rejected attempt's blocks, which would then be shown
        // with the old content.
        const hadReading = smartChapter.status === 'generated' && smartChapter.content;
        let existingMeta = {};
        try {
          existingMeta = JSON.parse(previousMetadata(hadReading ? smartChapter : existing));
        } catch {}
        smartChapterRepository.update(targetSmartId, {
          status: 'failed',
          metadata_json: {
            ...existingMeta,
            error: err.message,
            failedAt: new Date().toISOString(),
          },
        });
      }
      throw err;
    }
  }

  // Cost ledger: every model call while making a chapter is charged to its
  // book and chapter as 'synthesis' (attribution sets its own stage).
  async _executeSynthesizeChapter(outline, chapter, targetSmartId, options) {
    const smart = smartChapterRepository.getById(targetSmartId);
    const bookId = (smart && smart.book_id) || outline.bookId || outline.collectionId || null;
    return usageContext.run(
      { bookId, chapterId: targetSmartId, stage: 'synthesis' },
      () => this._executeSynthesizeChapterUnmetered(outline, chapter, targetSmartId, options)
    );
  }

  async _executeSynthesizeChapterUnmetered(outline, chapter, targetSmartId, options) {
    const outlineId = outline.outlineId;
    const chapterId = targetSmartId;

    // Step a: Pre-LLM source guard (Phase 5.6)
    const sourceSectionIds = chapter.sourceSectionIds || [];
    let chunks = [];
    const missingChunkIds = [];
    const insufficientChunkIds = [];

    for (const chunkId of sourceSectionIds) {
      const chunk = semanticChunkRepository.getById(chunkId);
      if (!chunk) {
        missingChunkIds.push(chunkId);
      } else {
        const text = chunk.textContent || chunk.content || chunk.text_content || '';
        const wCount = countWords(text);
        // A table is dense: a 4 x 4 matrix is 16 "words" and still worth compressing around
        // (roadmap 5b), so table chunks are exempt from the word floor.
        const isTable = (chunk.contentType || chunk.content_type) === 'table';
        if (wCount < config.MIN_SOURCE_CHUNK_WORDS && !isTable) {
          insufficientChunkIds.push({ id: chunkId, words: wCount });
        } else {
          chunks.push(chunk);
        }
      }
    }

    if (sourceSectionIds.length === 0 || missingChunkIds.length > 0 || insufficientChunkIds.length > 0 || chunks.length === 0) {
      const details = missingChunkIds.length > 0
        ? `Missing source chunk(s): ${missingChunkIds.join(', ')}`
        : insufficientChunkIds.length > 0
          ? `Source chunk(s) below MIN_SOURCE_CHUNK_WORDS (${config.MIN_SOURCE_CHUNK_WORDS}): ${insufficientChunkIds.map((c) => `${c.id} (${c.words}w)`).join(', ')}`
          : 'No sourceSectionIds specified for chapter';

      smartChapterRepository.update(targetSmartId, {
        status: 'failed',
        metadata_json: {
          fallback_reason: 'pre_llm_source_missing',
          missing_ids: missingChunkIds,
          insufficient_chunk_ids: insufficientChunkIds,
          details,
          failedAt: new Date().toISOString(),
        },
      });

      throw new PreLLMValidationError(`Pre-LLM guard failed: ${details}`, {
        missingChunkIds,
        insufficientChunkIds,
      });
    }

    // Notes that only cite are not content. A plan made before 2026-12-27 may still name them.
    chunks = sourceNotes.withoutCitations(chunks);
    if (chunks.length === 0) throw this._settleModelFailure(targetSmartId, 'only_notes', null, options.previousChapter);

    // Step b: Build compression context
    const context = contextBuilder.buildSynthesisContext(chapter, chunks);
    const K = chunks.length;

    let totalSourceWords = 0;
    for (const c of chunks) {
      const text = c.textContent || c.content || c.text_content || '';
      totalSourceWords += countWords(text);
    }
    const N = totalSourceWords;
    const sourceMaterial = context.sourceMaterialText || context.contextText || '';

    // No word limit: the length follows from what the source says (user decision 2026-12-27; the
    // earlier 250-360 words, 500 at most, left out a third of the marked terms). What is checked
    // is that a chapter is not a stub and does not say the same thing over and over.
    const hardFloor = Math.min(150, Math.max(30, Math.round(N * 0.12)));
    const maxTokens = outputBudget(sourceMaterial);

    const customPromptPart = (options.customInstruction && typeof options.customInstruction === 'string' && options.customInstruction.trim())
      ? `\n\nUSER CUSTOM INSTRUCTIONS:\n${options.customInstruction.trim()}\n(Strict Invariant: Follow these user style/focus instructions while strictly adhering to factual ground truth, citation markers, and compression rules above.)`
      : '';

    // Roadmap 5a: only books with mathematics get the notation rule, so every other prompt
    // stays exactly as it was.
    const sourceHasMath = findMathSpans(sourceMaterial).length > 0;
    const mathRule = sourceHasMath ? `\n${MATH_NOTATION_RULE}` : '';

    // A book that could not be classified is called a novel too, so the rule itself says "when".
    const contentType = bookRepository.getById(outline.collectionId || null)?.content_type;
    const mayBeStory = STORY_TYPES.has(contentType);
    const isStory = mayBeStory && hasDialogue(chunks);
    // With both lists in the prompt, "every figure" won: a chapter of a novel kept drug doses.
    const keepRules = isStory ? STORY_RULE : `${KEEP_RULE}${mayBeStory ? `\n\n${STORY_RULE}` : ''}`;

    // What a student would want to get right: the source's own terms and figures (2026-12-22).
    const keyItems = fidelity.keyItems(chunks);
    const keyList = fidelity.checklist(isStory ? { terms: keyItems.terms, figures: [] } : keyItems);
    const abbreviations = glossary.forPrompt(outline.collectionId || null, chunks);
    const lists = isStory ? [] : sourceLists.sourceLists(chunks);
    const listRule = lists.length ? `\n${LIST_RULE}` : '';
    const ask = async (prompt, tokens, more = {}) => {
      const res = await callOpenRouterWithBackoff(() => aiService.generateText(prompt, {
        temperature: 0, maxTokens: tokens, reasoning: { enabled: false }, ...more,
      }));
      return String((res && (res.text || res.summary || res.content)) || '');
    };
    // Who is who, also in a story. It is asked first, so the draft can say it where a name comes up.
    const allNames = !options.fast && aiService.isAvailable && aiService.isAvailable()
      ? await sourceNames.sourceNames(chunks, (prompt, tokens) => ask(prompt, tokens, { longAnswer: true }))
      : [];
    const names = isStory ? sourceNames.whoIsWho(allNames) : allNames;
    const mustCover = [keyList, sourceLists.listsForPrompt(lists), sourceNames.namesForPrompt(names), abbreviations].filter(Boolean).map((part) => `${part}\n\n`).join('');

    const compressionPrompt = `You are compressing a source text, not summarizing or synthesizing it. A reader will study from the compressed text instead of the source, so whatever the source teaches must still be there.

INPUT: ${N} source words across ${K} chunks.

There is no word limit and no target length. The source decides: a passage packed with definitions and facts stays long, a passage that mostly sets a scene becomes a sentence or disappears. Be brief by leaving out words that teach nothing, never by leaving out content.

LEAVE OUT:
- Introductions, previews and recaps: what the text is going to say, or has just said.
- Setup and scene-setting, rhetorical questions, anecdotes told only for colour, praise and filler.
- Background the point does not need.
- Anything said before. When the source makes a point several times, make it once, in its fullest form, and cite every source chunk that makes it.

${keepRules}

Rules:
- The very first line of your output MUST be: [TITLE: <short chapter title>] followed by a blank line.
  Generate a concise title (3-8 words) that captures the chapter's core subject from the source material.
  Title must not include source markers, quotes, or punctuation beyond standard title casing.
- Stay concrete: the source's own names, terms and numbers, not a general description of them.
${FIGURE_RULE}
- Do not add introductions, meta-commentary, transitions or conclusions of your own. Begin directly with a factual statement.
- Every sentence must cite its source chunk at the end: [Source N].
- Follow the order of the source, and cover every chunk that says something new.
- Write paragraphs of three to six sentences, separated by blank lines, each covering one coherent movement of the source.${listRule}${mathRule}${customPromptPart}

${mustCover}SOURCE MATERIAL:
${sourceMaterial}

Now write the compressed text. Leave out prattle and repetition; keep everything the source ${isStory ? 'tells that matters to the story' : 'teaches'}. Every sentence ends with its [Source N].

OUTPUT:`;

    // Step c2: Call AI provider or deterministic grounded compressor
    let rawCompression = '';
    let providerName = 'deterministic_synthesizer';
    let modelName = 'dunnelens_v4';
    let fellBack = false;
    let fallbackReason = null;
    let compression_violation = false;
    let violation_type = null;
    let shortDraft = null; // { words, reason }: a very short draft kept because its retry failed
    let finishReason = 'stop';
    let truncated = false;
    let modelError = null;

    if (!options.fast && aiService.isAvailable && aiService.isAvailable()) {
      // A local model can stall on one request and answer the same one in seconds when asked
      // again (12 GB card, 2026-12-09: over 180 s, then 12 s), so a chapter gets one more try.
      let timeoutRetries = aiService.usesLocalModel() ? 1 : 0;
      try {
        const guardResult = await aiRetryGuard.executeWithWordCountGuard({
          generateFn: async (promptToRun) => {
            const write = () => callOpenRouterWithBackoff(() => aiService.generateText(promptToRun, {
              temperature: 0.25,
              maxTokens,
              longAnswer: true,
              reasoning: { enabled: false },
            }));
            try {
              return await write();
            } catch (err) {
              if (timeoutRetries === 0 || !isTimeoutError(err)) throw err;
              timeoutRetries -= 1;
              console.warn(`[SynthesisService] ${err.message} Asking the local model once more for ${chapterId}.`);
              return await write();
            }
          },
          prompt: compressionPrompt,
          tightenedPrompt: (wordCount, _bounds, vType) => {
            const correction = {
              math_unbalanced: 'Your previous output opened a formula ($$, \\( or \\[) and never closed it. Copy every formula exactly as the source writes it, with both delimiters.',
              structural_placeholder: `Your previous output lacked normal sentence structure or variety. Emit well-formed sentences with standard punctuation (. ! ?) and distinct prose paragraphs.${sourceHasMath ? ' Formulas stay in LaTeX exactly as the source writes them.' : ''}`,
              repetition: 'Your previous output said the same sentences again and again. Say each thing once, and stop when the source has nothing new.',
              word_count: `Your previous output had only ${wordCount} words and left out most of what the source teaches. Go through the source chunk by chunk and keep every term, claim and figure.`,
            }[vType];
            return `${compressionPrompt}\n\nIMPORTANT CORRECTION: ${correction}`;
          },
          bounds: { hardFloor, hardCeiling: Infinity },
          maxRetries: 1,
          contextLabel: `[Smart Chapter ${chapterId}]`,
          structuralCheck: true,
          mathCheck: sourceHasMath,
          repeatCheck: true,
        });

        finishReason = guardResult.finishReason || 'stop';
        truncated = finishReason === 'length';
        if (truncated) {
          console.warn('[SynthesisService] Output truncated at token ceiling (finish_reason: length). Accepting it up to its last whole sentence.');
        }

        if (guardResult.text && guardResult.text.trim().length > 0) {
          rawCompression = truncated ? upToLastSentence(guardResult.text) : guardResult.text;
          const resp = guardResult.rawResponse;
          providerName = (resp && resp.provider) || 'gemini';
          modelName = (resp && resp.model) || 'gemini-1.5-flash';

          if (guardResult.retryError) {
            // Kept as written: asking again would fail the same way and lose this draft.
            shortDraft = { words: guardResult.wordCount, reason: require('../../utils/redact').redact(String(guardResult.retryError.message || '')) };
            console.warn(`[SynthesisService] Keeping a ${guardResult.wordCount}-word draft for ${chapterId}: asking for a fuller one failed (${guardResult.retryError.message}).`);
          } else if (guardResult.violation) {
            compression_violation = true;
            violation_type = guardResult.violationType;
            console.warn(`[synthesisService] violation content preview: "${rawCompression.slice(0, 100).replace(/\r?\n/g, ' ')}..."`);
          }
        } else {
          fellBack = true;
          fallbackReason = 'provider_unavailable';
        }
      } catch (err) {
        console.warn('[SynthesisService] AI generation fallback:', err.message);
        modelError = err;
        fellBack = true;
        const msg = (err.message || '').toLowerCase();
        if (isTimeoutError(err)) {
          fallbackReason = 'provider_timeout';
        } else if (
          msg.includes('json') ||
          msg.includes('parse') ||
          msg.includes('syntaxerror') ||
          err.name === 'SyntaxError'
        ) {
          fallbackReason = 'invalid_json';
        } else {
          fallbackReason = 'provider_unavailable';
        }
      }
    } else {
      fellBack = true;
      fallbackReason = 'provider_unavailable';
    }

    if (!rawCompression || rawCompression.trim() === '') {
      if (!fellBack) {
        fellBack = true;
        fallbackReason = 'provider_unavailable';
      }
      // No model text means no Lens Reading: the chapter fails with the reason and can be
      // tried again. (Writing stand-in prose here once put sentences the book never said in
      // front of the reader.) Only `fast` runs, used by tests and dev tools, get a plain
      // extract of the source instead.
      if (!options.fast) {
        throw this._settleModelFailure(targetSmartId, fallbackReason || 'provider_unavailable', modelError, options.previousChapter);
      }
      rawCompression = this.generateDeterministicSynthesis(chapter, context.includedChunks);
    }

    // Step d0: Extract [TITLE: ...] marker and determine chapter title
    let extractedTitle = null;
    const titleMatch = rawCompression.match(/\[TITLE:\s*([^\]\r\n]+)\]/i);
    if (titleMatch) {
      const candidateTitle = titleMatch[1].trim().replace(/^["']|["']$/g, '').trim();
      const wordCount = candidateTitle.split(/\s+/).filter(Boolean).length;
      if (candidateTitle.length > 0 && wordCount <= 12) {
        extractedTitle = candidateTitle;
      }
    }

    const existingChapter = smartChapterRepository.getById(targetSmartId);
    const existingTitle = (existingChapter && existingChapter.title) || chapter.title;
    const finalTitle = extractedTitle || existingTitle;

    // Strip [TITLE: ...] marker from rawCompression before paragraph splitting
    let rawCompressionBody = rawCompression
      .replace(/^\s*\[TITLE:[^\]\r\n]*\]\r?\n?/gim, '')
      .replace(/\s*\[TITLE:[^\]\r\n]*\]/gi, '')
      .trim();

    // Step d0a: formulas copied without a brace get the source's own. Done again after the figure
    // check, which may have rewritten a sentence; what it marked is left as it was marked.
    const restoreFormulas = (text) => {
      const fixed = restoreBrokenFormulas(text, chunks.map((c) => c.textContent || c.content || c.text_content || ''));
      if (fixed.repaired > 0) console.log(`[SynthesisService] ${chapterId}: ${fixed.repaired} formula(s) with a lost brace restored from the source`);
      return fixed.text;
    };
    rawCompressionBody = restoreFormulas(rawCompressionBody);

    // Step d0b: check the figures while the text still carries its source tags. A draft that
    // is about to be written again is not worth checking, and after `shortDraft` the model has
    // just stopped answering.
    const isFinal = !fellBack && !options.fast && !compression_violation && !shortDraft;

    // Terms and highlighted figures the draft left out are asked for once more, before the
    // figure check, which then sees the new sentences too.
    let completenessReport = null;
    // Not in a story: there a sentence about one object, put in afterwards, breaks the narrative.
    if (isFinal && !isStory) {
      const completed = await require('./completeness').addMissing(rawCompressionBody, chunks, { ...keyItems, lists, names }, ask, { citedSourceNumbers });
      if (completed.report.added > 0) rawCompressionBody = restoreFormulas(completed.text);
      completenessReport = completed.report;
      if (completenessReport.asked > 0) {
        console.log(`[Completeness] ${chapterId}: ${completenessReport.asked} terms, figures, list items and names were missing, ${completenessReport.added} added${completenessReport.incomplete ? ', stopped early' : ''}`);
      }
    }

    let figureReport = null;
    if (isFinal && config.FIGURE_CHECK_MAX_MS > 0) {
      const checked = await require('./figureCheck').checkChapterFigures(
        rawCompressionBody,
        chunks,
        ask,
        // The setting is for a chapter of 360 words; a longer one has more to check.
        { maxMs: config.FIGURE_CHECK_MAX_MS * Math.max(1, countWords(rawCompressionBody) / 360), knownText: bookRepository.getById(outline.collectionId)?.title || '' },
      );
      rawCompressionBody = restoreFormulas(checked.text);
      figureReport = checked.report;
      if (figureReport.checked > 0) {
        console.log(`[FigureCheck] ${chapterId}: ${figureReport.checked} statements checked, ${figureReport.corrected} corrected, ${figureReport.flagged.length} marked${figureReport.incomplete ? ', stopped early' : ''}`);
      }
    }

    // Links are matched to blocks by position, so a list must be one paragraph and one block.
    rawCompressionBody = sourceLists.separateLists(sourceLists.markLists(sourceLists.itemsAsLines(rawCompressionBody, lists)));

    // Step d1: Signal A - Extract [Source N] claimed attributions before stripping markers
    const sourceMap = {};
    for (let i = 0; i < chunks.length; i++) {
      sourceMap[i + 1] = chunks[i].id;
    }

    // Paragraphs that are only markers vanish from the shown text, so they are left out here
    // too, and so are tables: claimed sources are matched to paragraphs by position.
    const rawParagraphs = rawCompressionBody.split(/\n\s*\n/).map((p) => p.trim())
      .filter((p) => aiNormalizer.linkedParagraphs(stripMarkers(p)).length > 0);
    const claimedAttributions = [];

    for (let pIdx = 0; pIdx < rawParagraphs.length; pIdx++) {
      const para = rawParagraphs[pIdx];
      const sentences = this.splitSentences(para);
      const totalSentences = Math.max(1, sentences.length);
      const chunkCounts = {};

      for (const sent of sentences) {
        const citedChunksThisSent = new Set();
        for (const srcNum of citedSourceNumbers(sent)) {
          const chunkId = sourceMap[srcNum];
          if (chunkId) {
            citedChunksThisSent.add(chunkId);
          }
        }
        for (const cid of citedChunksThisSent) {
          chunkCounts[cid] = (chunkCounts[cid] || 0) + 1;
        }
      }

      const weights = {};
      for (const [cid, count] of Object.entries(chunkCounts)) {
        weights[cid] = Number((count / totalSentences).toFixed(4));
      }

      claimedAttributions.push({
        paragraph_index: pIdx,
        weights: weights,
        // The source check scores the sources (chapterRerank.js): writing uses only the language model.
        weights_json: { attribution_stage: 'pending' },
        reranker_scores: {},
        // What it scores: with the [Source N] tags, as always. Without them the reranker chose
        // another main source for 10 of 24 paragraphs (2026-12-10); which is better is not known.
        tagged_text: para,
      });
    }


    // Step d2: Extract [INSUFFICIENT_M] marker and strip markers from displayed content
    let insufficientMarker = null;
    const insufficientMatch = rawCompression.match(/\[INSUFFICIENT_M[^\]]*\]/i);
    if (insufficientMatch) {
      insufficientMarker = insufficientMatch[0].trim();
    }

    let cleanContent = rawCompressionBody
      .replace(/\s*\[Sources?\s+(?:Sources?|and|&|[\d\s,;–-])+\]/gi, '')
      .trim();
    cleanContent = cleanContent.replace(/\[Source\s*$/i, '').trim();
    cleanContent = cleanContent.replace(/\s*\[INSUFFICIENT_M[^\]]*\]/gi, '').trim();

    // Step d3: Normalize output into canonical blocks
    // Ids let edits, provenance and annotations follow a block (chunk 4a).
    const canonicalBlocks = require('../lens/lensEditService').assignNewIds(aiNormalizer.normalize(cleanContent));

    // Step e: Persist as a chapter_representation with appropriate synthesisType and provenance=chunkIds
    const chunkIds = chunks.map((c) => c.id);
    const repId = `rep-cross-${outlineId}-${chapterId}`;
    const synthesisType = outline.type === 'single_book' ? 'single_book' : 'cross_source';

    // Check if the same book already has a fallback chapter with identical content
    let isDuplicate = false;
    if (fellBack) {
      const bookKey = outline.collectionId || outlineId;
      const db = getDatabase();
      const existingReps = db.prepare(`
        SELECT id, content, metadata_json
        FROM smart_chapters
        WHERE (book_id = ? OR book_id = ?) AND id != ?
      `).all(bookKey, outlineId, targetSmartId);

      for (const rep of existingReps) {
        let repMeta = {};
        try {
          repMeta = typeof rep.metadata_json === 'string' ? JSON.parse(rep.metadata_json) : (rep.metadata || {});
        } catch {
          repMeta = {};
        }

        const isFallbackChapter = repMeta.fell_back === true || repMeta.provider === 'deterministic_synthesizer';
        if (isFallbackChapter && rep.content) {
          const normCurrent = cleanContent.trim();
          const normExisting = rep.content.trim();
          const bodyCurrent = normCurrent.replace(/^###\s+[^\n]*\n+/, '').trim();
          const bodyExisting = normExisting.replace(/^###\s+[^\n]*\n+/, '').trim();

          if (normCurrent === normExisting || (bodyCurrent.length > 50 && bodyCurrent === bodyExisting)) {
            isDuplicate = true;
            break;
          }
        }
      }
    }

    const actualWordCount = countWords(cleanContent);
    const resynthesisAttempts = options.resynthesis_attempts || 0;

    const metadata = {
      outlineId,
      chapterId,
      title: finalTitle,
      grounded: true,
      chunkCount: chunks.length,
      provenance: chunkIds,
      canonicalBlocks,
      provider: providerName,
      model: modelName,
      generatedAt: new Date().toISOString(),
      actual_word_count: actualWordCount,
      source_word_count: N,
      claimed_attributions: claimedAttributions,
      truncated,
      finish_reason: finishReason,
      resynthesis_attempts: resynthesisAttempts,
      ...(options.customInstruction ? { custom_instruction: options.customInstruction } : {}),
      ...(options.resynthesis_source ? { resynthesis_source: options.resynthesis_source } : {}),
      ...(violation_type ? { violation_type } : {}),
      ...(insufficientMarker ? { insufficient_marker: insufficientMarker } : {}),
      ...(fellBack ? {
        fell_back: true,
        fallback_reason: fallbackReason || 'provider_unavailable',
        ...(isDuplicate ? { duplicate: true } : {}),
      } : {}),
      compression_violation: compression_violation === true,
      ...(figureReport ? { figure_check: figureReport } : {}),
      ...(completenessReport && completenessReport.asked > 0 ? { completeness: completenessReport } : {}),
      ...(names.length > 0 ? { names } : {}), // for the book's list of names
      ...(shortDraft ? { short_draft: true, short_draft_words: shortDraft.words, short_draft_reason: shortDraft.reason } : {}),
    };

    // Step 5: Auto-resynthesize on violation (Phase 5.6)
    if (compression_violation && config.AUTO_RESYNTHESIZE_ON_VIOLATION && !options.fast && !fellBack) {
      if (resynthesisAttempts < config.MAX_AUTO_RESYNTHESIZE_ATTEMPTS) {
        const nextAttempt = resynthesisAttempts + 1;
        console.warn(`[SynthesisService] Compression violation detected (${violation_type}). Auto-resynthesizing chapter ${targetSmartId} (attempt ${nextAttempt}/${config.MAX_AUTO_RESYNTHESIZE_ATTEMPTS})...`);
        smartChapterRepository.update(targetSmartId, {
          status: 'generating',
          metadata_json: {
            ...metadata,
            resynthesis_attempts: nextAttempt,
          },
        });
        return await this._executeSynthesizeChapter(outline, chapter, targetSmartId, {
          ...options,
          resynthesis_attempts: nextAttempt,
        });
      } else {
        // Attempts exhausted: status = 'failed'
        console.warn(`[SynthesisService] Auto-resynthesis exhausted (${config.MAX_AUTO_RESYNTHESIZE_ATTEMPTS} attempts) on chapter ${targetSmartId}. Marking status='failed'.`);
        metadata.fallback_reason = 'auto_resynthesis_exhausted';
        metadata.resynthesis_attempts = config.MAX_AUTO_RESYNTHESIZE_ATTEMPTS;

        let smartChapter = smartChapterRepository.getById(targetSmartId);
        if (smartChapter) {
          // The old text's source links do not belong to this text.
          require('../../repositories/attributionRepository').deleteBySmartChapterId(targetSmartId);
          smartChapter = smartChapterRepository.update(targetSmartId, {
            status: 'failed',
            content: cleanContent,
            synthesis_type: synthesisType,
            metadata_json: metadata,
            updated_at: new Date().toISOString(),
          });
        }

        return {
          smartChapter,
          representation: smartChapter,
          canonicalBlocks,
          context,
          grounded: true,
          provenance: chunkIds,
          provider: providerName,
          model: modelName,
        };
      }
    }

    let smartChapter = smartChapterRepository.getById(targetSmartId);
    if (smartChapter) {
      // New text, new source links. Verification keeps a chapter's existing links (it is
      // idempotent), so the previous text's links must go first, or "Compress again" would
      // show the new paragraphs with the old paragraphs' sources.
      require('../../repositories/attributionRepository').deleteBySmartChapterId(targetSmartId);
      smartChapter = smartChapterRepository.update(targetSmartId, {
        title: finalTitle,
        status: 'generated',
        content: cleanContent,
        synthesis_type: synthesisType,
        metadata_json: metadata,
        updated_at: new Date().toISOString(),
      });

      // 5.8.0j (2026-10-03): background provenance verification after
      // successful synthesis. Without this, chapters synthesized via the
      // manual /api/books/:id/editorial/synthesize route (or any caller that
      // isn't the auto-import chain) never populate paragraph_attributions,
      // and therefore render with no source chips. The in-flight guard added
      // to provenanceResolver.verifyRepresentation prevents this from racing
      // the book-wide trigger fired by the auto-import path.
      //
      // For custom resynthesis (options.resynthesis_source === 'custom' or options.awaitProvenance),
      // we await verification so full paragraph attributions are ready immediately on response.
      try {
        const provenanceResolver = require('../semantic/provenanceResolver');
        if (options.resynthesis_source === 'custom' || options.awaitProvenance) {
          await provenanceResolver.verifyRepresentation(targetSmartId).catch((pvErr) => {
            console.warn(
              `[SynthesisService] Post-synthesis provenance trigger failed for ${targetSmartId}:`,
              pvErr.message
            );
            provenanceResolver.queueVerification(targetSmartId); // tried again in the background
          });
        } else if (options.sourceCheck !== 'later') { // 'later': the caller checks its chapters together
          // F65: queued, one check at a time (never rejects; failures are logged there).
          provenanceResolver.queueVerification(targetSmartId);
        }
      } catch (pvErr) {
        console.warn(
          `[SynthesisService] Could not load provenanceResolver for ${targetSmartId}:`,
          pvErr.message
        );
      }
    }

    return {
      smartChapter,
      representation: smartChapter,
      canonicalBlocks,
      context,
      grounded: true,
      provenance: chunkIds,
      provider: providerName,
      model: modelName,
    };
  }

  /**
   * Split a paragraph into sentences preserving terminal punctuation and citation markers
   */
  splitSentences(paragraph) {
    const text = (paragraph || '').trim();
    if (!text) return [];
    // Boundaries are found with mathematics masked (same length), never inside a formula.
    const masked = maskMath(text);
    const regex = /.*?(?:[.!?]+(?:\s*\[Source\s+\d+\]+)*|\s*\[Source\s+\d+\]+\.[!?]*)(?=\s+|$)/gi;
    const sents = [];
    for (const m of masked.matchAll(regex)) {
      const piece = text.slice(m.index, m.index + m[0].length).trim();
      if (piece) sents.push(piece);
    }
    return sents.length > 0 ? sents : [text];
  }

  /**
   * Records a chapter the model could not write and returns the error to throw.
   * A chapter that had a Lens Reading before ("Compress again") keeps it, unchanged;
   * any other chapter is marked failed with the reason, ready for Try again.
   */
  _settleModelFailure(targetSmartId, reason, modelError, previousChapter) {
    const message = modelFailureMessage(reason);
    const hadReading = previousChapter && previousChapter.status === 'generated' && previousChapter.content;
    if (hadReading) {
      // An auto-retry stored the rejected attempt's metadata (its canonicalBlocks, which the
      // Reader and exports prefer to content) before trying again: put the old reading's back.
      smartChapterRepository.update(targetSmartId, {
        status: 'generated',
        metadata_json: previousMetadata(previousChapter),
      });
    } else if (smartChapterRepository.getById(targetSmartId)) {
      let meta = {};
      try {
        const cur = smartChapterRepository.getById(targetSmartId);
        meta = typeof cur.metadata_json === 'string' ? JSON.parse(cur.metadata_json || '{}') : (cur.metadata || {});
      } catch {}
      smartChapterRepository.update(targetSmartId, {
        status: 'failed',
        metadata_json: {
          ...meta,
          fallback_reason: reason,
          error: message,
          model_error: modelError ? String(modelError.message || modelError).slice(0, 300) : undefined,
          failedAt: new Date().toISOString(),
        },
      });
    }
    const err = new Error(message);
    err.code = reason === 'only_notes' ? 'nothing_to_compress' : 'model_unavailable';
    err.statusCode = reason === 'only_notes' ? 422 : 503;
    err.fallbackReason = reason;
    err.chapterSettled = true;
    return err;
  }

  /**
   * `fast` runs only (tests and dev tools, no model): a plain extract of the source, the
   * opening sentences of each passage word for word, each tagged with its source. It adds
   * no words of its own, so the Reader's "Structured extract" label is true of it.
   */
  generateDeterministicSynthesis(chapter, includedChunks = []) {
    const title = chapter.title || 'Extract';
    if (!includedChunks || includedChunks.length === 0) {
      return `[TITLE: ${title}]\n\n`;
    }
    // Whole sentences, taken from each passage in turn, until the extract is about as long as
    // a Lens chapter (250-360 words): one paragraph per passage, in source order.
    const pools = includedChunks.slice(0, 8).map((c) => ({
      n: c.sourceNumber,
      sentences: this.splitSentences(String(c.textContent || c.content || '').replace(/\s+/g, ' ').trim()),
      taken: [],
    })).filter((p) => p.sentences.length);
    let words = 0;
    for (let round = 0; words < 250 && pools.some((p) => p.sentences.length > round); round++) {
      for (const p of pools) {
        const next = p.sentences[round];
        if (!next) continue;
        const w = countWords(next);
        if (words + w > 360 && words >= 150) continue;
        p.taken.push(next);
        words += w;
        if (words >= 250) break;
      }
    }
    const paragraphs = pools.filter((p) => p.taken.length).map((p) => `${p.taken.join(' ')} [Source ${p.n}]`);
    return `[TITLE: ${title}]\n\n${paragraphs.join('\n\n')}`;
  }

  /**
   * Groundedness verification for queries across sources.
   * Returns true if multi-source evidence is retrieved with sufficient confidence, false for unrelated queries.
   */
  async isGrounded(query, bookIds, options = {}) {
    const minScore = options.minScore !== undefined ? options.minScore : 0.65;
    const results = await retrievalService.search(query, {
      bookIds,
      scope: 'collection',
      topK: 5,
      minScore,
    });

    if (!Array.isArray(results) || results.length === 0) {
      return false;
    }

    const totalChunks = results.reduce((acc, r) => acc + (r.chunks ? r.chunks.length : 0), 0);
    return totalChunks > 0;
  }

  /**
   * Multi-source contextual Q&A query ("Compare Sources").
   */
  async queryCrossSource({ bookIds, query, options = {} }) {
    const minScore = options.minScore !== undefined ? options.minScore : 0.65;
    const searchResults = await retrievalService.search(query, {
      bookIds,
      scope: 'collection',
      topK: 8,
      minScore,
    });

    const isGrounded = Array.isArray(searchResults) && searchResults.some((r) => r.chunks && r.chunks.length > 0);

    if (!isGrounded) {
      return {
        grounded: false,
        answer: 'The selected source materials do not contain sufficient evidence to ground a comparative answer for this query.',
        canonicalBlocks: [
          {
            type: 'paragraph',
            text: 'The selected source materials do not contain sufficient evidence to ground a comparative answer for this query.',
          },
        ],
        includedChunks: [],
        searchResults: [],
      };
    }

    // Flatten chunks with book and source index
    const flatChunks = [];
    let sourceNum = 1;
    for (const group of searchResults) {
      for (const c of group.chunks) {
        flatChunks.push({
          id: c.chunkId,
          sourceNumber: sourceNum++,
          bookId: group.bookId,
          bookTitle: group.bookTitle,
          chapterId: c.chapterId,
          sectionHeading: c.heading,
          textContent: c.content,
          score: c.score,
        });
      }
    }

    const context = contextBuilder.buildSynthesisContext(
      { title: `Comparative Query: ${query}` },
      flatChunks
    );

    let answerText = '';
    if (!options.fast && aiService.isAvailable && aiService.isAvailable()) {
      try {
        const response = await callOpenRouterWithBackoff(() => aiService.generateText(context.contextText, { temperature: 0.2 }));
        if (response && response.text) {
          answerText = response.text;
        }
      } catch (err) {
        console.warn('[SynthesisService] Cross-source QA AI fallback:', err.message);
      }
    }

    if (!answerText) {
      answerText = `### Comparative Synthesis: ${query}\n\n`;
      answerText += `Based on cross-source evidence across ${searchResults.map((r) => r.bookTitle).join(' and ')}:\n\n`;
      for (const group of searchResults) {
        answerText += `- **${group.bookTitle}**: Emphasizes ${group.chunks[0]?.heading || 'core principles'} [Source ${group.chunks[0]?.chunkId || 1}].\n`;
      }
      answerText += `\n**Consensus & Divergence:** The sources converge on foundational premises while exhibiting distinct operational priorities.`;
    }

    const canonicalBlocks = aiNormalizer.normalize(answerText);

    return {
      grounded: true,
      answer: answerText,
      canonicalBlocks,
      includedChunks: flatChunks,
      searchResults,
    };
  }

  invalidateOutdatedRepresentations() {
    const db = getDatabase();
    const rows = db.prepare("SELECT * FROM smart_chapters WHERE synthesis_type IN ('multi_source', 'cross_source')").all();
    let invalidatedCount = 0;

    for (const row of rows) {
      let chunkIds = [];
      try {
        chunkIds = typeof row.planned_source_section_ids === 'string'
          ? JSON.parse(row.planned_source_section_ids)
          : (row.planned_source_section_ids || []);
      } catch {
        chunkIds = [];
      }

      if (!Array.isArray(chunkIds) || chunkIds.length === 0) continue;

      const placeholders = chunkIds.map(() => '?').join(',');
      const count = db.prepare(`SELECT COUNT(*) as count FROM semantic_chunks WHERE id IN (${placeholders})`).get(...chunkIds).count;

      if (count < chunkIds.length) {
        smartChapterRepository.update(row.id, {
          status: 'pending',
          content: null,
          metadata_json: { invalidated: true, reason: 'contributing_chunks_removed' },
        });
        invalidatedCount++;
      }
    }

    return invalidatedCount;
  }

  getSynthesis(outlineId, chapterId) {
    let sc = smartChapterRepository.getById(chapterId);
    if (!sc && outlineId) {
      const bookKey = outlineId.replace(/^book-editorial-/, '');
      const allForBook = smartChapterRepository.getByBookId(bookKey);
      sc = allForBook.find((c) => c.id === chapterId || String(c.sequence) === String(chapterId));
    }
    if (sc && sc.status === 'generated') {
      return sc;
    }
    // Transition fallback
    const repId = `rep-cross-${outlineId}-${chapterId}`;
    let rep = chapterRepository.getRepresentationById(repId);
    if (!rep) {
      rep = chapterRepository.getRepresentationByType(chapterId, 'EDITORIAL_SYNTHESIS');
    }
    return rep || null;
  }

  /**
   * Editorial synopsis generation path.
   * Delegates to intelligentSummarizer.generateSynopsis.
   */
  async generateSynopsis(bookId, options = {}) {
    const intelligentSummarizer = require('../ai/intelligentSummarizer');
    return await intelligentSummarizer.generateSynopsis(bookId, options);
  }
}

const synthesisServiceInstance = new SynthesisService();
synthesisServiceInstance.PreLLMValidationError = PreLLMValidationError;
module.exports = synthesisServiceInstance;
module.exports.PreLLMValidationError = PreLLMValidationError;
module.exports._test = { hasDialogue };
