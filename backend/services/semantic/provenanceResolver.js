const embeddingService = require('./embeddingService');
const attributionArbiter = require('./attributionArbiter');
const chapterRerank = require('./chapterRerank');
const aiNormalizer = require('../ai/aiNormalizer');
const { listItems } = require('../../utils/linkedBlocks');
const { contentText } = require('../synthesis/sourceNotes');
const { sentenceSources, paragraphLinks, MULTI_CHUNK_DELTA_THRESHOLD } = require('./sentenceSources');
const missedPassages = require('./missedPassages');
const sentenceAnchors = require('./sentenceAnchors');
const chapterRepository = require('../../repositories/chapterRepository');
const smartChapterRepository = require('../../repositories/smartChapterRepository');
const semanticChunkRepository = require('../../repositories/semanticChunkRepository');
const outlineRepository = require('../../repositories/outlineRepository');
const jobRepository = require('../../repositories/jobRepository');
const attributionRepository = require('../../repositories/attributionRepository');
const { maskMath } = require('../../utils/mathSpans');
const { AsyncResource } = require('async_hooks');

/**
 * Stored sentence indices (paragraph_attributions segments) are meaningful only for the splitter
 * that produced them. 1 = legacy (no CJK), 2 = CJK-aware, 3 = also never cuts inside
 * mathematics (roadmap 5a), 4 = also not between "H.R." or "S." and its number. Rows written by an older splitter keep their links while the two
 * splitters agree on the paragraph (protectLegacySegments).
 */
const SENTENCE_SPLITTER_VERSION = 4;

/**
 * Split paragraph into sentences, abbreviation-aware.
 * Phase 5.5e.1: Correct splitter over-clumping regression. Handles strong abbreviations,
 * initials, and boundary punctuation without swallowing sentence-ending single-letter variables
 * (e.g. math clauses) or terminal abbreviations (e.g. etc.).
 * Roadmap 5a: boundaries are looked for in a copy with mathematics masked (same length), so
 * "$$P(A). P(B)$$" stays in one sentence; the sentences are sliced from the real text.
 * frontend/src/types/domain.ts splitIntoSentences is the same splitter. Keep them in step.
 *
 * @param {string} text
 * @param {boolean|number} [version] true or 1 = legacy, 2 = before 5a, 3 = before bill numbers, default = current
 */
