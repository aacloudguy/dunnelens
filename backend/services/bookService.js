const { sanitizeCoverPath } = require('../utils/safePaths');
const { countWords } = require('../utils/wordCount');
const fs = require('fs');
const usageContext = require('./ai/usageContext');
const path = require('path');
const crypto = require('crypto');
const bookRepository = require('../repositories/bookRepository');
const bookFiles = require('./bookFiles');
const chapterRepository = require('../repositories/chapterRepository');
const jobRepository = require('../repositories/jobRepository');
const ingestionService = require('./ingestion/ingestionService');
const sourceLicenseStore = require('./sourceLicenseStore');
const { resetAndSeedDatabase, getDatabase } = require('../db/database');
const config = require('../config');

const CANONICAL_SYNTHETIC_ARCHIVE = {
  'the curious world of cats': { title: 'The Curious World of Cats', author: 'DunneLens Publishing' },
  'the art and science of reading': { title: 'The Art and Science of Reading', author: 'DunneLens Publishing' },
  'the asterion expedition': { title: 'The Asterion Expedition', author: 'DunneLens Publishing' },
  'machine learning field notes': { title: 'Machine Learning Field Notes', author: 'DunneLens Publishing' },
  'the making of dunnelens': { title: 'The Making of DunneLens', author: 'The DunneLens Engineering Team' },
  'the dunnelens field guide': { title: 'The DunneLens Field Guide', author: 'The DunneLens Engineering Team' },
};

/**
 * Classifies which post-import pipeline stages should run based on chapter count and word count.
 * @param {number} chapterCount
 * @param {number} wordCount
 * @returns {{ qualifiesForOutline: boolean, qualifiesForSynopsis: boolean, runOutline: boolean, runSynopsis: boolean }}
 */
function classifyPipelineStages(chapterCount, wordCount) {
  const cCount = Number.isFinite(chapterCount) ? chapterCount : 0;
  const wCount = Number.isFinite(wordCount) ? wordCount : 0;
  const qualifiesForOutline = cCount >= 1 && wCount >= 2000;
  const qualifiesForSynopsis = cCount >= 1 && wCount >= 500;
  return {
    qualifiesForOutline,
    qualifiesForSynopsis,
    runOutline: qualifiesForOutline,
    runSynopsis: qualifiesForSynopsis,
  };
}

function countWordsFast(str) {
  if (!str) return 0;
  let count = 0;
  let inWord = false;
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) <= 32) {
      inWord = false;
    } else if (!inWord) {
      inWord = true;
      count++;
    }
  }
  return count;
}

function _persistStage(tId, stageName, status) {
  if (!tId) return;
  try {
    const importQueueRepository = require('../repositories/importQueueRepository');
    importQueueRepository.updateStage(tId, stageName, status);
  } catch (err) {
    console.warn(`[bookService] Failed to persist stage ${stageName} for task ${tId}:`, err.message);
  }
}

/**
 * Post-ingest pipeline: SEMANTIC_INDEX -> CLASSIFY -> OUTLINE -> SYNOPSIS -> SYNTHESIS -> ATTRIBUTION.
 * Blocks sequentially until all downstream pipeline operations conclude.
 */
async function _runPostIngestPipeline(book, options = {}) {
  // Cost ledger: every model call in the pipeline is charged to this book
  // (each step names its own stage; see services/ai/usageContext.js).
  return usageContext.withBook(book.id, () => _runPostIngestPipelineUnmetered(book, options), 'synthesis');
}

