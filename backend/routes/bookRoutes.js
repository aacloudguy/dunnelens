const express = require('express');
const config = require('../config');
const bookService = require('../services/bookService');
const bookFiles = require('../services/bookFiles');
const bookRepository = require('../repositories/bookRepository');
const webAcquisitionService = require('../services/web/webAcquisitionService');
const importQueueService = require('../services/ingestion/importQueueService');

const router = express.Router();
const upload = require('../middleware/upload');

const { getDatabase } = require('../db/database');
const smartChapterRepository = require('../repositories/smartChapterRepository');
const { getLifecycleHandler, readProgressHandler } = require('./lifecycleRoutes');
const bookLifecycleRepository = require('../repositories/bookLifecycleRepository');
const compressionEstimate = require('../services/synthesis/compressionEstimate');
const { publicError } = require('../utils/plainError');

// GET /api/books/compression-runs - "All remaining" runs going now or just ended, for the
// sidebar (any page). Declared before '/:id' so the name is not taken for a book id.
router.get('/compression-runs', (req, res, next) => {
  try {
    // estimate: seconds per chapter measured on this computer, for "about X left".
    res.json({ runs: editorialService.listSynthesisRuns(), estimate: compressionEstimate.current() });
  } catch (err) {
    next(err);
  }
});

// GET /api/books/archived - books deleted from Library and Research, kept for
// their history until "Delete everything" (operation D). Library → Archived books.
router.get('/archived', (req, res, next) => {
  try {
    res.json({ books: bookRepository.getArchived() });
  } catch (err) {
    next(err);
  }
});

// GET /api/books/sources - list all source items
router.get('/sources', (req, res, next) => {
  try {
    const books = bookService.getAllSources();
    return res.json({ books });
  } catch (err) {
    next(err);
  }
});

// GET /api/books/dossiers - list all research dossiers
router.get('/dossiers', (req, res, next) => {
  try {
    const dossiers = bookService.getAllDossiers();
    return res.json({ dossiers });
  } catch (err) {
    next(err);
  }
});

// POST /api/books/dossiers - create a new dossier
router.post('/dossiers', (req, res, next) => {
  try {
    const dossier = bookService.createDossier(req.body);
    return res.status(201).json({ dossier });
  } catch (err) {
    next(err);
  }
});