function splitIntoSentences(text, version = SENTENCE_SPLITTER_VERSION) {
  if (!text || typeof text !== 'string') return [];
  const raw = text.replace(/\s*\[Source\s+\d+\]/gi, '').trim();
  if (!raw) return [];
  const legacy = version === true || version === 1;
  const mathAware = !legacy && version !== 2;
  // Boundaries are read from `cleaned` (masked); sentences are sliced from `raw`.
  const cleaned = mathAware ? maskMath(raw, 'X') : raw;

  const STRONG_ABBREVIATIONS = new Set([
    'mr.', 'mrs.', 'ms.', 'dr.', 'prof.', 'st.', 'sr.', 'jr.',
    'e.g.', 'i.e.', 'vs.', 'cf.', 'fig.', 'eq.', 'no.', 'ch.', 'sec.', 'vol.',
    'approx.', 'ca.', 'dept.', 'est.', 'inc.', 'corp.', 'ltd.', 'co.'
  ]);

  const out = [];
  let start = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (!(legacy ? /[.!?]/ : /[.!?。！？]/u).test(ch)) continue;
    const isCjkBoundary = !legacy && /[。！？]/u.test(ch);

    let j = i + 1;
    while (j < cleaned.length && (legacy ? /[.!?]/ : /[.!?。！？]/u).test(cleaned[j])) j++;
    // Keep closing punctuation with its sentence (including Japanese quotes).
    while (!legacy && j < cleaned.length && /["'”’」』）)]/u.test(cleaned[j])) j++;

    if (j >= cleaned.length) break;
    if (!isCjkBoundary && !/\s/.test(cleaned[j])) { i = j - 1; continue; }

    let k = j;
    while (k < cleaned.length && /\s/.test(cleaned[k])) k++;
    if (k >= cleaned.length) break;

    const next = cleaned[k];
    if (legacy && !/[A-Z0-9"'([]/.test(next)) { i = j - 1; continue; }
    if (!legacy && !isCjkBoundary && !/[A-Z0-9"'([“‘「『\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(next)) { i = j - 1; continue; }

    const before = cleaned.slice(0, i);
    const lastSpace = Math.max(
      before.lastIndexOf(' '),
      before.lastIndexOf('\n'),
      before.lastIndexOf('\t')
    );
    const token = (lastSpace >= 0 ? before.slice(lastSpace + 1) : before).toLowerCase();

    if ((legacy || ch === '.') && STRONG_ABBREVIATIONS.has(token + '.')) { i = j - 1; continue; }

    // "H.R. 5", "S. 3418", "442 U.S. 347", "pp. 12": before a number these do not end a sentence.
    if (!legacy && version >= 4 && ch === '.' && /\d/.test(next) && /^\(?(?:H\.R|H\.J|H\.Res|S|U\.S|U\.S\.C|Res|Nos|pp|Art|Stat|Supp)$/.test(before.slice(lastSpace + 1))) { i = j - 1; continue; }

    if ((legacy || ch === '.') && /^[a-z]$/.test(token)) {
      const prev = lastSpace >= 0 ? before.slice(0, lastSpace).trim() : '';
      const prevWord = (prev.split(/\s+/).pop() || '').toLowerCase();
      const isPrevInitial = /^[a-z]\.$/.test(prevWord) && !STRONG_ABBREVIATIONS.has(prevWord);
      const isNextInitial = /^[A-Z]\./.test(cleaned.slice(k));

      if (isPrevInitial || isNextInitial) {
        i = j - 1;
        continue;
      }
    }

    out.push(raw.slice(start, j).trim());
    start = k;
    i = k - 1;
  }
  const tail = raw.slice(start).trim();
  if (tail) out.push(tail);
  return out.length > 0 ? out : [raw];
}

const SINGLE_SENTENCE_WEIGHT_FLOOR = 0.25;
const MAX_ANCHOR_PASSAGES = 80;

// 5.8.0j: in-flight guard. Auto-path (post-batch triggerVerificationForBook)
// and per-synthesis hook (from synthesisService.synthesizeChapter) can both
// call verifyRepresentation for the same chapter within milliseconds of
// each other. Without this guard, both would run the full resolve + write
// pass, racing on attributionRepository.createBatch and potentially
// double-writing or conflicting. The guard makes the second call a
// no-op; the first call populates attributions that the second would have
// written anyway.
const _inFlight = new Map(); // representation id -> { promise, seq } of the running check
let _checkSeq = 0; // orders check starts against queueVerification calls

// F65: checks started after a chapter is written (queueVerification) run one at a time,
// in the order asked. They used to be started without waiting and without a limit, so a
// batch of chapters ran that many embed + rerank passes at once. Each entry keeps the
// async context of the caller that queued it (usage ledger scope).
const _backgroundQueue = [];
let _backgroundRunning = false;
let _backgroundIdle = Promise.resolve();
let _releaseIdle = null;

// A check that failed is tried again by itself (_verifyWithRetry). When the reading models did
// not answer (busy, still loading, timed out) it first waits for them. The wait is shared by a
// whole book pass, or a whole run of the background queue, so one stall is waited out once,
// not once per chapter. Tests shorten these.
const retryConfig = {
  maxRetries: 2,
  waitBudgetMs: 15 * 60 * 1000,
  probeTimeoutMs: 30 * 1000,
  pauseMs: 5000,
  downProbes: 3,
};
// While a check holds the language model's turn (shared graphics card), one embedding request may
// wait this long for a busy sidecar. Then the turn is given up, and _verifyWithRetry waits.
const TURN_EMBED_TIMEOUT_MS = 60 * 1000;
const WAIT_FOR_MODELS_CODES = new Set(['EMBED_SIDECAR_BUSY', 'EMBED_MODEL_WARMING', 'EMBED_MODEL_UNAVAILABLE']);
const newRetryBudget = () => ({ remainingMs: retryConfig.waitBudgetMs, down: false });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether the sidecar process answers at all (it does while its device is busy). */
async function sidecarAnswers() {
  const { checkReady, checkModelReady } = require('../ai/sidecarBase');
  const health = await checkReady(undefined, 5000);
  if (health.ready || health.reason === 'warming') return true;
  return (await checkModelReady('embed', undefined, 5000)).state !== 'DOWN';
}

function haveSameChunks(arr1, arr2) {
  if (!arr1 || !arr2) return false;
  if (arr1.length !== arr2.length) return false;
  const s1 = [...arr1].sort().join(',');
  const s2 = [...arr2].sort().join(',');
  return s1 === s2;
}

/** What sentence indices count in a stored paragraph: its sentences, or the items of a list. */
const passageSentences = (text) => listItems(text) || splitIntoSentences(text);

/**
 * The text the reranker scores for a new paragraph: as the model wrote it, with its [Source N]
 * tags. If the paragraph has been changed since, the text as it is now.
 */
function rerankText({ paraText, A_claim }) {
  const tagged = A_claim.tagged_text;
  const bare = (text) => text.replace(/\[(?:Sources?|INSUFFICIENT_M)[^\]]*\]?/gi, '').replace(/\s+/g, '');
  return tagged && bare(tagged) === bare(paraText) ? tagged : paraText;
}

/** Whether a claim carries scores that decide the paragraph's chunks. */
function rerankerSignal(claim) {
  const stage = claim?.weights_json?.attribution_stage;
  return (stage === 'reranker' || stage === 'centroid') && Object.keys(claim.reranker_scores || {}).length > 0;
}

class ProvenanceResolver {
  // Stored sentence indices are meaningful only for the splitter that produced them.
  // Preserve unaffected legacy rows; hide affected links until explicit re-verification.
  protectLegacySegments(rows, rep) {
    const paragraphs = aiNormalizer.linkedParagraphs(rep?.content);
    return rows.map(row => {
      const version = row.weights?.sentence_splitter_version ?? row.weights_json?.sentence_splitter_version;
      if (version === SENTENCE_SPLITTER_VERSION || row.grounded === false || !row.segments?.length) return row;
      const text = paragraphs[row.paragraph_index];
      if (text !== undefined && JSON.stringify(splitIntoSentences(text, version || 1)) ===
        JSON.stringify(splitIntoSentences(text))) return row;
      return { ...row, segments: [], grounded: false, method: 'unverified', confidence: 'none',
        fell_back: true, fallback_reason: 'sentence_boundaries_changed' };
    });
  }

  /**
   * Resolve paragraph-level provenance and sentence-level segmentation for an EDITORIAL_SYNTHESIS representation
   *
   * @param {string} representationId
   * @param {object} options - { force: boolean, jobId: string, fast: boolean }
   * @returns {Promise<object>}
   */
  async verifyRepresentation(representationId, options = {}) {
    // 5.8.0j: in-flight guard. See _inFlight declaration above.
    if (_inFlight.has(representationId)) {
      return {
        representation_id: representationId,
        skipped: true,
        reason: 'in_flight',
      };
    }
    const running = this._verifyRepresentationInner(representationId, options);
    _inFlight.set(representationId, { promise: running, seq: ++_checkSeq });
    try {
      return await running;
    } finally {
      _inFlight.delete(representationId);
    }
  }

  /**
   * Queue a background source check for a chapter that was just written. Returns a promise
   * for that check's result; it never rejects (failures are tried again, then logged).
   * A chapter already waiting in the queue is not queued twice. If the chapter is being checked
   * by an earlier call when its turn comes, the queue waits and then checks again with force.
   */
  queueVerification(representationId) {
    const content = this._currentContent(representationId);
    const waiting = _backgroundQueue.find((e) => e.id === representationId);
    if (waiting) {
      waiting.content = content;
      return waiting.promise;
    }
    const entry = { id: representationId, seq: ++_checkSeq, force: false, content, budget: null };
    entry.promise = new Promise((resolve) => {
      entry.run = AsyncResource.bind(async () => {
        try {
          resolve(await this._verifyWithRetry(representationId, entry.force ? { force: true } : {}, {
            budget: entry.budget, expectedContent: entry.content,
          }));
        } catch (err) {
          console.warn(`[ProvenanceResolver] Background source check failed for ${representationId}:`, err.message);
          resolve(null);
        }
      });
    });
    _backgroundQueue.push(entry);
    this._drainBackground();
    return entry.promise;
  }

  /**
   * Queue one background source check for several chapters of a book that were just written, so
   * that they share one turn of the reading models (shared graphics card).
   * Returns a promise for its result; it never rejects (failures are tried again, then logged).
   */
  queueBookCheck(bookId, chapterIds) {
    const entry = { id: `book:${bookId}`, seq: ++_checkSeq, content: null };
    entry.promise = new Promise((resolve) => {
      entry.run = AsyncResource.bind(async () => {
        try {
          resolve(await require('../ai/turnstile').atLength(() => this.triggerVerificationForBook(bookId, { onlyChapters: chapterIds })));
        } catch (err) {
          console.warn(`[ProvenanceResolver] Background source check failed for book ${bookId}:`, err.message);
          resolve(null);
        }
      });
    });
    _backgroundQueue.push(entry);
    this._drainBackground();
    return entry.promise;
  }

  /** Whether a background source check (queueVerification, queueBookCheck) is queued or running. */
  hasBackgroundWork() {
    return _backgroundRunning || _backgroundQueue.length > 0;
  }

  /** Resolves once no background source check is queued or running. */
  whenBackgroundIdle() {
    return _backgroundIdle;
  }

  async _drainBackground() {
    if (_backgroundRunning) return;
    _backgroundRunning = true;
    _backgroundIdle = new Promise((resolve) => { _releaseIdle = resolve; });
    const budget = newRetryBudget();
    try {
      while (_backgroundQueue.length > 0) {
        const entry = _backgroundQueue.shift();
        entry.budget = budget;
        // A chapter being checked by another caller: let that finish. If that check began
        // before this entry was queued, it may have read the text from before the write, so
        // check again with force; if it began after, its result stands.
        const other = _inFlight.get(entry.id);
        if (other) {
          entry.force = other.seq < entry.seq;
          await other.promise.catch(() => {});
        }
        await entry.run();
      }
    } finally {
      _backgroundRunning = false;
      _releaseIdle();
    }
  }

  _loadRepresentation(representationId) {
    return smartChapterRepository.getById(representationId)
      || chapterRepository.getRepresentationById(representationId)
      || null;
  }

  _currentContent(representationId) {
    return this._loadRepresentation(representationId)?.content ?? null;
  }

  /**
   * Waits until the reading models answer a small request, within the shared budget.
   * @returns {Promise<boolean>} false when the wait ran out, was stopped, or the sidecar is not running
   */
  async _waitForModels(budget, shouldStop) {
    let silent = 0;
    while (budget.remainingMs > 0 && !shouldStop()) {
      const elapsed = require('../ai/turnstile').stopwatch();
      try {
        if (!(await sidecarAnswers())) {
          silent += 1;
          if (silent >= retryConfig.downProbes) {
            budget.down = true;
            return false;
          }
        } else {
          silent = 0;
          await embeddingService.embedText('ready', {
            timeoutMs: Math.max(1, Math.min(retryConfig.probeTimeoutMs, budget.remainingMs)),
            busyMaxWaitMs: 0,
            maxWarmingRetries: 0,
          });
          return true;
        }
      } catch (err) {
        // Anything but "not free yet" is for the check itself to report.
        if (!WAIT_FOR_MODELS_CODES.has(err.code)) return true;
      } finally {
        budget.remainingMs -= elapsed();
      }
      const ms = Math.min(retryConfig.pauseMs, Math.max(0, budget.remainingMs));
      await pause(ms);
      budget.remainingMs -= ms;
    }
    return false;
  }

  /**
   * verifyRepresentation, tried again when it fails (see retryConfig). If another caller is
   * checking the chapter, waits for that check and takes its result only if it left rows.
   * Rejects with the last error when the chapter could not be checked.
   *
   * @param {string} representationId
   * @param {object} [options] as verifyRepresentation
   * @param {object} [control]
   * @param {{remainingMs: number, down: boolean}} [control.budget] shared wait budget
   * @param {() => boolean} [control.shouldStop]
   * @param {() => void} [control.onWait] called before waiting for the models
   * @param {string|null} [control.expectedContent] the text a forced check was asked for; if the
   *   chapter has changed since, its newer links are kept
   * @param {(options: object) => Promise<object>} [control.check] what to do, instead of the
   *   whole check
   */
  async _verifyWithRetry(representationId, options = {}, control = {}) {
    const budget = control.budget || newRetryBudget();
    const shouldStop = control.shouldStop || (() => false);
    // The reading models' part of a check that then failed in its language-model part is kept,
    // so a retry does not embed and rerank the chapter again (it is redone if the text changed).
    let kept = null;
    const keep = (prepared) => { kept = prepared; };
    const check = control.check || ((opts) => this.verifyRepresentation(representationId, {
      ...opts, prepared: opts.prepared || kept || undefined, onPrepared: keep,
    }));
    let lastError = null;

    for (let attempt = 0; attempt <= retryConfig.maxRetries; attempt++) {
      if (attempt > 0) {
        if (shouldStop()) break;
        if (WAIT_FOR_MODELS_CODES.has(lastError?.code)) {
          if (budget.down || budget.remainingMs <= 0) break;
          if (control.onWait) control.onWait();
          if (!(await this._waitForModels(budget, shouldStop))) break;
        } else {
          await pause(Math.min(2000, retryConfig.pauseMs));
        }
        console.log(`[ProvenanceResolver] Checking the sources of ${representationId} again (try ${attempt + 1} of ${retryConfig.maxRetries + 1}).`);
      } else if (budget.down && !(await sidecarAnswers())) {
        // Found not running earlier in this pass: don't spend its long start-up wait per chapter.
        const err = new Error('The reading models are not running.');
        err.code = 'EMBED_MODEL_UNAVAILABLE';
        throw err;
      }

      let current = options;
      if (options.force && control.expectedContent !== undefined
        && this._currentContent(representationId) !== control.expectedContent) {
        current = { ...options, force: false };
      }

      let other;
      while ((other = _inFlight.get(representationId))) await other.promise.catch(() => {});

      try {
        const result = await check(current);
        if (result?.reason !== 'text_changed') return result;
        lastError = new Error('The chapter changed while its sources were being checked.');
      } catch (err) {
        lastError = err;
        if (err.code === 'REPRESENTATION_NOT_FOUND' || err.sidecarCode === 'MODELS_NOT_INSTALLED') break;
        console.warn(`[ProvenanceResolver] Source check of ${representationId} failed: ${err.message}`);
      }
    }
    throw lastError;
  }

  /**
   * A check has two parts: _prepareCheck uses only the reading models (sidecar), _finishCheck
   * only the language model (arbiter) and the database. Kept apart so that several chapters can
   * share one turn of each on a computer whose graphics card cannot hold both.
   */
  async _verifyRepresentationInner(representationId, options = {}) {
    // Prepared earlier, with other chapters (_prepareTogether): still good if the text is the same.
    // Not if links were saved since (by another check) and this one is not forced: preparing
    // again then returns those links without using the models.
    let prepared = options.prepared;
    if (!prepared || prepared.content !== (this._currentContent(representationId) || '')
      || (!options.force && attributionRepository.getBySmartChapterId(representationId).length > 0)) {
      prepared = await this._prepareInTurn(representationId, options);
      if (options.onPrepared && !prepared.result) options.onPrepared(prepared);
    } else if (prepared.ownJob) {
      // Kept from a try whose finish failed, and failed its job: this try gets a job of its own.
      const jobId = `job-provenance-${representationId}-${Date.now()}`;
      jobRepository.create({
        id: jobId, book_id: prepared.bookId, type: 'PROVENANCE_VERIFY', status: 'PROCESSING', progress: 50,
      });
      prepared = { ...prepared, jobId };
    }
    return prepared.result || this._finishCheck(prepared, options);
  }

  /** _prepareCheck, while the language model is idle if the two share a graphics card. */
  async _prepareInTurn(representationId, options = {}) {
    const aiService = require('../ai/aiService');
    const hasLinks = !options.force && attributionRepository.getBySmartChapterId(representationId).length > 0;
    if (hasLinks || !aiService.sharesGraphicsCard()) return this._prepareCheck(representationId, options);
    return aiService.withoutModelCalls(() => this._prepareCheck(representationId, {
      ...options, embed: { timeoutMs: TURN_EMBED_TIMEOUT_MS },
    }));
  }

  /**
   * Embeds the chapter and its source chunks, and scores a newly written chapter's sources.
   * @returns {Promise<object>} `{ result }` when the chapter has links already, else what
   *   _finishCheck needs
   */
  async _prepareCheck(representationId, options = {}) {
    const rep = this._loadRepresentation(representationId);
    if (!rep) {
      const err = new Error(`Representation not found: ${representationId}`);
      err.code = 'REPRESENTATION_NOT_FOUND';
      throw err;
    }

    // Idempotency check: if attributions exist and not forced, return existing
    const existing = attributionRepository.getBySmartChapterId(representationId);
    if (existing.length > 0 && !options.force) {
      return { result: {
        representation_id: representationId,
        verified_at: existing[0].verified_at,
        paragraphs: this.protectLegacySegments(existing, rep),
      } };
    }

    const ownJob = !options.jobId && !options.skipJobCreation;
    const jobId = options.jobId || `job-provenance-${representationId}-${Date.now()}`;
    const bookId = rep.book_id || rep.bookId;

    if (ownJob) {
      jobRepository.create({
        id: jobId,
        book_id: bookId,
        type: 'PROVENANCE_VERIFY',
        status: 'PROCESSING',
        progress: 10,
      });
    }

    try {
      // 1. Load candidate source chunks
      let chunkIds = [];
      if (Array.isArray(rep.planned_source_section_ids) && rep.planned_source_section_ids.length > 0) {
        chunkIds = rep.planned_source_section_ids;
      } else if (Array.isArray(rep.sourceSectionIds) && rep.sourceSectionIds.length > 0) {
        chunkIds = rep.sourceSectionIds;
      } else if (Array.isArray(rep.provenance) && rep.provenance.length > 0) {
        chunkIds = rep.provenance;
      } else if (rep.metadata && Array.isArray(rep.metadata.provenance) && rep.metadata.provenance.length > 0) {
        chunkIds = rep.metadata.provenance;
      }

      // Fallback to outline if chunkIds are empty
      if (chunkIds.length === 0 && rep.metadata && rep.metadata.outlineId) {
        const outline = outlineRepository.getById(rep.metadata.outlineId);
        if (outline && Array.isArray(outline.chapters)) {
          const ch = outline.chapters.find((c) => c.chapterId === rep.chapter_id || c.id === rep.chapter_id);
          if (ch && Array.isArray(ch.sourceSectionIds)) {
            chunkIds = ch.sourceSectionIds;
          }
        }
      }

      let candidateChunks = [];
      for (const cid of chunkIds) {
        const chunk = semanticChunkRepository.getById(cid);
        if (chunk) {
          candidateChunks.push(chunk);
        }
      }
      // A chapter is not written from notes that only cite, so it is not linked to them.
      const withContent = candidateChunks.filter((chunk) => contentText(chunk) || !chunk.textContent);
      if (withContent.length > 0) candidateChunks = withContent;

      // If still no chunks, load general chunks for the book
      if (candidateChunks.length === 0 && bookId) {
        candidateChunks = semanticChunkRepository.getByBookId(bookId) || [];
      }

      // Ensure all candidate chunks have embeddings
      for (const chunk of candidateChunks) {
        if (!chunk.embedding || !Array.isArray(chunk.embedding) || chunk.embedding.length !== embeddingService.getDimension()) {
          chunk.embedding = await embeddingService.embedChunk(chunk);
        }
      }

      // 2. Load Smart Chapter content and split into paragraphs
      const content = rep.content || '';
      const rawParagraphs = aiNormalizer.linkedParagraphs(content);

      if (jobId) {
        jobRepository.update(jobId, { progress: ownJob ? 30 : 50 });
      }

      // Extract claimed attributions (Signal A) from representation metadata
      const claimedList = (rep.metadata && rep.metadata.claimed_attributions) || [];
      const claimedMap = new Map();
      for (const item of claimedList) {
        if (typeof item.paragraph_index === 'number') {
          claimedMap.set(item.paragraph_index, item);
        }
      }

      // 3. Compute each paragraph's C signal. Every paragraph's vector comes from one
      // request (one request per paragraph cost a sidecar round trip each).
      const paraVecs = candidateChunks.length > 0
        ? await embeddingService.embedTexts(rawParagraphs, options.embed)
        : [];
      const paragraphs = [];
      for (let pIdx = 0; pIdx < rawParagraphs.length; pIdx++) {
        const paraText = rawParagraphs[pIdx];
        let paraVec = null;

        // 3a. Signal C: Embed paragraph and compute similarity to candidate chunks
        let C_signal = {
          top1: 0,
          top2: 0,
          margin: 0,
          top1ChunkId: candidateChunks[0]?.id || null,
          weights: {},
        };

        if (candidateChunks.length > 0) {
          paraVec = paraVecs[pIdx];
          const chunkScores = [];

          for (const chunk of candidateChunks) {
            const sim = chunk.embedding ? embeddingService.cosineSimilarity(paraVec, chunk.embedding) : 0;
            chunkScores.push({ id: chunk.id, sim: Number(sim.toFixed(4)) });
          }

          // Sort descending by similarity
          chunkScores.sort((a, b) => b.sim - a.sim);

          const top1 = chunkScores[0]?.sim || 0;
          const top2 = chunkScores[1]?.sim || 0;
          const margin = Number((top1 - top2).toFixed(4));

          // Compute normalized positive weights for C
          const positiveScores = chunkScores.map((s) => ({ id: s.id, pos: Math.max(0, s.sim) }));
          const totalPos = positiveScores.reduce((acc, s) => acc + s.pos, 0);
          const cWeights = {};
          for (const s of positiveScores) {
            cWeights[s.id] = totalPos > 0 ? Number((s.pos / totalPos).toFixed(4)) : 0;
          }

          C_signal = {
            top1,
            top2,
            margin,
            top1ChunkId: chunkScores[0]?.id || null,
            weights: cWeights,
          };
        }

        paragraphs.push({ paraText, paraVec, C_signal, A_claim: claimedMap.get(pIdx) || null, sentVectors: null });
      }

      await this._scoreNewChapter(paragraphs, rep, candidateChunks, options);
      await this._planSentences(paragraphs, candidateChunks, options);

      // Sentence vectors, for the paragraphs _finishCheck may have to split between chunks:
      // the chapter's sentences go in one request, then are dealt back to their paragraphs.
      const needSentences = [];
      for (const para of paragraphs) {
        const sentences = passageSentences(para.paraText);
        if (candidateChunks.length < 2 || sentences.length < 2 || rerankerSignal(para.A_claim)) continue;
        needSentences.push({ para, sentences });
      }
      if (needSentences.length > 0) {
        const vectors = await embeddingService.embedTexts(needSentences.flatMap((n) => n.sentences), options.embed);
        let at = 0;
        for (const { para, sentences } of needSentences) {
          para.sentVectors = vectors.slice(at, at + sentences.length);
          at += sentences.length;
        }
      }

      return { representationId, bookId, existing, ownJob, jobId, content, candidateChunks, paragraphs };
    } catch (err) {
      if (ownJob) {
        jobRepository.fail(jobId, err);
      }
      throw err;
    }
  }

  /**
   * Writing leaves a new chapter's claims at stage 'pending': score them against the chunks the
   * chapter was written from. Where the reranker gave nothing, embedding similarity stands in
   * ('centroid'). Claims at any other stage (older chapters) are left as they are.
   */
  async _scoreNewChapter(paragraphs, rep, candidateChunks, options) {
    const pending = paragraphs.filter((p) => p.A_claim?.weights_json?.attribution_stage === 'pending');
    if (pending.length === 0) return;

    const written = (rep.metadata && Array.isArray(rep.metadata.provenance) && rep.metadata.provenance) || [];
    const known = new Map(candidateChunks.map((c) => [c.id, c]));
    const fromWriting = written.map((id) => known.get(id) || semanticChunkRepository.getById(id)).filter(Boolean);
    const chunks = fromWriting.length > 0 ? fromWriting : candidateChunks;

    const scores = await chapterRerank.scoreParagraphs(pending.map(rerankText), chunks, options.nlpClient);
    pending.forEach((para, i) => {
      let stage = 'reranker';
      let rerankerScores = scores[i];
      if (!rerankerScores && para.paraVec) {
        stage = 'centroid';
        rerankerScores = Object.fromEntries(chunks.map((c) => [
          c.id, c.embedding ? embeddingService.cosineSimilarity(para.paraVec, c.embedding) : 0,
        ]));
        console.warn('[ProvenanceResolver] ATTRIBUTION_CENTROID_FALLBACK: no reranker scores for a paragraph; using embedding similarity.');
      }
      para.A_claim = {
        ...para.A_claim,
        weights_json: { ...para.A_claim.weights_json, attribution_stage: rerankerScores ? stage : 'legacy' },
        reranker_scores: rerankerScores || {},
      };
    });
  }

  /**
   * Paragraphs linked by the reranker: which passages each sentence comes from (sentenceSources).
   * Sets `para.sentencePlan`, or null where the paragraph keeps one paragraph-level segment.
   */
  async _planSentences(paragraphs, candidateChunks, options = {}) {
    const ranked = paragraphs.map((p) => (rerankerSignal(p.A_claim)
      ? { sentences: passageSentences(p.paraText), scores: p.A_claim.reranker_scores }
      : { sentences: [], scores: {} }));
    const known = new Map(candidateChunks.map((c) => [c.id, c]));
    for (const { scores } of ranked) {
      for (const id of Object.keys(scores)) {
        if (!known.has(id)) {
          const chunk = semanticChunkRepository.getById(id);
          if (chunk) known.set(id, chunk);
        }
      }
    }
    const plans = await sentenceSources(ranked, [...known.values()], { client: options.nlpClient, embed: options.embed });
    paragraphs.forEach((p, i) => { p.sentencePlan = plans[i]; });
    // The source sentence of each sentence too, while the reading models are here. Not for a chapter
    // without a plan, whose candidates are the whole book: Compare asks for its linked passages later.
    const all = [...known.keys()];
    if (all.length > MAX_ANCHOR_PASSAGES) return;
    const anchors = await sentenceAnchors.anchorsForCheck(paragraphs.map((p, i) => {
      const { segments } = p.sentencePlan || {};
      const linked = rerankerSignal(p.A_claim) ? paragraphLinks(ranked[i].scores).ids : all;
      return {
        text: p.paraText,
        passagesOf: (at) => (segments ? segments.filter((s) => s.sentence_start <= at && at <= s.sentence_end).flatMap((s) => s.chunk_ids) : linked),
      };
    }), all, { embed: options.embed });
    paragraphs.forEach((p, i) => { p.anchors = anchors[i]; });
  }

  /** Decides each paragraph's sources and saves the chapter's links. */
  async _finishCheck(prepared, options = {}) {
    const { representationId, existing, ownJob, jobId, content, candidateChunks, paragraphs } = prepared;
    try {
      // A forced check replaces the chapter's links only once the new ones are ready (below),
      // so a failure halfway leaves the old links in place.
      const replaceExisting = options.force && existing.length > 0;
      const attributionRecords = [];
      const totalParas = Math.max(1, paragraphs.length);

      // For each paragraph: run the arbiter and segment its sentences
      for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
        const { paraText, C_signal, A_claim, sentVectors, sentencePlan, anchors } = paragraphs[pIdx];

        // 3b. Run decision matrix arbiter
        const arbiterResult = await attributionArbiter.resolveParagraphAttribution({
          paragraph: paraText,
          A_claim,
          C_signal,
          source_chunks: candidateChunks,
          options,
        });

        // 3c. Sentence-level segmentation pass
        const sentences = passageSentences(paraText);
        const resolvedChunkIds = arbiterResult.chunk_ids || [];
        let segments = [];

        // 3c-bis. Reranker/centroid stage: consume the scores from _prepareCheck
        // and replace the resolved chunk set with the anchor + delta-included
        // chunks: one paragraph-level segment, or per-sentence segments where
        // _planSentences found sentences drawn from other passages.
        const rerankerScores = A_claim?.reranker_scores || {};
        const hasRerankerSignal = rerankerSignal(A_claim);

        if (arbiterResult.grounded && hasRerankerSignal) {
          const links = paragraphLinks(rerankerScores);
          const paraChunkIds = links.ids.length > 0
            ? links.ids
            : (links.anchorId ? [links.anchorId] : resolvedChunkIds);
          if (sentencePlan) {
            // Sentences drawn from passages the paragraph-level score missed get their own.
            arbiterResult.chunk_ids = sentencePlan.chunkIds;
            segments = sentencePlan.segments;
          } else {
            arbiterResult.chunk_ids = paraChunkIds;
            const paraConfidence = links.anchorId
              ? Number(links.anchorScore.toFixed(4))
              : Number((C_signal.top1 || 0.9).toFixed(4));
            segments.push({
              sentence_start: 0,
              sentence_end: Math.max(0, sentences.length - 1),
              chunk_id: links.anchorId || paraChunkIds[0],
              chunk_ids: paraChunkIds,
              confidence: paraConfidence,
            });
          }
        } else if (arbiterResult.grounded && sentences.length > 0 && resolvedChunkIds.length > 0) {
          if (resolvedChunkIds.length === 1) {
            // Entire paragraph maps to single chunk
            segments.push({
              sentence_start: 0,
              sentence_end: sentences.length - 1,
              chunk_id: resolvedChunkIds[0],
              chunk_ids: [resolvedChunkIds[0]],
              confidence: Number((C_signal.top1 || 0.9).toFixed(4)),
            });
          } else if (sentences.length === 1) {
            // Single-sentence paragraph: inherit all qualifying paragraph chunks with weight >= SINGLE_SENTENCE_WEIGHT_FLOOR
            const qualifyingCids = resolvedChunkIds.filter((cid) => {
              const w = arbiterResult.weights?.[cid] || 0;
              return w >= SINGLE_SENTENCE_WEIGHT_FLOOR;
            });
            const assignedChunkIds = qualifyingCids.length > 0 ? qualifyingCids : resolvedChunkIds;
            segments.push({
              sentence_start: 0,
              sentence_end: 0,
              chunk_id: resolvedChunkIds[0],
              chunk_ids: assignedChunkIds,
              confidence: Number((C_signal.top1 || 0.9).toFixed(4)),
            });
          } else {
            // Map each sentence to qualifying chunks within MULTI_CHUNK_DELTA_THRESHOLD
            const resolvedChunks = candidateChunks.filter((c) => resolvedChunkIds.includes(c.id));
            const sentenceAttributions = [];

            for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
              const sentVec = sentVectors[sIdx];
              const chunkScores = [];

              for (const ch of resolvedChunks) {
                const sim = ch.embedding ? embeddingService.cosineSimilarity(sentVec, ch.embedding) : 0;
                chunkScores.push({ id: ch.id, score: sim });
              }

              chunkScores.sort((a, b) => b.score - a.score);

              const bestScore = chunkScores[0]?.score || 0;
              const bestCid = chunkScores[0]?.id || resolvedChunkIds[0];
              const assignedChunkIds = chunkScores
                .filter((cs) => (bestScore - cs.score) <= MULTI_CHUNK_DELTA_THRESHOLD)
                .map((cs) => cs.id);

              sentenceAttributions.push({
                sIdx,
                chunk_id: bestCid,
                chunk_ids: assignedChunkIds.length > 0 ? assignedChunkIds : [bestCid],
                score: Number(bestScore.toFixed(4)),
              });
            }

            // Group contiguous runs with identical chunk_ids
            let currentRun = {
              sentence_start: 0,
              sentence_end: 0,
              chunk_id: sentenceAttributions[0].chunk_id,
              chunk_ids: sentenceAttributions[0].chunk_ids,
              confidence: sentenceAttributions[0].score,
            };

            for (let sIdx = 1; sIdx < sentenceAttributions.length; sIdx++) {
              const sa = sentenceAttributions[sIdx];
              if (haveSameChunks(sa.chunk_ids, currentRun.chunk_ids)) {
                currentRun.sentence_end = sIdx;
                currentRun.confidence = Math.max(currentRun.confidence, sa.score);
              } else {
                segments.push(currentRun);
                currentRun = {
                  sentence_start: sIdx,
                  sentence_end: sIdx,
                  chunk_id: sa.chunk_id,
                  chunk_ids: sa.chunk_ids,
                  confidence: sa.score,
                };
              }
            }
            segments.push(currentRun);
          }
        }

        attributionRecords.push({
          id: `attr-${representationId}-${pIdx}`,
          smart_chapter_id: representationId,
          representation_id: representationId,
          paragraph_index: pIdx,
          segments,
          source_chunk_ids: arbiterResult.chunk_ids,
          weights: arbiterResult.weights,
          weights_json: { ...(A_claim?.weights_json || { attribution_stage: 'legacy' }), sentence_splitter_version: SENTENCE_SPLITTER_VERSION },
          method: arbiterResult.method,
          confidence: arbiterResult.confidence,
          grounded: arbiterResult.grounded,
          verified_at: new Date().toISOString(),
          fell_back: arbiterResult.fell_back,
          fallback_reason: arbiterResult.fallback_reason,
          reranker_scores: A_claim?.reranker_scores || {},
          anchors: segments.length > 0 ? anchors : null,
        });

        if (jobId) {
          const pct = Math.round(30 + ((pIdx + 1) / totalParas) * 60);
          jobRepository.update(jobId, { progress: pct });
        }
      }

      // The check takes minutes; the chapter may have been edited or written again meanwhile.
      // These links belong to the text read at the start, so they must not replace newer ones.
      // (Nothing is awaited between here and the write.)
      const textChanged = (this._currentContent(representationId) ?? '') !== content;
      const newerRows = options.force ? [] : attributionRepository.getBySmartChapterId(representationId);
      if (textChanged || newerRows.length > 0) {
        if (ownJob) jobRepository.complete(jobId);
        if (newerRows.length === 0) {
          return { representation_id: representationId, skipped: true, reason: 'text_changed' };
        }
        return {
          representation_id: representationId,
          verified_at: newerRows[0].verified_at,
          paragraphs: this.protectLegacySegments(newerRows, this._loadRepresentation(representationId)),
        };
      }

      // 4. Batch persist attributions into SQLite
      const saved = replaceExisting
        ? require('../../db/database').getDatabase().transaction(() => {
          attributionRepository.deleteBySmartChapterId(representationId);
          return attributionRepository.createBatch(attributionRecords);
        })()
        : attributionRepository.createBatch(attributionRecords);

      if (ownJob) {
        jobRepository.complete(jobId);
      }

      return {
        smart_chapter_id: representationId,
        representation_id: representationId,
        verified_at: attributionRecords[0]?.verified_at || new Date().toISOString(),
        paragraphs: saved,
      };
    } catch (err) {
      if (ownJob) {
        jobRepository.fail(jobId, err);
      }
      throw err;
    }
  }

  /**
   * Trigger provenance verification across all editorial representations for a book.
   * Rejects with code SOURCE_CHECK_INCOMPLETE (and `missing`, the chapter ids) when, after the
   * retries, some chapters still could not be checked; the others keep their links.
   *
   * @param {string} bookId
   * @param {object} options as verifyRepresentation, plus shouldStop: () => boolean and
   *   onlyChapters: string[] (chapter ids)
   * @returns {Promise<object>}
   */
  // Cost ledger: the arbiter's model calls are charged to the book as 'attribution'
  // (the source check from Book details runs outside any other scope).
  async triggerVerificationForBook(bookId, options = {}) {
    const usageContext = require('../ai/usageContext');
    return usageContext.withBook(bookId, () => this._triggerVerificationForBookUnmetered(bookId, options), 'attribution');
  }

  async _triggerVerificationForBookUnmetered(bookId, options = {}) {
    let targets = smartChapterRepository.getGeneratedByBookId(bookId);
    if (!targets || targets.length === 0) {
      const reps = chapterRepository.getRepresentationsByBook(bookId);
      targets = reps.filter((r) => r.type === 'EDITORIAL_SYNTHESIS');
    }

    const { shouldStop = () => false, onlyChapters = null, ...checkOptions } = options;
    if (onlyChapters) targets = targets.filter((t) => onlyChapters.includes(t.id));

    if (targets.length === 0) {
      return { bookId, verifiedCount: 0, message: 'No generated smart chapters to verify' };
    }

    const jobId = `job-verify-book-${bookId}-${Date.now()}`;
    jobRepository.create({
      id: jobId,
      book_id: bookId,
      type: 'PROVENANCE_VERIFY',
      status: 'PROCESSING',
      progress: 0,
    });

    const importProgress = require('../ingestion/importProgress');
    const budget = newRetryBudget();
    const missing = [];
    let verifiedCount = 0;
    const control = {
      budget,
      shouldStop,
      onWait: () => importProgress.note('Waiting for the reading models, then checking sources again'),
    };
    const chapterOptions = { jobId, skipJobCreation: true, ...checkOptions };
    const shown = require('../ai/modelActivity').startWork({ bookId, total: targets.length });
    try {
      const prepared = await this._prepareTogether(targets, chapterOptions, control);
      // Every chapter gets its turn: one that cannot be checked does not stop the others.
      // Stopped while preparing: the first chapter is still finished, so a check that keeps
      // giving way to other work gets somewhere.
      const firstReady = prepared.get(targets[0].id);
      const finishFirst = Boolean(firstReady) && !(firstReady instanceof Error);
      for (let i = 0; i < targets.length && (!shouldStop() || (i === 0 && finishFirst)); i++) {
        const target = targets[i];
        try {
          const ready = prepared.get(target.id);
          prepared.delete(target.id);
          if (ready instanceof Error) throw ready; // it had its retries
          await this._verifyWithRetry(target.id, ready ? { ...chapterOptions, prepared: ready } : chapterOptions, control);
          verifiedCount++;
        } catch (err) {
          // A chapter deleted meanwhile has nothing left to check.
          if (err.code !== 'REPRESENTATION_NOT_FOUND') missing.push({ id: target.id, error: err });
        }
        importProgress.note(`Checking sources: ${i + 1} of ${targets.length} chapters`);
        shown.progress(i + 1);
        const pct = Math.round(((i + 1) / targets.length) * 100);
        jobRepository.update(jobId, { progress: Math.min(pct, 95) });
      }

      if (shouldStop()) {
        const err = new Error('The source check was stopped.');
        err.code = 'SOURCE_CHECK_STOPPED';
        throw err;
      }
      if (missing.length > 0) {
        const err = new Error(
          `Sources could not be checked for ${missing.length} of ${targets.length} chapters: ${missing[0].error.message}`
        );
        err.code = 'SOURCE_CHECK_INCOMPLETE';
        err.missing = missing.map((m) => m.id);
        err.cause = missing[0].error;
        throw err;
      }

      jobRepository.complete(jobId);
      return { bookId, verifiedCount, status: 'COMPLETED' };
    } catch (err) {
      jobRepository.fail(jobId, err);
      throw err;
    } finally {
      shown.end();
    }
  }

  /**
   * On a shared graphics card: does the reading models' part of every chapter first, so the
   * language model is loaded again once for the book, not once per chapter. Elsewhere it
   * returns an empty map and each chapter is checked in one go.
   *
   * @returns {Promise<Map<string, object|Error>>} chapter id -> _prepareCheck result, or why it failed
   */
  async _prepareTogether(targets, options, control) {
    const prepared = new Map();
    if (targets.length < 2 || !require('../ai/aiService').sharesGraphicsCard()) return prepared;
    const importProgress = require('../ingestion/importProgress');
    for (let i = 0; i < targets.length && !control.shouldStop(); i++) {
      const { id } = targets[i];
      try {
        prepared.set(id, await this._verifyWithRetry(id, options, {
          ...control, check: (opts) => this._prepareInTurn(id, opts),
        }));
      } catch (err) {
        prepared.set(id, err);
      }
      importProgress.note(`Matching sources: ${i + 1} of ${targets.length} chapters`);
    }
    return prepared;
  }

  /**
   * "Check sources again" for chapters checked before. First the passages that were never scored
   * get their scores, and the paragraph's links follow from all of them (missedPassages.js: a
   * link is dropped only when it scored under 0.25 and a better one was found). Then, for
   * chapters checked before sentence links (sentenceSources.js), a paragraph's
   * reranker links are split by sentence where a sentence comes from another passage.
   * Uses the reading models only. Chapters with edits are left alone (their links follow the edited blocks), and so are
   * paragraphs already split. Stops between chapters when shouldStop() says so; nlpClient
   * stands in for the reranker client in tests. When the models do not answer, it stops: what
   * is not decided yet keeps its links, `incomplete` is true, and running it again carries on.
   *
   * @returns {Promise<{chapters: number, paragraphs: number, relinked: number, skippedEdited: number, incomplete: boolean}>}
   *   paragraphs: split by sentence; relinked: given other links by newly scored passages;
   *   chapters: with either
   */
  async splitBookBySentence(bookId, { shouldStop = () => false, nlpClient } = {}) {
    const { hasEdits } = require('../lens/lensEditService');
    const aiService = require('../ai/aiService');
    const importProgress = require('../ingestion/importProgress');
    const targets = smartChapterRepository.getGeneratedByBookId(bookId) || [];
    const summary = { chapters: 0, paragraphs: 0, relinked: 0, skippedEdited: 0, incomplete: false };
    for (let i = 0; i < targets.length && !shouldStop(); i++) {
      const smart = targets[i];
      if (hasEdits(smart)) {
        summary.skippedEdited++;
        continue;
      }
      const recheck = async () => {
        const relinked = await this._scoreMissedPassages(smart.id, { nlpClient });
        if (relinked === null) return null;
        const split = await this._splitChapterBySentence(smart.id, { nlpClient });
        if (split !== null) {
          await sentenceAnchors.anchorChapter(smart.id)
            .catch((err) => console.warn(`[SentenceAnchors] Left for later: ${err.message}`));
        }
        return { relinked, split: split || 0, failed: split === null };
      };
      const changed = aiService.sharesGraphicsCard() ? await aiService.withoutModelCalls(recheck) : await recheck();
      if (!changed) {
        summary.incomplete = true;
        break;
      }
      if (changed.relinked + changed.split > 0) summary.chapters++;
      summary.paragraphs += changed.split;
      summary.relinked += changed.relinked;
      if (changed.failed) {
        summary.incomplete = true;
        break;
      }
      importProgress.note(`Linking sentences to their sources: ${i + 1} of ${targets.length} chapters`);
    }
    return summary;
  }

  /**
   * The chapter's text, and its paragraphs whose links came from passage scores. Rows from an
   * older sentence splitter qualify where it splits the paragraph the same way (as in
   * protectLegacySegments); they are rewritten under the current one.
   */
  _scoredRows(smartChapterId) {
    const smart = smartChapterRepository.getById(smartChapterId);
    const content = smart?.content || '';
    const texts = aiNormalizer.linkedParagraphs(content);
    const sameSplit = (r) => {
      const version = r.weights?.sentence_splitter_version;
      if (version === SENTENCE_SPLITTER_VERSION) return true;
      const text = texts[r.paragraph_index];
      return JSON.stringify(splitIntoSentences(text, version || 1)) === JSON.stringify(splitIntoSentences(text));
    };
    const rows = attributionRepository.getBySmartChapterId(smartChapterId).filter((r) => r.grounded
      && texts[r.paragraph_index] !== undefined && sameSplit(r)
      && rerankerSignal({ weights_json: r.weights, reranker_scores: r.reranker_scores })
      && Array.isArray(r.segments) && r.segments.length > 0);
    return { smart, content, texts, rows };
  }

  /**
   * Scores the passages a checked chapter's paragraphs were never scored against, and updates
   * their links (missedPassages.js). Rows scored by embedding similarity are left: the two
   * kinds of score cannot be compared.
   *
   * @returns {Promise<number|null>} how many paragraphs got other links; null when the reranker
   *   did not answer (nothing is written)
   */
  async _scoreMissedPassages(smartChapterId, { nlpClient } = {}) {
    const { smart, content, texts, rows: scored } = this._scoredRows(smartChapterId);
    const rows = scored.filter((r) => r.weights.attribution_stage === 'reranker');
    if (rows.length === 0) return 0;
    const claims = new Map((smart.metadata?.claimed_attributions || []).map((c) => [c.paragraph_index, c]));
    const scores = await missedPassages.scoreMissed(smart, rows.map((row) => ({
      row,
      text: rerankText({ paraText: texts[row.paragraph_index], A_claim: claims.get(row.paragraph_index) || {} }),
    })), nlpClient);
    if (!scores) return null;
    // Written only for the text that was scored (the chapter may have been edited meanwhile).
    if (scores.size === 0 || (smartChapterRepository.getById(smartChapterId)?.content || '') !== content) return 0;
    let relinked = 0;
    require('../../db/database').getDatabase().transaction(() => {
      for (const row of rows) {
        const all = scores.get(row.id);
        if (!all) continue;
        attributionRepository.updateRerankerScores(row.id, all);
        const linked = row.segments.length === 1 ? row.segments[0].chunk_ids : paragraphLinks(row.reranker_scores).ids;
        const links = missedPassages.mergedLinks(linked || row.source_chunk_ids, all);
        if (!links) continue;
        const { segments, chunkIds } = missedPassages.relink(row, links);
        attributionRepository.updateSegments(row.id, segments, chunkIds, row.weights);
        relinked++;
      }
    })();
    return relinked;
  }

  /** @returns {Promise<number|null>} how many of the chapter's paragraphs were split; null when a model failed */
  async _splitChapterBySentence(smartChapterId, { nlpClient } = {}) {
    const { content, texts, rows: scored } = this._scoredRows(smartChapterId);
    const rows = scored.filter((r) => r.segments.length === 1);
    if (rows.length === 0) return 0;

    const chunks = new Map();
    for (const r of rows) {
      for (const id of Object.keys(r.reranker_scores)) {
        if (!chunks.has(id)) {
          const chunk = semanticChunkRepository.getById(id);
          if (chunk) chunks.set(id, chunk);
        }
      }
    }
    let failed = false;
    const plans = await sentenceSources(
      rows.map((r) => {
        // The links as stored: a kept link need not be among those the scores alone would give.
        const [{ chunk_id: anchorId, chunk_ids: ids, confidence }] = r.segments;
        return {
          sentences: passageSentences(texts[r.paragraph_index]),
          scores: r.reranker_scores,
          links: anchorId && ids?.length ? { anchorId, ids, anchorScore: Number(confidence) || 0 } : undefined,
        };
      }),
      [...chunks.values()],
      { ...missedPassages.REQUEST, client: nlpClient, onFailure: () => { failed = true; } },
    );
    if (failed) return null;
    // Written only for the text that was split (the chapter may have been edited meanwhile).
    if ((smartChapterRepository.getById(smartChapterId)?.content || '') !== content) return 0;
    const changes = rows.map((r, i) => [r, plans[i]]).filter(([, plan]) => plan);
    require('../../db/database').getDatabase().transaction(() => {
      for (const [r, plan] of changes) {
        attributionRepository.updateSegments(r.id, plan.segments, plan.chunkIds,
          { ...r.weights, sentence_splitter_version: SENTENCE_SPLITTER_VERSION });
      }
    })();
    return changes.length;
  }

  /**
   * Get formatted provenance response for a representation
   *
   * @param {string} representationId
   * @returns {object}
   */
  getProvenance(representationId) {
    let rows = attributionRepository.getBySmartChapterId(representationId);
    if (!rows || rows.length === 0) {
      return {
        smart_chapter_id: representationId,
        representation_id: representationId,
        verified_at: null,
        paragraphs: [],
      };
    }

    if (rows.some(row => row.grounded !== false && row.segments?.length && row.weights?.sentence_splitter_version !== SENTENCE_SPLITTER_VERSION)) {
      const rep = smartChapterRepository.getById(representationId) || chapterRepository.getRepresentationById(representationId);
      rows = this.protectLegacySegments(rows, rep);
    }
    return {
      smart_chapter_id: representationId,
      representation_id: representationId,
      verified_at: rows[0].verified_at,
      paragraphs: rows.map((r) => ({
        paragraph_index: r.paragraph_index,
        segments: r.segments,
        source_chunk_ids: r.source_chunk_ids,
        weights: r.weights,
        method: r.method,
        confidence: r.confidence,
        grounded: r.grounded,
        fell_back: r.fell_back,
        fallback_reason: r.fallback_reason,
        anchors: r.segments.length > 0 ? r.anchors?.items ?? null : [],
      })),
    };
  }
}

const instance = new ProvenanceResolver();
instance.splitIntoSentences = splitIntoSentences;
instance.SENTENCE_SPLITTER_VERSION = SENTENCE_SPLITTER_VERSION;
instance.retryConfig = retryConfig;
instance.MULTI_CHUNK_DELTA_THRESHOLD = MULTI_CHUNK_DELTA_THRESHOLD;
instance.SINGLE_SENTENCE_WEIGHT_FLOOR = SINGLE_SENTENCE_WEIGHT_FLOOR;
module.exports = instance;