async function _runPostIngestPipelineUnmetered(book, options = {}) {
  const {
    jobId,
    taskId,
    chapterEntities = [],
    totalWords = 0,
    pipelineT0 = Date.now(),
    stageTimings = {},
    qualifiesForOutline = false,
    qualifiesForSynopsis = false,
    resume = false, // go on from what an earlier run saved (resumeImport), redoing none of it
  } = options;

  try {
    // Link the queue row to its book now, not when the pipeline returns: the
    // import progress estimate needs the book's word count while it runs.
    if (taskId && book?.id) {
      try {
        require('../repositories/importQueueRepository').update(taskId, { book_id: book.id });
      } catch (_) { /* progress only; never block the import */ }
    }
    _persistStage(taskId, 'semantic_index', 'running');
    const semanticLifecycle = require('./semantic/semanticLifecycle');
    const indexJob = jobRepository.create({
      book_id: book.id,
      type: 'SEMANTIC_INDEX',
      status: 'PROCESSING',
      progress: 0,
    });

    const t0Index = Date.now();
    try {
      // An index already made stays: the planned chapters name its passages.
      if (!(resume && book.semantic_status === 'indexed')) {
        await semanticLifecycle.indexBook(book.id, { skipJob: false, jobId: indexJob.id });
      }
      stageTimings.indexMs = Date.now() - t0Index;
      jobRepository.complete(indexJob.id);
      _persistStage(taskId, 'semantic_index', 'done');
      console.log(`[Pipeline] Stage 2/5: SEMANTIC_INDEX complete in ${(stageTimings.indexMs / 1000).toFixed(2)}s`);
    } catch (err) {
      jobRepository.fail(indexJob.id, err);
      _persistStage(taskId, 'semantic_index', 'failed');
      throw err;
    }

    _persistStage(taskId, 'classify', 'running');
    console.log(`[Import] Classifying ${book.id}...`);
    const t0Classify = Date.now();
    const bookClassifier = require('./ai/bookClassifier');
    try {
      await bookClassifier.classifyBook(book.id, { fast: false });
      stageTimings.classifyMs = Date.now() - t0Classify;
      _persistStage(taskId, 'classify', 'done');
      console.log(`[Pipeline] Stage 3/5: CLASSIFY complete in ${(stageTimings.classifyMs / 1000).toFixed(2)}s`);
    } catch (classErr) {
      console.warn(`[Import] Classification warning for ${book.id}:`, classErr.message);
      _persistStage(taskId, 'classify', 'failed');
    }

    let outline = null;
    if (qualifiesForOutline) {
      _persistStage(taskId, 'outline', 'running');
      console.log(`[Import] Generating outline for ${book.id}...`);
      const t0Outline = Date.now();
      const editorialService = require('./synthesis/editorialService');
      try {
        // Planning again would delete the chapters already written.
        if (resume) outline = editorialService.getSingleBookOutline(book.id);
        if (!outline?.chapters?.length) {
          outline = await editorialService.generateSingleBookOutline(book.id, { fast: true });
        }
        stageTimings.outlineMs = Date.now() - t0Outline;
        _persistStage(taskId, 'outline', 'done');
        console.log(`[Pipeline] Stage 4/5: OUTLINE complete in ${(stageTimings.outlineMs / 1000).toFixed(2)}s`);
      } catch (outErr) {
        console.warn(`[Import] Outline warning for ${book.id}:`, outErr.message);
        _persistStage(taskId, 'outline', 'failed');
      }
    } else {
      _persistStage(taskId, 'outline', 'skipped');
    }

    if (qualifiesForSynopsis && resume && _hasFinishedSynopsis(book.id)) {
      _persistStage(taskId, 'synopsis', 'done');
    } else if (qualifiesForSynopsis) {
      _persistStage(taskId, 'synopsis', 'running');
      console.log(`[Import] Generating synopsis for ${book.id}...`);
      const t0Synopsis = Date.now();
      const synopsisJob = jobRepository.create({
        book_id: book.id,
        type: 'SYNOPSIS',
        status: 'PROCESSING',
        progress: 0,
      });
      const intelligentSummarizer = require('./ai/intelligentSummarizer');
      try {
        await intelligentSummarizer.generateSynopsis(book.id, { jobId: synopsisJob.id });
        stageTimings.synopsisMs = Date.now() - t0Synopsis;
        console.log(`[Pipeline] Stage 5/5: SYNOPSIS complete in ${(stageTimings.synopsisMs / 1000).toFixed(2)}s`);
        jobRepository.complete(synopsisJob.id);
        _persistStage(taskId, 'synopsis', 'done');
      } catch (err) {
        console.warn(`[Import] Synopsis failed: ${err.message}`);
        jobRepository.fail(synopsisJob.id, err);
        _persistStage(taskId, 'synopsis', 'failed');
      }
    } else {
      _persistStage(taskId, 'synopsis', 'skipped');
    }

    if (qualifiesForOutline) {
      if (outline && outline.chapters && outline.chapters.length > 0) {
        _persistStage(taskId, 'synthesis', 'running');
        console.log(`[Import] Auto-synthesizing initial chapters for ${book.id}...`);
        const synthesisJob = jobRepository.create({
          book_id: book.id,
          type: 'SYNTHESIS',
          status: 'PROCESSING',
          progress: 0,
        });
        try {
          const editorialService = require('./synthesis/editorialService');
          const result = await _writeFirstChapters(editorialService, book.id, synthesisJob.id, resume);
          if (result && result.modelUnavailable) {
            // The model did not answer: the chapters stay to be compressed later, and the
            // import must not say they were written.
            console.warn(`[Import] Synthesis skipped for ${book.id}: ${result.modelUnavailable}`);
            jobRepository.fail(synthesisJob.id, new Error(result.modelUnavailable));
            _persistStage(taskId, 'synthesis', 'failed');
          } else {
            jobRepository.complete(synthesisJob.id);
            _persistStage(taskId, 'synthesis', 'done');
          }
          bookRepository.update(book.id, { synthesis_completed_at: new Date().toISOString() });
          if (result) {
            console.log(`[Import] Auto-synthesized ${result.synthesizedCount}/3 chapters for ${book.id}`);
          }
          try {
            const bookLifecycleRepository = require('../repositories/bookLifecycleRepository');
            const existingLc = bookLifecycleRepository.getByBookId(book.id);
            if (existingLc && !existingLc.deleted_at) {
              bookLifecycleRepository.update(book.id, {
                in_library: 1,
                lifecycle_state: existingLc.in_research ? 'active' : 'library_only',
                synthesis_count: Math.max(existingLc.synthesis_count || 0, 1),
              });
            } else if (!existingLc) {
              const bookLifecycleService = require('./lifecycle/bookLifecycleService');
              bookLifecycleService.ensureLifecycle(book.id, { in_library: 1 });
            }
          } catch (lcErr) {
            console.warn(`[Import] Lifecycle update notice for ${book.id}:`, lcErr.message);
          }
        } catch (err) {
          console.warn(`[Import] Synthesis failed: ${err.message}`);
          jobRepository.fail(synthesisJob.id, err);
          _persistStage(taskId, 'synthesis', 'failed');
          bookRepository.update(book.id, { synthesis_completed_at: new Date().toISOString() });
        }
      } else {
        console.warn(`[Import] No outline for ${book.id}; skipping auto-synthesis`);
        _persistStage(taskId, 'synthesis', 'skipped');
        bookRepository.update(book.id, { synthesis_completed_at: new Date().toISOString() });
      }
    } else {
      _persistStage(taskId, 'synthesis', 'skipped');
      bookRepository.update(book.id, { synthesis_completed_at: new Date().toISOString() });
    }

    _persistStage(taskId, 'attribution', 'running');
    // Awaited PROVENANCE_VERIFY pass
    const provenanceResolver = require('./semantic/provenanceResolver');
    try {
      const pvRes = await provenanceResolver.triggerVerificationForBook(book.id, {
        shouldStop: () => Boolean(taskId) && require('./ingestion/importQueueService')._isCancelled(taskId),
      });
      _persistStage(taskId, 'attribution', 'done');
      bookRepository.update(book.id, { attribution_completed_at: new Date().toISOString() });
      console.log(`[Import] Provenance verified for ${book.id}: ${pvRes ? pvRes.verifiedCount : 0} chapter(s)`);
    } catch (pvErr) {
      console.warn(`[Import] Provenance verification warning for ${book.id}:`, pvErr.message);
      _persistStage(taskId, 'attribution', 'failed');
      bookRepository.update(book.id, { attribution_completed_at: new Date().toISOString() });
    }

    // Ensure lifecycle reflects in_library = 1 if smart chapters exist
    try {
      const bookLifecycleRepository = require('../repositories/bookLifecycleRepository');
      const db = getDatabase();
      const smartRow = db.prepare("SELECT 1 FROM smart_chapters WHERE book_id = ? LIMIT 1").get(book.id);
      if (smartRow) {
        const curLc = bookLifecycleRepository.getByBookId(book.id);
        if (curLc && !curLc.deleted_at && curLc.in_library !== 1) {
          bookLifecycleRepository.update(book.id, {
            in_library: 1,
            lifecycle_state: curLc.in_research ? 'active' : 'library_only',
            synthesis_count: Math.max(curLc.synthesis_count || 0, 1),
          });
        }
      }
    } catch (_) {}
  } catch (err) {
    console.error(`[Import] Post-ingest pipeline failed for ${book.id}:`, err.message);
    throw err;
  } finally {
    const totalSec = ((Date.now() - pipelineT0) / 1000).toFixed(1);
    console.log(
      `\n============================================================\n` +
      `📊 PIPELINE TELEMETRY SUMMARY: "${book.title}" (${totalSec}s total)\n` +
      `  - 1. Ingest & Parse:   ${((stageTimings.ingestMs || 0) / 1000).toFixed(1)}s\n` +
      `  - 2. Semantic Index:   ${((stageTimings.indexMs || 0) / 1000).toFixed(1)}s\n` +
      `  - 3. Classification:   ${((stageTimings.classifyMs || 0) / 1000).toFixed(1)}s\n` +
      `  - 4. Outline Gen:      ${((stageTimings.outlineMs || 0) / 1000).toFixed(1)}s\n` +
      `  - 5. Synopsis Gen:     ${((stageTimings.synopsisMs || 0) / 1000).toFixed(1)}s\n` +
      `============================================================\n`
    );
  }
}