// POST /api/books/batch-delete - batch delete multiple books
router.post('/batch-delete', (req, res, next) => {
  try {
    const bookIds = Array.isArray(req.body?.bookIds)
      ? req.body.bookIds
      : Array.isArray(req.body?.ids)
      ? req.body.ids
      : [];
    if (!bookIds || bookIds.length === 0) {
      return res.status(400).json({ error: 'No book IDs provided for batch deletion.' });
    }
    const bookRepository = require('../repositories/bookRepository');
    const deletedIds = [];
    for (const id of bookIds) {
      try {
        const deleted = bookRepository.delete(id);
        if (deleted) {
          deletedIds.push(id);
        }
      } catch (err) {
        console.warn(`[bookRoutes] Failed to delete book ${id} during batch delete:`, err.message);
      }
    }
    res.json({
      success: true,
      deletedCount: deletedIds.length,
      deletedIds,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/books/move-to-folder {bookIds, folderId} - file the books in a folder (a book is in
// at most one), or unfile them with folderId null. Declared before '/:id'.
router.post('/move-to-folder', (req, res, next) => {
  const folderRepository = require('../repositories/folderRepository');
  try {
    const bookIds = Array.isArray(req.body?.bookIds) ? req.body.bookIds : [];
    if (bookIds.length === 0) {
      return res.status(400).json({ error: 'No books given to move.' });
    }
    const folderId = req.body?.folderId;
    if (folderId !== null && typeof folderId !== 'string') {
      return res.status(400).json({ error: 'folderId must be a folder id, or null to remove from a folder.' });
    }
    res.json({ success: true, ...folderRepository.assign(bookIds, folderId) });
  } catch (err) {
    if (err instanceof folderRepository.FolderError) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// POST /api/books/dossiers/:id/content - add pasted/document content to an existing dossier
router.post('/dossiers/:id/content', async (req, res, next) => {
  try {
    const result = await bookService.addContentToDossier(req.params.id, req.body);
    return res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

// GET /api/books/:id/dossier-sources/pending - the dossier's sources its Lens Reading was not
// planned from. :id is the dossier or its Lens book (services/lens/dossierLensService.js).
router.get('/:id/dossier-sources/pending', (req, res, next) => {
  try {
    const dossierLensService = require('../services/lens/dossierLensService');
    const pending = dossierLensService.getPending(req.params.id);
    if (!pending) return res.json({ dossierId: null, lensBookId: null, newChapterCount: 0, sources: [], busy: false });
    res.json(pending);
  } catch (err) {
    next(err);
  }
});

// POST /api/books/:id/dossier-sources/apply { mode: 'new' | 'whole', confirmReplaceEdits? }
// Puts the dossier's later sources into its Lens Reading: new chapters after the ones written,
// or the whole reading written again. 202 { taskId, lensBookId }.
router.post('/:id/dossier-sources/apply', async (req, res, next) => {
  try {
    const dossierLensService = require('../services/lens/dossierLensService');
    const { mode, confirmReplaceEdits } = req.body || {};
    const result = await dossierLensService.apply(req.params.id, {
      mode,
      confirmReplaceEdits: confirmReplaceEdits === true,
    });
    res.status(202).json(result);
  } catch (err) {
    if (err.status && err.status < 500) {
      const body = { error: err.message, code: err.code };
      if (err.editedChapters) body.editedChapters = err.editedChapters;
      return res.status(err.status).json(body);
    }
    next(err);
  }
});

// POST /api/books/:dossierId/append-source - append source to research dossier (F79b)
router.post('/:dossierId/append-source', upload.single('file'), async (req, res, next) => {
  try {
    const { dossierId } = req.params;
    const db = getDatabase();
    const dossier = db.prepare('SELECT * FROM books WHERE id = ?').get(dossierId);
    const lifecycle = bookLifecycleRepository.getByBookId(dossierId);
    const isResearch = (dossier && (dossier.content_type === 'research' || dossier.source_format === 'dossier' || (dossier.id && dossier.id.startsWith('book-dossier-')))) ||
                       (lifecycle && lifecycle.in_research === 1);

    if (!dossier || !isResearch) {
      return res.status(404).json({ error: 'Research dossier not found.' });
    }

    let sourceType = req.body.sourceType;
    if (!sourceType && req.file) {
      sourceType = 'file';
    }

    if (!['file', 'web', 'paste'].includes(sourceType)) {
      return res.status(400).json({ error: "Invalid sourceType. Must be one of 'file', 'web', 'paste'." });
    }

    const payload = req.body.payload || req.body;
    let task = null;

    if (sourceType === 'paste') {
      const title = payload.title || 'Pasted Research Document';
      const text = payload.text || '';
      const author = payload.author || '';
      if (!text || text.trim().length === 0) {
        return res.status(400).json({ error: 'Text content is required for paste import.' });
      }
      task = await importQueueService.enqueuePaste({
        title,
        author,
        text,
        dossierId: dossier.id,
        targetDossierId: dossier.id,
      });
    } else if (sourceType === 'web') {
      const url = payload.url;
      if (!url || !url.trim()) {
        return res.status(400).json({ error: 'URL is required for web import.' });
      }
      task = await importQueueService.enqueueWeb({
        url,
        title: payload.title,
        author: payload.author,
        dossierId: dossier.id,
        targetDossierId: dossier.id,
      });
    } else if (sourceType === 'file') {
      let fileBuffer = null;
      let originalFilename = '';
      if (req.file) {
        fileBuffer = req.file.buffer;
        originalFilename = req.file.originalname;
      } else if (payload.fileBuffer) {
        fileBuffer = Buffer.isBuffer(payload.fileBuffer)
          ? payload.fileBuffer
          : Buffer.from(payload.fileBuffer, 'base64');
        originalFilename = payload.originalFilename || 'uploaded_document';
      }
      if (!fileBuffer) {
        return res.status(400).json({ error: 'File buffer or file is required for file import.' });
      }
      task = await importQueueService.enqueueFile({
        file: {
          buffer: fileBuffer,
          originalname: originalFilename,
          size: fileBuffer.length,
        },
        metadata: {
          targetDossierId: dossier.id,
          dossierId: dossier.id,
          title: payload.title,
          author: payload.author,
        },
      });
    }

    return res.status(200).json({ taskId: task.id, dossierId: dossier.id });
  } catch (err) {
    next(err);
  }
});

// GET /api/books - list all books
router.get('/', (req, res, next) => {
  try {
    const books = bookService.getAllBooks();
    const db = getDatabase();
    const smartRows = db.prepare(`
      SELECT DISTINCT book_id
      FROM smart_chapters
      WHERE status = 'generated'
    `).all();
    const smartSet = new Set(smartRows.map((r) => r.book_id));

    const booksWithSmart = books.map((b) => {
      let parsedMeta = {};
      try {
        parsedMeta = typeof b.metadata_json === 'string' ? JSON.parse(b.metadata_json || '{}') : (b.metadata_json || {});
      } catch {}
      return {
        ...b,
        metadata_json: parsedMeta,
        metadata: parsedMeta,
        bibliographic: parsedMeta.bibliographic || null,
        classification: parsedMeta.classification || null,
        has_smart_content: smartSet.has(b.id),
      };
    });

    return res.json({ books: booksWithSmart });
  } catch (err) {
    next(err);
  }
});

// POST /api/books - create empty or metadata-only book, OR ingest pasted text
router.post('/', async (req, res, next) => {
  try {
    const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
    if (text.length > 0) {
      // Paste import: run through full importBook pipeline (chapters + background jobs)
      const result = await bookService.importBook({
        title: req.body.title,
        author: req.body.author,
        description: req.body.description,
        contentType: req.body.contentType || 'other',
        text,
        replace: req.body.replace === 'true' || req.body.replace === true,
      });
      return res.status(201).json(result);
    }
    // Metadata-only create (unchanged)
    const book = bookService.createBook(req.body);
    return res.status(201).json({ book });
  } catch (err) {
    if (err.statusCode === 409 || err.code === 'DUPLICATE_BOOK') {
      return res.status(409).json({
        error: err.message,
        code: 'DUPLICATE_BOOK',
        existingBookId: err.existingBookId,
        existingBookTitle: err.existingBookTitle,
        existingBookDetails: err.existingBookDetails,
      });
    }
    next(err);
  }
});

// POST /api/books/import - import a book with chapters from text or uploaded file
router.post('/import', upload.single('file'), async (req, res, next) => {
  try {
    let text = req.body.text || '';
    let originalFilename = '';
    let fileBuffer = null;

    if (req.file) {
      originalFilename = req.file.originalname;
      fileBuffer = req.file.buffer;
    }

    const result = await bookService.importBook({
      title: req.body.title,
      author: req.body.author,
      description: req.body.description,
      contentType: req.body.contentType || 'novel',
      text,
      fileBuffer,
      originalFilename,
      replace: req.body.replace === 'true' || req.body.replace === true,
    });

    return res.status(201).json(result);
  } catch (err) {
    if (err.statusCode === 409 || err.code === 'DUPLICATE_BOOK') {
      return res.status(409).json({
        error: err.message,
        code: 'DUPLICATE_BOOK',
        existingBookId: err.existingBookId,
        existingBookTitle: err.existingBookTitle,
        existingBookDetails: err.existingBookDetails,
      });
    }
    next(err);
  }
});

// GET /api/books/:id/resume-target - resume from last-read/opened chapter
// POST /api/books/:id/export - a .dunnelens bundle for the iPad/iPhone reader companion
// (Phase 5.1, docs/BUNDLE_FORMAT.md). Snapshots are taken by calling this server over loopback.
// POST /api/books/:id/provenance/verify - check the sources of generated chapters that have none,
// and link the sentences of checked ones to their own sources.
// Answers 202 at once; the check runs in the background (minutes: embeddings, reranker and,
// for close calls, the LLM). GET /api/books/:id reports progress in book.source_check.
router.post('/:id/provenance/verify', (req, res, next) => {
  try {
    const bookRepository = require('../repositories/bookRepository');
    const attributionRepository = require('../repositories/attributionRepository');
    const provenanceResolver = require('../services/semantic/provenanceResolver');
    if (!bookRepository.getById(req.params.id)) {
      return res.status(404).json({ error: `Book with ID '${req.params.id}' was not found.` });
    }
    const summary = attributionRepository.getSourceCheckSummary(req.params.id);
    if (summary.running) {
      return res.status(409).json({ error: 'A source check is already running for this book.', source_check: summary });
    }
    if (summary.chapters === 0) {
      return res.status(409).json({ error: 'This book has no compressed chapters to check.', source_check: summary });
    }
    // Not forced: chapters that already have attribution rows are not checked again, so a
    // failing sidecar can never wipe links that were good (a forced check deletes rows first).
    // Then the checked ones are scored against passages an earlier check left out, and get
    // sentence links where a sentence comes from another passage (splitBookBySentence: reading
    // models only, edited chapters left).
    // One job covers both, so the book reports the check running until the end.
    const jobRepository = require('../repositories/jobRepository');
    const bookId = req.params.id;
    const jobId = `job-check-again-${bookId}-${Date.now()}`;
    jobRepository.create({ id: jobId, book_id: bookId, type: 'PROVENANCE_VERIFY', status: 'PROCESSING', progress: 0 });
    (async () => {
      try {
        await provenanceResolver.triggerVerificationForBook(bookId)
          .catch((err) => console.warn(`[SourceCheck] Book ${bookId}: ${err.message}`));
        const split = await provenanceResolver.splitBookBySentence(bookId);
        console.log(`[SourceCheck] Book ${bookId}: new links for ${split.relinked} paragraphs, sentence links in ${split.paragraphs}, in ${split.chapters} chapters (${split.skippedEdited} edited chapters left as they are).`);
        if (split.incomplete) throw new Error('The reading models did not answer; the remaining chapters keep their links.');
        jobRepository.complete(jobId);
      } catch (err) {
        console.warn(`[SourceCheck] Book ${bookId}: ${err.message}`);
        jobRepository.fail(jobId, err);
      }
    })();
    return res.status(202).json({ accepted: true, source_check: { ...summary, running: true } });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/export', async (req, res, next) => {
  try {
    const { buildBundle, loopbackGet } = require('../services/export/bundleService');
    const get = loopbackGet({ port: req.socket.localPort, token: process.env.DUNNELENS_TOKEN });
    const { buffer, fileName, manifest } = await buildBundle({ bookId: req.params.id, get });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    res.setHeader('X-DunneLens-Bundle-Files', String(manifest.files.length));
    res.send(buffer);
  } catch (err) {
    if (err && err.code && String(err.code).startsWith('BUNDLE')) {
      return res.status(err.status || 500).json({ error: err.message, code: err.code });
    }
    next(err);
  }
});

// POST /api/books/:id/export/dunnenote - the book as a DunneNote notebook, saved to Downloads
// (docs/DUNNENOTE_EXPORT.md). An export only: DunneLens never reads a notebook back.
router.post('/:id/export/dunnenote', async (req, res, next) => {
  try {
    const { loopbackGet, scrubValue } = require('../services/export/bundleService');
    const { exportNotebook } = require('../services/export/notebookExportService');
    const get = loopbackGet({ port: req.socket.localPort, token: process.env.DUNNELENS_TOKEN });
    const result = await exportNotebook({ bookId: req.params.id, get });
    // The full path stays on this computer: the page shows the name and "~/Downloads".
    res.json({ exported: true, name: result.name, folder: scrubValue(result.folder), pages: result.pages, links: result.links, stats: result.stats });
  } catch (err) {
    if (err && err.code && /^(BUNDLE|NOTEBOOK)/.test(String(err.code))) {
      return res.status(err.status || 500).json({ error: err.message, code: err.code });
    }
    next(err);
  }
});

// POST /api/books/:id/export/lens {format: markdown|pdf|epub, includeOriginal, includeAnnotations, includeDistilled} - the Lens Reading
// as a file in Downloads (docs/LENS_EXPORT.md). PDF layout runs in the sidecar.
router.post('/:id/export/lens', async (req, res, next) => {
  try {
    const { loopbackGet, scrubValue } = require('../services/export/bundleService');
    const { exportLens } = require('../services/export/lensExportService');
    const get = loopbackGet({ port: req.socket.localPort, token: process.env.DUNNELENS_TOKEN });
    const { format, includeOriginal, includeAnnotations, includeDistilled } = req.body || {};
    const result = await exportLens({
      bookId: req.params.id,
      format,
      includeOriginal: includeOriginal !== false,
      includeAnnotations: includeAnnotations !== false,
      includeDistilled: includeDistilled === true,
      get,
    });
    // The full path stays on this computer: the page shows the name and "~/Downloads".
    res.json({ exported: true, format, name: result.name, folder: scrubValue(result.folder), bytes: result.bytes, stats: result.stats });
  } catch (err) {
    if (err && err.code && /^(BUNDLE|LENS_EXPORT)/.test(String(err.code))) {
      return res.status(err.status || 500).json({ error: err.message, code: err.code });
    }
    next(err);
  }
});

// POST /api/books/:id/export/references {format: markdown|bibtex, pick?, of?} - the sources the book cites
// as a file in Downloads. `pick` holds places in the list of GET /:id/references, `of` its length.
router.post('/:id/export/references', (req, res, next) => {
  try {
    const { scrubValue } = require('../services/export/bundleService');
    const { exportReferences } = require('../services/export/referencesExportService');
    const { format, pick, of } = req.body || {};
    const result = exportReferences({ bookId: req.params.id, format, pick, of });
    res.json({ exported: true, format, name: result.name, folder: scrubValue(result.folder), bytes: result.bytes, count: result.count });
  } catch (err) {
    if (err && /^REFERENCES_EXPORT/.test(String(err.code))) {
      return res.status(err.status || 500).json({ error: err.message, code: err.code });
    }
    next(err);
  }
});

// opened_at/read_at are stored both as ISO ("…T…Z") and as "YYYY-MM-DD HH:MM:SS": datetime()
// orders them as times (a plain string sort puts any "T" after any space on the same day).
router.get('/:id/resume-target', (req, res, next) => {
  try {
    const db = getDatabase();
    const row = db.prepare(`
      SELECT id, sequence, title,
             COALESCE(read_at, opened_at) AS last_touched
      FROM smart_chapters
      WHERE book_id = ?
        AND status = 'generated'
        AND (read_at IS NOT NULL OR opened_at IS NOT NULL)
      ORDER BY datetime(last_touched) DESC
      LIMIT 1
    `).get(req.params.id);

    if (!row) {
      return res.json({ smartChapterId: null });
    }

    return res.json({
      smartChapterId: row.id,
      sequence: row.sequence,
      title: row.title,
      timestamp: smartChapterRepository.toIso(row.last_touched),
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/books/:id/annotations - highlights and notes, resolved against the current Lens text
// (status anchored | moved | orphaned), in reading order. Bundles carry this snapshot.
router.get('/:id/annotations', (req, res, next) => {
  const annotationService = require('../services/annotations/annotationService');
  try {
    res.json({ annotations: annotationService.listForBook(req.params.id) });
  } catch (err) {
    require('./annotationRoutes').sendAnnotationError(err, res, next);
  }
});

// GET /api/books/:id/glossary - abbreviations the book spells out and uses more than four times
// (services/lens/glossary.js), alphabetical. Bundles carry this snapshot.
router.get('/:id/glossary', (req, res, next) => {
  try {
    if (!bookRepository.getById(req.params.id)) return res.status(404).json({ error: 'This book was not found. It may have been deleted; reload the library.' });
    return res.json({ available: true, entries: require('../services/lens/glossary').getGlossary(req.params.id) });
  } catch (err) {
    return next(err);
  }
});

// GET /api/books/:id/names - the people, organizations, places, laws and works the chapters tell
// about, with who or what they are (services/lens/nameIndex.js), alphabetical. Bundles carry it.
router.get('/:id/names', (req, res, next) => {
  try {
    if (!bookRepository.getById(req.params.id)) return res.status(404).json({ error: 'This book was not found. It may have been deleted; reload the library.' });
    return res.json({ available: true, entries: require('../services/lens/nameIndex').getNames(req.params.id) });
  } catch (err) {
    return next(err);
  }
});

// GET /api/books/:id/references - the works, laws and court cases the book cites, with the passages
// that cite them (services/lens/references.js), alphabetical. No model. Bundles carry it.
router.get('/:id/references', (req, res, next) => {
  try {
    if (!bookRepository.getById(req.params.id)) return res.status(404).json({ error: 'This book was not found. It may have been deleted; reload the library.' });
    return res.json({ available: true, entries: require('../services/lens/references').getReferences(req.params.id) });
  } catch (err) {
    return next(err);
  }
});

// The names a book only mentions (services/lens/nameMentions.js). They join GET /:id/names.
//   GET    /:id/names/collect  how many phrases are left to look at, and how a run is going
//   POST   /:id/names/collect  starts (202), or 200 when nothing is left; needs the language model
//   DELETE /:id/names/collect  stops after the current call; what was answered stays
router.all('/:id/names/collect', async (req, res, next) => {
  try {
    const book = bookRepository.getById(req.params.id);
    if (!book) return res.status(404).json({ error: 'This book was not found. It may have been deleted; reload the library.' });
    const mentions = require('../services/lens/nameMentions');
    if (req.method === 'GET') return res.json(await mentions.status(book.id));
    if (req.method === 'POST') {
      const started = await mentions.start(book);
      return res.status(started ? 202 : 200).json(await mentions.status(book.id));
    }
    if (req.method === 'DELETE') {
      mentions.stop(book.id);
      return res.json(await mentions.status(book.id));
    }
    return res.status(405).json({ error: 'Method not allowed.' });
  } catch (err) {
    return next(err);
  }
});

// The distilled version of a book's Lens chapters (services/lens/distill.js), made only when asked.
//   GET  /:id/distilled       how many chapters have one, and how a run is going
//   POST /:id/distilled       starts with every chapter that has none or an old one (202), or 200 when
//                             nothing is left; needs the language model
//   POST /:id/distilled/stop  stops after the current chapter; what was made stays
router.get('/:id/distilled', (req, res, next) => distilledRoute(req, res, next, () => 200));
router.post('/:id/distilled', (req, res, next) => distilledRoute(req, res, next, (distill, book) => (distill.start(book) ? 202 : 200)));
router.post('/:id/distilled/stop', (req, res, next) => distilledRoute(req, res, next, (distill, book) => { distill.stop(book.id); return 200; }));
function distilledRoute(req, res, next, act) {
  try {
    const book = bookRepository.getById(req.params.id);
    if (!book) return res.status(404).json({ error: 'This book was not found. It may have been deleted; reload the library.' });
    const distill = require('../services/lens/distill');
    return res.status(act(distill, book)).json(distill.status(book.id));
  } catch (err) {
    return next(err);
  }
}

// GET /api/books/:id - get book by ID
router.get('/:id', (req, res, next) => {
  try {
    let book = null;
    try {
      book = bookService.getBook(req.params.id);
    } catch (e) {
      if (e.message && e.message.includes('not found')) {
        return res.status(404).json({ error: `Book with ID '${req.params.id}' was not found.` });
      }
      throw e;
    }
    if (!book) {
      return res.status(404).json({ error: `Book with ID '${req.params.id}' was not found.` });
    }
    const config = require('../config');
    let parsedMeta = {};
    try {
      parsedMeta = typeof book.metadata_json === 'string' ? JSON.parse(book.metadata_json || '{}') : (book.metadata_json || {});
    } catch {}
    return res.json({
      book: {
        ...book,
        metadata_json: parsedMeta,
        metadata: parsedMeta,
        bibliographic: parsedMeta.bibliographic || null,
        classification: parsedMeta.classification || null,
        ai_provider: config.AI_PROVIDER,
        lens_word_count: book.lens_word_count ?? 0,
        lens_reading_time_minutes: book.lens_reading_time_minutes ?? 0,
        lens_length: bookService.getLensLength(book.id),
        source_check: {
          ...require('../repositories/attributionRepository').getSourceCheckSummary(book.id),
          // The next start of the app checks the missing chapters by itself.
          retries_at_start: require('../services/semantic/sourceCheckCatchUp').willTryAgain(book.id),
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/books/:id {title} - rename a book or dossier
router.patch('/:id', (req, res, next) => {
  try {
    const book = bookService.renameBook(req.params.id, req.body?.title);
    return res.json({ success: true, book: { id: book.id, title: book.title } });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    return next(err);
  }
});

// GET /api/books/:id/lifecycle - get complete lifecycle coordination record
router.get('/:id/lifecycle', getLifecycleHandler);

// POST /api/books/:id/lifecycle/read-progress - update reading progress snapshot
router.post('/:id/lifecycle/read-progress', readProgressHandler);

// DELETE /api/books/:id - delete book
router.delete('/:id', (req, res, next) => {
  try {
    const operation = (req.body && req.body.operation) || 'B';
    const result = bookService.deleteBook(req.params.id, operation);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// GET /api/books/:id/chapters - get all chapters for a book
router.get('/:id/chapters', (req, res, next) => {
  try {
    const chapters = bookService.getChapters(req.params.id);
    res.json({ chapters });
  } catch (err) {
    next(err);
  }
});

// POST /api/books/:id/chapters - add a chapter
router.post('/:id/chapters', (req, res, next) => {
  try {
    const chapter = bookService.addChapter(req.params.id, req.body);
    res.status(201).json({ chapter });
  } catch (err) {
    next(err);
  }
});

// GET /api/books/:id/supporting - get supporting materials
router.get('/:id/supporting', (req, res, next) => {
  try {
    const materials = webAcquisitionService.getSupportingMaterials(req.params.id);
    res.json({ success: true, materials });
  } catch (err) {
    next(err);
  }
});

// POST /api/books/:id/supporting - attach supporting material
router.post('/:id/supporting', async (req, res, next) => {
  try {
    const material = await webAcquisitionService.enrichBookWithSupportingMaterial(req.params.id, req.body);
    res.status(201).json({ success: true, material });
  } catch (err) {
    res.status(400).json({ error: publicError(err, 'The supporting material could not be added. Try again.') });
  }
});

const intelligentSummarizer = require('../services/ai/intelligentSummarizer');
const bookClassifier = require('../services/ai/bookClassifier');
const representationRepository = require('../repositories/representationRepository');

// POST /api/books/:id/classify - trigger classification for a book
router.post('/:id/classify', async (req, res, next) => {
  try {
    const classification = await bookClassifier.classifyBook(req.params.id, req.body || {});
    const book = bookService.getBook(req.params.id);
    res.json({
      success: true,
      classification,
      book,
    });
  } catch (err) {
    res.status(400).json({ error: publicError(err, 'The kind of book could not be worked out. Try again.') });
  }
});

const bookBibliographer = require('../services/ai/bookBibliographer');

// POST /api/books/:id/bibliographic - extract or refresh bibliographic metadata
router.post('/:id/bibliographic', async (req, res, next) => {
  try {
    const bibliographic = await bookBibliographer.extractBibliographic(req.params.id, req.body || {});
    const book = bookService.getBook(req.params.id);
    res.json({
      success: true,
      bibliographic,
      book,
    });
  } catch (err) {
    res.status(400).json({ error: publicError(err, 'The book\'s details could not be read. Try again.') });
  }
});

// POST /api/books/:id/synopsis/regenerate - regenerate grounded editorial synopsis (F54)
router.post('/:id/synopsis/regenerate', async (req, res, next) => {
  let book = null;
  try {
    book = bookService.getBook(req.params.id);
  } catch (err) {
    if (err.message && /not found/i.test(err.message)) {
      return res.status(404).json({ error: `Book not found: ${req.params.id}` });
    }
    return next(err);
  }
  if (!book) {
    return res.status(404).json({ error: `Book not found: ${req.params.id}` });
  }

  try {
    const result = await intelligentSummarizer.generateSynopsis(req.params.id, {
      ...req.body,
      forceRefresh: true,
    });
    const updatedBook = bookService.getBook(req.params.id);
    res.json({
      success: true,
      synopsis: result.representation ? result.representation.content : result.synopsis,
      canonicalBlocks: result.canonicalBlocks,
      representation: result.representation,
      book: updatedBook,
    });
  } catch (err) {
    if (err.message && /not found/i.test(err.message)) {
      return res.status(404).json({ error: err.message });
    }
    res.status(400).json({ error: publicError(err, 'The synopsis could not be written again. Try again.') });
  }
});

// POST /api/books/:id/synopsis - generate grounded editorial synopsis
router.post('/:id/synopsis', async (req, res, next) => {
  try {
    const result = await intelligentSummarizer.generateSynopsis(req.params.id, req.body);
    const book = bookService.getBook(req.params.id);
    res.json({
      success: true,
      synopsis: result.representation.content,
      canonicalBlocks: result.canonicalBlocks,
      representation: result.representation,
      book,
    });
  } catch (err) {
    res.status(400).json({ error: publicError(err, 'The synopsis could not be written. Try again.') });
  }
});

// GET /api/books/:id/synopsis - get stored synopsis representation
router.get('/:id/synopsis', (req, res, next) => {
  try {
    const representation = representationRepository.getBookRepresentation(req.params.id, 'SYNOPSIS');
    res.json({ success: true, representation });
  } catch (err) {
    next(err);
  }
});

// POST /api/books/:id/summarize - generate deep, structured Book Summary
router.post('/:id/summarize', async (req, res, next) => {
  try {
    const result = await intelligentSummarizer.generateBookSummary(req.params.id, req.body);
    res.json({
      success: true,
      summary: result.representation.content,
      canonicalBlocks: result.canonicalBlocks,
      representation: result.representation,
    });
  } catch (err) {
    res.status(400).json({ error: publicError(err, 'The summary could not be written. Try again.') });
  }
});

// GET /api/books/:id/summary - get stored book summary representation
router.get('/:id/summary', (req, res, next) => {
  try {
    const representation = representationRepository.getBookRepresentation(req.params.id, 'BOOK_SUMMARY');
    res.json({ success: true, representation });
  } catch (err) {
    next(err);
  }
});

// GET /api/books/:id/licenses/:licenseId - the license text a source came with, word for word
// GET /api/books/:id/figures/:name - a figure's picture as a data URL. JSON, not bytes: bundles
// carry it like every other answer, and an <img> cannot send the token.
router.get('/:id/figures/:name', (req, res) => {
  const image = bookFiles.figureUrl(req.params.id, req.params.name);
  if (!image) return res.status(404).json({ error: 'The picture of this figure was not found. Import the book again to restore it.' });
  return res.json({ image });
});

router.get('/:id/licenses/:licenseId', (req, res, next) => {
  try {
    const text = require('../services/sourceLicenseStore').getText(req.params.id, req.params.licenseId);
    if (!text) return res.status(404).json({ error: 'No license text is stored for this book.' });
    return res.json({ success: true, id: req.params.licenseId, text });
  } catch (err) {
    return next(err);
  }
});

// GET /api/books/:id/representations - get all representations for a book
router.get('/:id/representations', (req, res, next) => {
  try {
    const representations = representationRepository.getAllBookRepresentations(req.params.id);
    res.json({ success: true, representations });
  } catch (err) {
    next(err);
  }
});

// POST /api/books/:id/ask - ask contextual query about book
router.post('/:id/ask', async (req, res, next) => {
  try {
    const { query } = req.body;
    if (!query) {
      return res.status(400).json({ error: 'Query is required.' });
    }
    const result = await intelligentSummarizer.askContextualQuery({
      bookId: req.params.id,
      query,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: publicError(err, 'The question could not be answered. Try again.') });
  }
});

// POST /api/books/:id/quote-into-lens { sourceChapterId, blockId, text?, smartChapterId? }
// Copies original text into the Lens chapter written from it (chunk 4a).
router.post('/:id/quote-into-lens', (req, res, next) => {
  const lensEditService = require('../services/lens/lensEditService');
  try {
    const { smartChapterId, blockId } = lensEditService.quoteIntoBook(req.params.id, req.body || {});
    return res.json({ success: true, smartChapterId, blockId });
  } catch (err) {
    if (err instanceof lensEditService.LensEditError) {
      return res.status(err.status).json({ error: err.message, code: err.code });
    }
    return next(err);
  }
});

// POST /api/books/:id/resynthesize - re-synthesize all failed/fallback or all chapters for a book
router.post('/:id/resynthesize', async (req, res, next) => {
  try {
    const { id } = req.params;
    const task = await bookService.resynthesizeWholeBook(id, {
      confirmReplaceEdits: (req.body || {}).confirmReplaceEdits === true,
    });
    res.json({
      success: true,
      taskId: task.id,
      bookId: id,
      message: 'Book queued for re-synthesis.',
    });
  } catch (err) {
    if (err.status === 404) return res.status(404).json({ error: err.message });
    if (err.code === 'has_edits') {
      return res.status(409).json({ error: err.message, code: 'has_edits', editedChapters: err.editedChapters });
    }
    next(err);
  }
});

// POST /api/books/:bookId/chapters/:chapterId/resynthesize - Custom chapter re-synthesis with user style prompt
router.post('/:bookId/chapters/:chapterId/resynthesize', async (req, res, next) => {
  try {
    const { bookId, chapterId } = req.params;
    const { customInstruction, confirmReplaceEdits = false } = req.body || {};

    const db = getDatabase();
    let book = null;
    try {
      book = bookService.getBook(bookId);
    } catch (bErr) {
      if (bErr.message && (bErr.message.includes('not found') || bErr.message.includes('was not found'))) {
        return res.status(404).json({ error: `Book ${bookId} not found` });
      }
      throw bErr;
    }
    if (!book) {
      return res.status(404).json({ error: `Book ${bookId} not found` });
    }

    // 1. Fetch smart chapter record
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
        const rawChapter = db.prepare('SELECT number FROM chapters WHERE id = ? AND book_id = ?').get(chapterId, bookId);
        if (rawChapter) {
          smartChapter = allSmart.find((sc) => sc.sequence === rawChapter.number);
        }
      }
    }

    if (!smartChapter) {
      return res.status(404).json({ error: `Smart chapter not found for chapter ${chapterId} in book ${bookId}` });
    }

    if (smartChapter.status === 'generating') {
      return res.status(409).json({ error: `Chapter ${smartChapter.id} is currently generating` });
    }

    // 2. Re-synthesize using exact mapped source_chunks and user's custom prompt
    const synthesisService = require('../services/synthesis/synthesisService');
    const result = await synthesisService.resynthesizeChapter(smartChapter.id, {
      force: true,
      customInstruction: typeof customInstruction === 'string' ? customInstruction.trim() : undefined,
      resynthesis_source: 'custom',
      awaitProvenance: true,
      confirmReplaceEdits: confirmReplaceEdits === true,
    });

    // 3. Run/ensure cross-encoder provenance verification on new output
    const provenanceResolver = require('../services/semantic/provenanceResolver');
    try {
      await provenanceResolver.verifyRepresentation(smartChapter.id);
    } catch (pvErr) {
      console.warn(`[Resynthesize] Provenance verification warning for ${smartChapter.id}:`, pvErr.message);
      provenanceResolver.queueVerification(smartChapter.id); // tried again in the background
    }

    // 4. Return updated smart_chapter record with attributions
    const updated = smartChapterRepository.getById(smartChapter.id);
    const attributionRepository = require('../repositories/attributionRepository');
    const attributions = attributionRepository.getBySmartChapterId(smartChapter.id);

    return res.json({
      success: true,
      smartChapter: {
        ...updated,
        attributions,
      },
      result,
    });
  } catch (err) {
    if (err.statusCode === 404) {
      return res.status(404).json({ error: err.message });
    }
    if (err.statusCode === 409) {
      return res.status(409).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    }
    next(err);
  }
});

// Single-Book Smart Reading / Editorial Endpoints
const editorialService = require('../services/synthesis/editorialService');
const synthesisService = require('../services/synthesis/synthesisService');

// POST /api/books/:id/editorial/generate - Generate single-book editorial outline
router.post('/:id/editorial/generate', async (req, res, next) => {
  try {
    const book = bookService.getBook(req.params.id);
    if (!book) {
      return res.status(404).json({ error: 'Book not found' });
    }

    const { topic, fast, title } = req.body || {};
    const outline = await editorialService.generateSingleBookOutline(req.params.id, {
      topic,
      fast: fast === true,
      title,
    });

    res.json({
      success: true,
      status: 'ready',
      outline,
    });
  } catch (err) {
    res.status(400).json({ error: publicError(err, 'The chapters could not be planned. Try again.') });
  }
});

// GET /api/books/:id/editorial - Get single-book editorial outline and chapters status
router.get('/:id/editorial', async (req, res, next) => {
  try {
    const outline = editorialService.getSingleBookOutline(req.params.id);
    if (!outline) {
      return res.json({ status: 'not_generated' });
    }

    // Attach synthesis status to chapters
    const chaptersWithStatus = (outline.chapters || []).map((ch) => {
      const rep = synthesisService.getSynthesis(outline.outlineId, ch.chapterId);
      return {
        ...ch,
        isSynthesized: !!rep,
        synthesizedContent: rep ? rep.content : null,
      };
    });

    res.json({
      status: 'ready',
      outline: {
        ...outline,
        chapters: chaptersWithStatus,
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/books/:id/editorial/synthesize - Synthesize a single chapter in single-book outline
router.post('/:id/editorial/synthesize', async (req, res, next) => {
  try {
    const { chapterId, fast } = req.body;
    if (!chapterId) {
      return res.status(400).json({ error: 'chapterId is required' });
    }

    const outline = editorialService.getSingleBookOutline(req.params.id);
    if (!outline) {
      return res.status(404).json({ error: 'Editorial outline not generated for this book.' });
    }

    const result = await synthesisService.synthesizeChapter(outline.outlineId, chapterId, {
      fast: fast === true,
    });

    res.json({
      success: true,
      ...result,
    });
  } catch (err) {
    res.status(400).json({ error: publicError(err, 'The chapter could not be compressed. Try again.') });
  }
});

// POST /api/books/:id/editorial/synthesize-next - Synthesize next N chapters sequentially
router.post('/:id/editorial/synthesize-next', async (req, res, next) => {
  try {
    const { count, fast } = req.body || {};
    const validCounts = [1, 3, 5, 10];
    if (typeof count !== 'number' || !validCounts.includes(count)) {
      return res.status(400).json({ error: 'Invalid count: must be 1, 3, 5, or 10' });
    }

    if (!bookRepository.getById(req.params.id)) {
      return res.status(404).json({ error: 'Book not found' });
    }
    // A short book has no outline from import; make it now (ensureSingleBookOutline).
    const outline = await editorialService.ensureSingleBookOutline(req.params.id);
    if (!outline) {
      return res.status(404).json({ error: 'DunneLens could not plan the chapters of this book, so there is nothing to compress yet. Check the language model in Settings, then try again.' });
    }
    const run = editorialService.getSynthesisRun(req.params.id);
    if (run && run.status === 'running') {
      return res.status(409).json({ error: 'This book is already being compressed.', code: 'SYNTHESIS_RUN_ACTIVE' });
    }

    const result = await editorialService.synthesizeNextChapters(req.params.id, count, {
      fast: fast === true,
    });

    // The model did not answer and nothing was written: say why, as an error.
    if (result.modelUnavailable && !result.synthesizedCount) {
      return res.status(503).json({ error: result.modelUnavailable, code: 'model_unavailable', ...result });
    }

    res.json({
      success: true,
      ...result,
    });
  } catch (err) {
    if (err.message && err.message.includes('Invalid count')) {
      return res.status(400).json({ error: err.message });
    }
    if (err.message && err.message.includes('No outline')) {
      return res.status(404).json({ error: err.message });
    }
    // Nothing to plan from, for example a text too short to compress (editorialService).
    if (err.status === 422) return res.status(422).json({ error: err.message, code: err.code });
    res.status(500).json({ error: publicError(err, 'The next chapters could not be compressed. Try again.') });
  }
});

// POST /api/books/:id/editorial/synthesize-all - "All remaining": starts a background run that
// compresses every pending chapter (editorialService.startSynthesizeAll). Answers at once (202)
// with the run; progress comes from GET /:id/editorial/progress. 409 while one is going.
router.post('/:id/editorial/synthesize-all', async (req, res, next) => {
  try {
    if (!bookRepository.getById(req.params.id)) {
      return res.status(404).json({ error: 'Book not found' });
    }
    await editorialService.ensureSingleBookOutline(req.params.id);
    const run = editorialService.startSynthesizeAll(req.params.id);
    res.status(202).json({ success: true, run });
  } catch (err) {
    if (err.code === 'SYNTHESIS_RUN_ACTIVE') {
      return res.status(409).json({ error: err.message, code: err.code });
    }
    if (err.message && err.message.includes('No outline')) {
      return res.status(404).json({ error: err.message });
    }
    next(err);
  }
});

// DELETE /api/books/:id/editorial/synthesize-all - stop the run after the chapters in flight.
router.delete('/:id/editorial/synthesize-all', (req, res, next) => {
  try {
    const run = editorialService.stopSynthesizeAll(req.params.id);
    if (!run) return res.status(404).json({ error: 'This book is not being compressed.' });
    res.json({ success: true, run });
  } catch (err) {
    next(err);
  }
});

// GET /api/books/:id/editorial/progress - Get progressive synthesis status
router.get('/:id/editorial/progress', async (req, res, next) => {
  try {
    const outline = editorialService.getSingleBookOutline(req.params.id);
    if (!outline) {
      // A short book has no outline: that is a state, not an error (the Book page asks on
      // every visit). Only a book that does not exist is a 404.
      if (!bookRepository.getById(req.params.id)) {
        return res.status(404).json({ error: `Book ${req.params.id} not found` });
      }
      return res.json({
        success: true,
        total: 0,
        synthesized: 0,
        remaining: 0,
        status: 'not_generated',
        currentChapterId: null,
        startedAt: null,
        run: editorialService.getSynthesisRun(req.params.id) || null,
        batch: null,
        estimate: compressionEstimate.current(),
      });
    }

    const chapters = outline.chapters || [];
    const total = chapters.length;

    let synthesized = 0;
    for (const ch of chapters) {
      const rep = synthesisService.getSynthesis(outline.outlineId, ch.chapterId);
      if (rep) synthesized++;
    }
    const remaining = total - synthesized;

    const inMemoryProgress = editorialService.getSynthesisProgress(req.params.id);
    const run = editorialService.getSynthesisRun(req.params.id);

    let status = 'idle';
    let currentChapterId = null;
    let startedAt = null;

    if ((inMemoryProgress && inMemoryProgress.status === 'generating') || (run && run.status === 'running')) {
      status = 'generating';
      // A run can be going with no "Compress next N" progress in memory.
      currentChapterId = inMemoryProgress?.currentChapterId || null;
      startedAt = inMemoryProgress?.startedAt || null;
    } else if (total > 0 && total === synthesized) {
      status = 'complete';
    }

    res.json({
      success: true,
      total,
      synthesized,
      remaining,
      status,
      currentChapterId,
      startedAt,
      run,
      // A "Compress next N" batch in flight, so the page can show "n of N" after a revisit.
      batch: inMemoryProgress && inMemoryProgress.status === 'generating'
        ? { target: inMemoryProgress.targetCount || 0, done: inMemoryProgress.completedCount || 0 }
        : null,
      // Seconds per chapter measured on this computer with the current model, for the
      // Compress menu (services/synthesis/compressionEstimate.js); reason 'no_history' until
      // a batch has been timed.
      estimate: compressionEstimate.current(),
    });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/books/:id/editorial - Delete/reset single-book editorial outline & representations
router.delete('/:id/editorial', async (req, res, next) => {
  try {
    const outline = editorialService.getSingleBookOutline(req.params.id);
    if (!outline) {
      return res.json({ success: true, message: 'No outline existed to delete.' });
    }

    editorialService.deleteOutline(outline.outlineId);
    res.json({ success: true, message: 'Editorial outline and representations deleted.' });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