const FIRST_CHAPTERS = 3; // written by the import itself; the rest wait for Compress

/** The import's first chapters. A resumed import writes only those still missing of them. */
async function _writeFirstChapters(editorialService, bookId, jobId, resume) {
  const options = { jobId, callerChecksSources: true };
  const written = resume
    ? getDatabase().prepare("SELECT COUNT(*) AS n FROM smart_chapters WHERE book_id = ? AND status = 'generated'").get(bookId).n
    : 0;
  if (written === 0) return editorialService.synthesizeNextChapters(bookId, FIRST_CHAPTERS, options);
  let result = { synthesizedCount: 0 };
  for (let left = FIRST_CHAPTERS - written; left > 0 && !result.modelUnavailable; left -= 1) {
    const one = await editorialService.synthesizeNextChapters(bookId, 1, options);
    result = { ...one, synthesizedCount: result.synthesizedCount + (one?.synthesizedCount || 0) };
  }
  return result;
}

function _hasFinishedSynopsis(bookId) {
  return Boolean(getDatabase()
    .prepare("SELECT 1 FROM processing_jobs WHERE book_id = ? AND type = 'SYNOPSIS' AND status = 'COMPLETED' LIMIT 1")
    .get(bookId));
}

class BookService {
  classifyPipelineStages(chapterCount, wordCount) {
    return classifyPipelineStages(chapterCount, wordCount);
  }

  getAllBooks() {
    return bookRepository.getAll({ libraryOnly: true });
  }

  getAllSources() {
    return bookRepository.getAllSources({ researchOnly: true });
  }

  getAllDossiers() {
    const raw = bookRepository.getAllDossiers({ researchOnly: true });
    return raw.map((b) => {
      let parsedMeta = {};
      try {
        parsedMeta = typeof b.metadata_json === 'string' ? JSON.parse(b.metadata_json || '{}') : (b.metadata_json || {});
      } catch {}
      return {
        ...b,
        metadata_json: parsedMeta,
        metadata: parsedMeta,
        isDossier: true,
      };
    });
  }

  createDossier({ title, description, author }) {
    if (!title || !title.trim()) {
      throw new Error('Dossier title is required.');
    }
    const id = `book-dossier-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const now = new Date().toISOString();
    const book = this.createBook({
      id,
      title: title.trim(),
      author: author ? author.trim() : 'Research Dossier',
      description: description ? description.trim() : 'Research dossier compiling multiple documents and text sources.',
      content_type: 'research',
      source_format: 'dossier',
      source_site: 'Multi-Source Dossier',
      status: 'active',
      import_started_at: now,
      import_completed_at: now,
      synthesis_completed_at: now,
      attribution_completed_at: now,
      metadata_json: {
        isDossier: true,
        isMultiSource: true,
        sourcesCount: 0,
        sources: [],
        createdAt: now,
      },
    });

    try {
      const bookLifecycleService = require('./lifecycle/bookLifecycleService');
      bookLifecycleService.ensureLifecycle(book.id, { in_research: 1, in_library: 0 });
    } catch (_) {}

    return book;
  }

  async addContentToDossier(dossierId, { title, author, text, description, fileBuffer, originalFilename, titleFromFile = false, url, addId = null }) {
    const dossier = this.getBook(dossierId);
    const already = addId ? await this._finishDossierAdd(dossierId, addId) : null;
    if (already) return already;
    if (!text && !fileBuffer && !url) {
      throw new Error('Text, file, or URL content is required.');
    }

    const trimmedText = typeof text === 'string' ? text.trim() : '';
    let docTitle = (title && title.trim()) || originalFilename || url || 'Research Material';
    const docAuthor = (author && author.trim()) || 'Unknown Author';

    let parsed = null;
    try {
      parsed = await ingestionService.ingest({
        title: docTitle,
        author: docAuthor,
        rawText: trimmedText,
        fileBuffer,
        originalFilename,
        url,
        contentType: 'research',
        contentOnly: true,
      });
    } catch (err) {
      if (!trimmedText) {
        throw err;
      }
      console.warn('[addContentToDossier] Ingestion fallback:', err.message);
    }

    // An e-book is called by the title it states, unless the user gave one (as in importBook).
    if (parsed?.ownTitle && (titleFromFile || !title || !title.trim())) docTitle = parsed.ownTitle;

    if (!trimmedText && (!parsed || !parsed.chapters || parsed.chapters.length === 0)) {
      throw new Error(`Failed to extract content from ${originalFilename || url || 'source'}`);
    }

    const existingChapters = chapterRepository.getByBookId(dossierId);
    let nextNumber = existingChapters.length > 0
      ? Math.max(...existingChapters.map((c) => c.number)) + 1
      : 1;

    const fallbackText = trimmedText || (parsed && parsed.chapters && parsed.chapters[0]?.content) || '';
    const chaptersToAdd = (parsed && parsed.chapters && parsed.chapters.length > 0)
      ? parsed.chapters
      : [{
          title: docTitle,
          content: fallbackText,
          canonicalBlocks: [{ type: 'paragraph', text: fallbackText }],
          wordCount: countWordsFast(fallbackText),
        }];

    bookFiles.keepFigures(dossierId, parsed?.figures);
    const createdChapters = [];
    let addedWords = 0;
    // The chapters and the dossier's list of sources are saved together or not at all, so an
    // app closed part-way never leaves half a source for a Retry to add to.
    const save = getDatabase().transaction(() => {
      for (const ch of chaptersToAdd) {
        const chapterId = `chap-${Date.now()}-${nextNumber}-${Math.random().toString(36).substring(2, 5)}`;
        const savedCh = chapterRepository.create({
          id: chapterId,
          book_id: dossierId,
          number: nextNumber++,
          title: ch.title || docTitle,
          structural_role: ch.structuralRole || 'chapter',
          content: ch.content || fallbackText,
          canonical_content: ch.canonicalBlocks ? JSON.stringify(ch.canonicalBlocks) : null,
          word_count: ch.wordCount || countWordsFast(ch.content || fallbackText),
          metadata_json: JSON.stringify({
            sourceTitle: docTitle,
            sourceAuthor: docAuthor,
            addedAt: new Date().toISOString(),
            ...(ch.metadata || {}),
            ...(addId ? { addId } : {}),
          }),
        });
        createdChapters.push(savedCh);
        addedWords += savedCh.word_count || 0;
      }

      // Update dossier metadata
      let currentMeta = {};
      try {
        currentMeta = typeof dossier.metadata_json === 'string'
          ? JSON.parse(dossier.metadata_json || '{}')
          : (dossier.metadata_json || {});
      } catch {}

      const sources = Array.isArray(currentMeta.sources) ? [...currentMeta.sources] : [];
      sources.push({
        title: docTitle,
        author: docAuthor,
        wordCount: addedWords,
        chaptersCount: createdChapters.length,
        addedAt: new Date().toISOString(),
      });
      currentMeta.sources = sources;
      currentMeta.sourcesCount = sources.length;
      currentMeta.isDossier = true;
      currentMeta.isMultiSource = true;
      const licenses = sourceLicenseStore.save(dossierId, parsed?.licenses, docTitle);
      if (licenses.length) {
        const known = new Set((currentMeta.licenses || []).map((l) => l.id));
        currentMeta.licenses = [...(currentMeta.licenses || []), ...licenses.filter((l) => !known.has(l.id))];
      }

      const allChapters = chapterRepository.getByBookId(dossierId);
      const totalWords = allChapters.reduce((sum, c) => sum + (c.word_count || 0), 0);
      const totalPages = Math.max(1, Math.ceil(totalWords / 250));
      const totalSections = allChapters.reduce((sum, c) => sum + (c.section_count || 0), 0);

      bookRepository.update(dossierId, {
        metadata_json: currentMeta,
        page_count: totalPages,
        section_count: totalSections,
        updated_at: new Date().toISOString(),
      });
    });
    save();

    // Index only the chapters just added. Re-indexing the whole dossier gave every chunk a new
    // id, which cut the Lens chapters already written (in place) off from their sources.
    // Awaited, so the append task ends only when the new source can be planned from
    // (dossierLensService checks that no task is running before it starts).
    try {
      const semanticLifecycle = require('./semantic/semanticLifecycle');
      await semanticLifecycle.indexChapters(createdChapters.map((ch) => ch.id));
    } catch (err) {
      console.warn(`[addContentToDossier] Indexing notice: ${err.message}`);
    }

    return {
      dossier: bookRepository.getById(dossierId),
      sourceTitle: docTitle,
      chaptersAdded: createdChapters,
      totalWords: chapterRepository.getByBookId(dossierId).reduce((sum, c) => sum + (c.word_count || 0), 0),
      addedWords,
    };
  }

  /**
   * An import task's source that is already in the dossier: the app was closed after its chapters
   * were saved, while they were being indexed. Indexes what is missing; null when it is not there.
   */
  async _finishDossierAdd(dossierId, addId) {
    const own = chapterRepository.getByBookId(dossierId).filter((c) => {
      try {
        const meta = typeof c.metadata_json === 'string' ? JSON.parse(c.metadata_json || '{}') : c.metadata_json;
        return meta?.addId === addId;
      } catch {
        return false;
      }
    });
    if (!own.length) return null;
    const semanticChunkRepository = require('../repositories/semanticChunkRepository');
    if (own.some((c) => semanticChunkRepository.getByChapterId(c.id).length === 0)) {
      try {
        await require('./semantic/semanticLifecycle').indexChapters(own.map((c) => c.id));
      } catch (err) {
        console.warn(`[addContentToDossier] Indexing notice: ${err.message}`);
      }
    }
    const ownMeta = own[0].metadata_json;
    return {
      dossier: bookRepository.getById(dossierId),
      sourceTitle: (typeof ownMeta === 'string' ? JSON.parse(ownMeta || '{}') : ownMeta)?.sourceTitle || null,
      chaptersAdded: own,
      totalWords: chapterRepository.getByBookId(dossierId).reduce((sum, c) => sum + (c.word_count || 0), 0),
      addedWords: own.reduce((sum, c) => sum + (c.word_count || 0), 0),
    };
  }

  getBook(id) {
    const book = bookRepository.getById(id);
    if (!book) {
      throw new Error(`Book with ID '${id}' was not found.`);
    }

    const db = getDatabase();
    let lensWordCount = 0;
    const hasSmartTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='smart_chapters'").get();
    if (hasSmartTable) {
      const written = db.prepare("SELECT content FROM smart_chapters WHERE book_id = ? AND status = 'generated'").all(id);
      lensWordCount = written.reduce((sum, chapter) => sum + countWords(chapter.content), 0);
    }
    const lensReadingTimeMinutes = Math.round(lensWordCount / 200);

    return {
      ...book,
      lens_word_count: lensWordCount,
      lens_reading_time_minutes: lensReadingTimeMinutes,
      lensWordCount,
      lensReadingTimeMinutes,
    };
  }

  /** A new title for a book or dossier. Its text, Lens Reading and synopsis stay as they are. */
  renameBook(id, title) {
    const clean = typeof title === 'string' ? title.replace(/[\s\p{Cc}]+/gu, ' ').trim() : '';
    if (!clean) throw Object.assign(new Error('Give the book a title.'), { status: 400 });
    if (clean.length > 300) throw Object.assign(new Error('The title is too long: use at most 300 characters.'), { status: 400 });
    const book = bookRepository.update(id, { title: clean });
    if (!book) throw Object.assign(new Error('This book was not found. It may have been deleted; reload the library.'), { status: 404 });
    return book;
  }

  /**
   * How long the written Lens chapters are against the text they were written from, both in words:
   * { source_words, lens_words }. Chapters not written yet count on neither side. Null when no
   * chapter is written, or when one does not say how long its source was.
   */
  getLensLength(id) {
    const written = getDatabase()
      .prepare("SELECT content, metadata_json FROM smart_chapters WHERE book_id = ? AND status = 'generated'")
      .all(id);
    let sourceWords = 0;
    let lensWords = 0;
    for (const chapter of written) {
      let source = 0;
      try {
        source = Number(JSON.parse(chapter.metadata_json || '{}').source_word_count) || 0;
      } catch {}
      if (source <= 0) return null;
      sourceWords += source;
      lensWords += countWords(chapter.content);
    }
    return lensWords > 0 ? { source_words: sourceWords, lens_words: lensWords } : null;
  }

  createBook(data) {
    if (!data.title || data.title.trim() === '') {
      throw new Error('Book title is required.');
    }

    const id =
      data.id ||
      `book-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

    return bookRepository.create({
      id,
      title: data.title.trim(),
      author: data.author ? data.author.trim() : 'Unknown Author',
      description: data.description ? data.description.trim() : '',
      cover_path: sanitizeCoverPath(data.cover_path),
      content_type: data.content_type || 'novel',
      status: data.status || 'active',
      source_format: data.source_format || 'text',
      source_url: data.source_url || '',
      source_site: data.source_site || '',
      original_filename: data.original_filename || '',
      page_count: data.page_count || 1,
      section_count: data.section_count || 0,
      integrity_status: data.integrity_status || 'valid',
      integrity_warning: data.integrity_warning || '',
      metadata_json: data.metadata_json || {},
      import_started_at: data.import_started_at || null,
      import_completed_at: data.import_completed_at || null,
      synthesis_completed_at: data.synthesis_completed_at || null,
      attribution_completed_at: data.attribution_completed_at || null,
    });
  }

  deleteBook(id, operation = 'B') {
    const bookLifecycleService = require('./lifecycle/bookLifecycleService');
    const upperOp = (operation || 'B').toUpperCase();
    // A book that does not exist has nothing to delete; going on would create a lifecycle row
    // for it (ensureLifecycle), a ghost "archived" entry with no book behind it.
    const db = getDatabase();
    if (!db.prepare('SELECT 1 FROM books WHERE id = ?').get(id)
        && !db.prepare('SELECT 1 FROM book_lifecycle WHERE book_id = ?').get(id)) {
      const err = new Error(`Book with ID '${id}' was not found.`);
      err.status = 404;
      throw err;
    }
    switch (upperOp) {
      case 'A':
        return bookLifecycleService.executeOperationA(id);
      case 'B':
        return bookLifecycleService.executeOperationB(id);
      case 'C':
        return bookLifecycleService.executeOperationC(id);
      case 'D':
        return bookLifecycleService.executeOperationD(id);
      default:
        throw new Error(`Invalid delete operation: ${operation}. Must be one of A, B, C, D.`);
    }
  }

  getChapters(bookId) {
    this.getBook(bookId); // Validates book existence
    return chapterRepository.getByBookId(bookId);
  }

  getChapter(id) {
    const chapter = chapterRepository.getById(id);
    if (!chapter) {
      throw new Error(`Chapter with ID '${id}' was not found.`);
    }
    return chapter;
  }

  addChapter(bookId, data) {
    this.getBook(bookId);
    if (!data.title || data.title.trim() === '') {
      throw new Error('Chapter title is required.');
    }
    if (!data.content || data.content.trim() === '') {
      throw new Error('Chapter content is required.');
    }

    const existingChapters = chapterRepository.getByBookId(bookId);
    const nextNumber =
      existingChapters.length > 0
        ? Math.max(...existingChapters.map((c) => c.number)) + 1
        : 1;

    const chapterId =
      data.id ||
      `ch-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

    // Parse into canonical blocks via Ingestion Service
    let canonicalBlocks = [];
    let wordCount = 0;
    try {
      const parsed = ingestionService.ingest({
        title: data.title,
        rawText: data.content,
        contentType: 'novel',
      });
      if (parsed.chapters && parsed.chapters.length > 0) {
        canonicalBlocks = parsed.chapters[0].canonicalBlocks;
        wordCount = parsed.chapters[0].wordCount;
      }
    } catch {
      canonicalBlocks = null;
      wordCount = data.content.trim().split(/\s+/).length;
    }

    const createdChapter = chapterRepository.create({
      id: chapterId,
      book_id: bookId,
      number: data.number || nextNumber,
      title: data.title.trim(),
      content: data.content.trim(),
      canonical_content: canonicalBlocks
        ? JSON.stringify(canonicalBlocks)
        : null,
      word_count: wordCount || data.content.trim().split(/\s+/).length,
      status: data.status || 'unread',
    });

    try {
      const semanticLifecycle = require('./semantic/semanticLifecycle');
      semanticLifecycle
        .indexChapter(chapterId)
        .catch((e) => console.warn('Chapter indexing warning:', e.message));
    } catch (e) {
      // Non-fatal: chapter is saved even if indexing fails
    }

    return createdChapter;
  }

  updateChapter(id, updates) {
    this.getChapter(id);
    return chapterRepository.update(id, updates);
  }

  /**
   * What Replace in the duplicate-book dialog would delete with the old copy (highlights, notes,
   * edited Lens chapters), and the folder the new copy will go into. Shown in the dialog.
   */
  describeReplacement(bookId, fileHash = null) {
    const db = getDatabase();
    const ann = db
      .prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN trim(note) != '' THEN 1 ELSE 0 END) AS notes FROM annotations WHERE book_id = ?")
      .get(bookId);
    let editedChapters = 0;
    try {
      editedChapters = require('./lens/lensEditService').countEditedChapters(bookId);
    } catch (_) {}
    const folder = db
      .prepare('SELECT f.name FROM book_folders bf JOIN folders f ON f.id = bf.folder_id WHERE bf.book_id = ?')
      .get(bookId);
    return {
      highlights: ann?.n || 0,
      notes: ann?.notes || 0,
      editedChapters,
      folderName: folder?.name || null,
      // The old copy also holds other sources (a dossier): Replace then keeps it and imports
      // this as a separate book (canReplace).
      inDossier: fileHash ? bookRepository.holdsOtherSources(bookId, fileHash) : false,
    };
  }

  /** Replace may delete the old copy only when it holds nothing but this content. */
  canReplace(bookId, fileHash) {
    return !bookRepository.holdsOtherSources(bookId, fileHash);
  }

  /** The 409 message for a duplicate; a dossier that holds the file is kept, not replaced. */
  duplicateMessage(existingBook, fileHash) {
    return this.canReplace(existingBook.id, fileHash)
      ? `This book already exists: "${existingBook.title}". Replace the old version or cancel?`
      : `"${existingBook.title}" already holds this file with other sources. Import it as its own book or cancel?`;
  }

  /**
   * Imports a book from raw text or uploaded file buffer, running through the
   * canonical Ingestion Pipeline (Normalizer -> Structure Detector -> Parser -> Canonical Document)
   */
  async importBook({
    id,
    title,
    author,
    description,
    contentType = 'novel',
    text,
    fileBuffer,
    originalFilename,
    taskId,
    // `title` was only made from the file's name, so the title inside an e-book is the better one.
    titleFromFile = false,
    replace = false,
    // The import queue removes the replaced copy itself, after its last cancel check, so a
    // cancelled replacement never loses both copies; it gets the id back as replacedBookId.
    removeReplaced = true,
    // Called with (bookId, replacedBookId) as soon as the book exists, before it is parsed, so the
    // queue can clean up or go on with it if the import is cancelled, fails or is cut off.
    onBookCreated = null,
  }) {
    const isGuessedTitle = titleFromFile || !title || !title.trim();
    let provisionalTitle = title;
    if (!provisionalTitle && originalFilename) {
      provisionalTitle = path
        .basename(originalFilename, path.extname(originalFilename))
        .replace(/[_-]/g, ' ');
    }
    if (!provisionalTitle || provisionalTitle.trim() === '') {
      provisionalTitle = 'Imported Reading Material';
    }

    const normKey = provisionalTitle.toLowerCase().trim().replace(/\s+/g, ' ');
    const canonical = CANONICAL_SYNTHETIC_ARCHIVE[normKey];
    if (canonical) {
      if (!author || author.trim() === '' || author.trim() === 'Unknown Author') {
        author = canonical.author;
      }
      provisionalTitle = canonical.title;
      if (!title || title.toLowerCase().trim().replace(/\s+/g, ' ') === normKey) {
        title = canonical.title;
      }
    }

    if (
      (!text || text.trim() === '') &&
      (!fileBuffer || fileBuffer.length === 0)
    ) {
      throw new Error('No readable text or file buffer provided for import.');
    }

    // SHA-256 Deduplication check. With replace, the old copy stays until this import has
    // succeeded (removeReplacedBook below), so a failed import never loses it.
    let fileHash = null;
    let replacedBookId = null;
    if (!text || !/^(https?:\/\/[^\s]+)$/.test(text.trim())) {
      const contentToHash = fileBuffer || Buffer.from(text || '', 'utf8');
      fileHash = crypto.createHash('sha256').update(contentToHash).digest('hex');

      const existingBook = bookRepository.findDuplicateByFileHash(fileHash);

      if (existingBook) {
        if (replace && !this.canReplace(existingBook.id, fileHash)) {
          console.log(`[Import] Book ${existingBook.id} holds other sources too; importing this as a separate book and keeping it.`);
        } else if (replace) {
          console.log(`[Import] Importing a replacement for book ${existingBook.id}; the old copy goes once this import succeeds.`);
          replacedBookId = existingBook.id;
        } else {
          const err = new Error(this.duplicateMessage(existingBook, fileHash));
          err.statusCode = 409;
          err.code = 'DUPLICATE_BOOK';
          err.existingBookId = existingBook.id;
          err.existingBookTitle = existingBook.title;
          err.existingBookDetails = this.describeReplacement(existingBook.id, fileHash);
          throw err;
        }
      }
    }

    // 0. Web Acquisition Pipeline
    if (text && /^(https?:\/\/[^\s]+)$/.test(text.trim())) {
      const ingestionResult = await ingestionService.ingest({
        title: provisionalTitle,
        author: author || '',
        description: description || '',
        rawText: text,
        fileBuffer,
        originalFilename,
        contentType,
      });
      if (ingestionResult.webAcquired && ingestionResult.book) {
        return {
          format: 'web',
          book: ingestionResult.book,
          chapterCount:
            (ingestionResult.chapters && ingestionResult.chapters.length) || 1,
          totalWordCount: ingestionResult.totalWordCount || 0,
          tablesCount: ingestionResult.tablesCount || 0,
          pageCount: ingestionResult.pageCount || 1,
          message: `Successfully acquired web content into library.`,
        };
      }
    }

    // 1. Create a provisional book entry first so polling finds the book immediately
    const provisionalFormat = originalFilename
      ? path.extname(originalFilename).replace('.', '').toLowerCase()
      : 'text';

    const importStartedAt = new Date().toISOString();
    const book = this.createBook({
      ...(id ? { id } : {}),
      title: provisionalTitle.trim(),
      author: (author || '').trim() || 'Unknown Author',
      description:
        description ||
        `Importing ${originalFilename || provisionalFormat}...`,
      content_type: contentType,
      source_format: provisionalFormat,
      original_filename: originalFilename || '',
      status: 'processing',
      import_started_at: importStartedAt,
      metadata_json: fileHash ? { file_hash: fileHash } : {},
    });

    onBookCreated?.(book.id, replacedBookId);

    const pipelineT0 = Date.now();
    const stageTimings = {};

    // 2. Create Ingestion Job at start of lifecycle (0%)
    const job = jobRepository.create({
      book_id: book.id,
      type: 'INGEST',
      status: 'PROCESSING',
      progress: 0,
    });
    jobRepository.update(job.id, { progress: 5 }); // 5%: format and inputs verified

    try {
      // 3. Process through Ingestion Service Pipeline (20% before parse, 60% after parse)
      jobRepository.update(job.id, { progress: 20 });
      const t0Ingest = Date.now();
      const ingestionResult = await ingestionService.ingest({
        title: provisionalTitle,
        author: author || '',
        description: description || '',
        rawText: text || '',
        fileBuffer,
        originalFilename,
        contentType,
      });
      stageTimings.ingestMs = Date.now() - t0Ingest;
      jobRepository.update(job.id, { progress: 60 });
      console.log(`[Pipeline] Stage 1/5: INGEST complete in ${(stageTimings.ingestMs / 1000).toFixed(2)}s`);

      if (ingestionResult.webAcquired && ingestionResult.book) {
        jobRepository.complete(job.id);
        return {
          format: 'web',
          book: ingestionResult.book,
          chapterCount:
            (ingestionResult.chapters && ingestionResult.chapters.length) || 1,
          totalWordCount: ingestionResult.totalWordCount || 0,
          tablesCount: ingestionResult.tablesCount || 0,
          pageCount: ingestionResult.pageCount || 1,
          message: `Successfully acquired web content into library.`,
        };
      }

      const ownTitle = isGuessedTitle && !canonical ? ingestionResult.ownTitle : '';
      const finalTitle = ownTitle || title || ingestionResult.title || provisionalTitle;
      const finalAuthor = author || ingestionResult.author || 'Unknown Author';

      // 75%: after chapter detection and section analysis
      jobRepository.update(job.id, { progress: 75 });

      bookFiles.keepSource(book.id, fileBuffer, originalFilename);
      bookFiles.keepFigures(book.id, ingestionResult.figures);
      const licenses = sourceLicenseStore.save(book.id, ingestionResult.licenses);

      // Update book with rich parsed metadata
      bookRepository.update(book.id, {
        title: finalTitle.trim(),
        author: finalAuthor.trim(),
        description:
          description ||
          `Imported from ${originalFilename || ingestionResult.format}.`,
        content_type: contentType,
        source_format: ingestionResult.format,
        original_filename: originalFilename || '',
        page_count: ingestionResult.pageCount || 1,
        section_count: ingestionResult.sectionCount || 0,
        integrity_status: ingestionResult.integrityStatus || 'valid',
        integrity_warning: ingestionResult.integrityWarning || '',
        status: 'active',
        metadata_json: {
          file_hash: fileHash,
          tablesCount: ingestionResult.tablesCount || 0,
          sectionCount: ingestionResult.sectionCount || 0,
          sourceFormat: ingestionResult.format,
          importedAt: new Date().toISOString(),
          parse_mode: ingestionResult.parse_mode || 'book',
          parse_confidence:
            typeof ingestionResult.parse_confidence === 'number'
              ? ingestionResult.parse_confidence
              : 1.0,
          ...(licenses.length ? { licenses } : {}),
          ...(ingestionResult.importReport ? { importReport: ingestionResult.importReport } : {}),
        },
      });

      // 85%: after canonical normalization
      jobRepository.update(job.id, { progress: 85 });

      // 4. Transform into Chapter Entities
      const chapterEntities = ingestionResult.chapters.map((ch, idx) => ({
        id: `ch-${book.id}-${idx + 1}-${Math.random()
          .toString(36)
          .substring(2, 6)}`,
        book_id: book.id,
        number: idx + 1,
        title: ch.title,
        structural_role: ch.structuralRole || 'chapter',
        section_count:
          ch.sectionCount || (ch.sections ? ch.sections.length : 0),
        content: ch.content,
        canonical_content: JSON.stringify(ch.canonicalBlocks),
        metadata_json: JSON.stringify(ch.metadata || {}),
        word_count: ch.wordCount,
        status: 'unread',
      }));

      // 5. Batch Insert Chapters
      chapterRepository.createBatch(chapterEntities);

      // 95%: after DB write
      jobRepository.update(job.id, { progress: 95 });

      bookRepository.update(book.id, {
        import_completed_at: new Date().toISOString(),
      });
      _persistStage(taskId, 'ingest', 'done');

      // 6. Complete Job (100%)
      jobRepository.complete(job.id);

      // 7. Auto-index imported book into Semantic Memory only if content is valid.
      //    Then, if it qualifies, generate outline + auto-synthesize first 3 chapters.
      //    This whole chain runs in the background after the HTTP response is returned.
      const isValidContent =
        ingestionResult.integrityStatus !== 'empty_content' &&
        (ingestionResult.totalWordCount > 0 ||
          (chapterEntities.length > 0 &&
            chapterEntities[0].word_count > 0));

      if (isValidContent) {
        if (config.USE_PYTHON_EMBEDDER) {
          try {
            const { warmModel } = require('./ai/sidecarBase');
            warmModel('embed', null, { fireAndForget: true }).catch(() => {});
          } catch (_) {}
        }
        const totalWords =
          ingestionResult.totalWordCount ||
          chapterEntities.reduce((acc, c) => acc + (c.word_count || 0), 0);
        const { qualifiesForOutline, qualifiesForSynopsis } = classifyPipelineStages(
          chapterEntities.length,
          totalWords
        );

        console.log(`[Import] Indexing ${book.id}...`);
        await _runPostIngestPipeline(book, {
          jobId: job.id,
          taskId,
          chapterEntities,
          totalWords,
          pipelineT0,
          stageTimings,
          qualifiesForOutline,
          qualifiesForSynopsis,
        });
      } else {
        _persistStage(taskId, 'semantic_index', 'skipped');
        _persistStage(taskId, 'classify', 'skipped');
        _persistStage(taskId, 'outline', 'skipped');
        _persistStage(taskId, 'synopsis', 'skipped');
        _persistStage(taskId, 'synthesis', 'skipped');
        _persistStage(taskId, 'attribution', 'skipped');
        bookRepository.update(book.id, {
          synthesis_completed_at: new Date().toISOString(),
          attribution_completed_at: new Date().toISOString(),
        });
      }

      // The new copy is in: remove the one it replaces (the duplicate-book dialog's Replace).
      if (replacedBookId && removeReplaced) {
        try {
          const bookLifecycleService = require('./lifecycle/bookLifecycleService');
          bookLifecycleService.removeReplacedBook(replacedBookId, book.id);
        } catch (delErr) {
          console.warn(`[Import] Could not remove the replaced book ${replacedBookId}:`, delErr.message);
        }
      }

      // 8. Return final book state with full pipeline results
      return {
        book: bookRepository.getById(book.id) || book,
        replacedBookId,
        format: ingestionResult.format,
        chapterCount: chapterEntities.length,
        pageCount: ingestionResult.pageCount || 1,
        sectionCount: ingestionResult.sectionCount || 0,
        tablesCount: ingestionResult.tablesCount || 0,
        totalWordCount: ingestionResult.totalWordCount,
        integrityStatus: ingestionResult.integrityStatus || 'valid',
        integrityWarning: ingestionResult.integrityWarning || '',
        chapters: chapterRepository.getByBookId(book.id),
        job: jobRepository.getById(job.id),
      };
    } catch (err) {
      jobRepository.fail(job.id, err);
      try {
        bookRepository.update(book.id, { status: 'failed' });
      } catch (_) {}
      throw err;
    }
  }

  /**
   * Resets database to clean initial state with sample books
   */
  resetDevelopmentData() {
    return resetAndSeedDatabase();
  }

  async runPostIngestPipeline(book, options = {}) {
    return _runPostIngestPipeline(book, options);
  }

  /**
   * Writes a whole Lens Reading again, in place: resets every Lens chapter to pending and queues
   * the pipeline, which plans the outline again from every chunk. The reader's edits are replaced
   * only with confirmReplaceEdits (they stay in each chapter's history); otherwise it throws a
   * 409 'has_edits'. Used by POST /api/books/:id/resynthesize and dossierLensService ('whole').
   */
  async resynthesizeWholeBook(id, { confirmReplaceEdits = false } = {}) {
    const db = getDatabase();
    const book = bookRepository.getById(id);
    if (!book) {
      const err = new Error(`Book ${id} not found`);
      err.status = 404;
      throw err;
    }

    const lensEditService = require('./lens/lensEditService');
    const editedChapters = lensEditService.countEditedChapters(id);
    if (editedChapters > 0) {
      if (confirmReplaceEdits !== true) {
        const err = new Error(`${editedChapters} chapter${editedChapters === 1 ? ' has' : 's have'} your edits. Writing the book again replaces them; the edited versions stay in history.`);
        err.status = 409;
        err.code = 'has_edits';
        err.editedChapters = editedChapters;
        throw err;
      }
      lensEditService.snapshotEditedChapters(id, 'resynthesis');
    }

    // smart_chapters has no word_count column: setting one made this fail on every call
    // (Book page → ··· → Compress failed chapters again).
    const now = new Date().toISOString();
    db.prepare(`
      UPDATE smart_chapters
      SET status = 'pending',
          content = NULL,
          synthesis_type = NULL,
          metadata_json = '{}',
          updated_at = ?
      WHERE book_id = ?
    `).run(now, id);
    try {
      db.prepare(`
        DELETE FROM paragraph_attributions
        WHERE smart_chapter_id IN (SELECT id FROM smart_chapters WHERE book_id = ?)
      `).run(id);
    } catch (_) {}
    db.prepare('UPDATE books SET synthesis_completed_at = NULL, updated_at = ? WHERE id = ?').run(now, id);

    const importQueueService = require('./ingestion/importQueueService');
    return importQueueService.enqueueResynthesis({
      dossierId: id,
      bookId: id,
      title: book.title,
      contentType: book.content_type || 'novel',
    });
  }

  /**
   * Goes on with an import whose text was fully saved (import_completed_at) before it failed or
   * the app was closed. Chapters already written, and anything the reader did with them, stay.
   */
  async resumeImport(bookId, taskId) {
    const book = bookRepository.getById(bookId);
    if (!book) throw new Error(`Book not found: ${bookId}`);
    bookRepository.update(bookId, { status: 'active' });
    _persistStage(taskId, 'ingest', 'done');

    const chapterEntities = chapterRepository.getByBookId(bookId) || [];
    const totalWords = chapterEntities.reduce((acc, c) => acc + (c.word_count || 0), 0);
    const hasText = totalWords > 0 && book.integrity_status !== 'empty_content';
    let isMultiSource = false;
    try {
      isMultiSource = Boolean(JSON.parse(book.metadata_json || '{}').isMultiSource);
    } catch (_) { /* not a web dossier */ }

    const webAcquisitionService = require('./web/webAcquisitionService');
    if (!hasText || (book.source_format === 'web' && !isMultiSource)) {
      await webAcquisitionService.finishSingle(bookId, taskId, hasText);
    } else {
      const stages = isMultiSource
        ? {
          qualifiesForOutline: webAcquisitionService.multiQualifiesForOutline(chapterEntities.length, totalWords),
          qualifiesForSynopsis: true,
        }
        : classifyPipelineStages(chapterEntities.length, totalWords);
      try {
        await _runPostIngestPipeline(book, {
          taskId,
          chapterEntities,
          totalWords,
          qualifiesForOutline: stages.qualifiesForOutline,
          qualifiesForSynopsis: stages.qualifiesForSynopsis,
          resume: true,
        });
      } catch (err) {
        bookRepository.update(bookId, { status: 'failed' });
        throw err;
      }
    }
    return { book: bookRepository.getById(bookId) };
  }

  async runPipelineForBook(bookId, taskId) {
    const book = bookRepository.getById(bookId);
    if (!book) return;
    const chapterEntities = chapterRepository.getByBookId(bookId) || [];
    const totalWords = chapterEntities.reduce((acc, c) => acc + (c.word_count || 0), 0);
    const { qualifiesForOutline, qualifiesForSynopsis } = classifyPipelineStages(
      chapterEntities.length,
      totalWords
    );
    await _runPostIngestPipeline(book, {
      taskId,
      chapterEntities,
      totalWords,
      qualifiesForOutline: chapterEntities.length > 0,
      qualifiesForSynopsis: chapterEntities.length > 0,
    });
  }

  async resynthesizeChapter(bookId, chapterId, options = {}) {
    const synthesisService = require('./synthesis/synthesisService');
    const smartChapterRepository = require('../repositories/smartChapterRepository');
    const chapterRepository = require('../repositories/chapterRepository');

    let smartChapter = smartChapterRepository.getById(chapterId);
    if (!smartChapter || smartChapter.book_id !== bookId) {
      const allSmart = smartChapterRepository.getByBookId(bookId);
      smartChapter = allSmart.find(
        (sc) =>
          sc.id === chapterId ||
          sc.id === `smart-${bookId}-ch-${chapterId}` ||
          String(sc.sequence) === String(chapterId)
      );
      if (!smartChapter) {
        const rawChapter = chapterRepository.getById(chapterId);
        if (rawChapter) {
          smartChapter = allSmart.find((sc) => sc.sequence === rawChapter.number);
        }
      }
    }

    if (!smartChapter) {
      const err = new Error(`Smart chapter not found for chapter ${chapterId} in book ${bookId}`);
      err.statusCode = 404;
      throw err;
    }

    return await synthesisService.resynthesizeChapter(smartChapter.id, {
      ...options,
      force: true,
      resynthesis_source: options.customInstruction ? 'custom' : (options.resynthesis_source || 'manual'),
    });
  }
}

const bookServiceInstance = new BookService();
bookServiceInstance.classifyPipelineStages = classifyPipelineStages;
module.exports = bookServiceInstance;
module.exports.classifyPipelineStages = classifyPipelineStages;