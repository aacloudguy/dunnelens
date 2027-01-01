'use strict';

/**
 * A dossier's later sources and its Lens Reading.
 *
 * Adding a source to a dossier only adds and indexes its text (importQueueService marks
 * synthesis "skipped"). This service finds the dossier's Lens book, says which of the dossier's
 * chapters it was not planned from, and brings them in, in one of two ways:
 *   - 'new':   plan chapters for the new sources alone and add them after the chapters already
 *              written; nothing written so far changes (writes the first 3, like an import).
 *   - 'whole': plan and write the whole reading again from every source, in place
 *              (bookService.resynthesizeWholeBook; edits need confirmReplaceEdits).
 *
 * Two kinds of dossier:
 *   - in place: the dossier holds its own smart chapters (web "Add N as one dossier").
 *   - separate: "Make the Lens Reading" copied the dossier's chapters into a book-lens-* book,
 *     linked by book_lifecycle.re_synthesis_source_id (routes/resynthesisRoutes.js).
 *
 * Coverage: the Lens book's metadata_json.lensCoverage.throughChapter is the highest dossier
 * chapter number the reading was planned from. Dossier chapters are numbered max+1 on append
 * (bookService.addContentToDossier), so everything above it is new.
 */

const { getDatabase } = require('../../db/database');
const bookRepository = require('../../repositories/bookRepository');
const chapterRepository = require('../../repositories/chapterRepository');
const smartChapterRepository = require('../../repositories/smartChapterRepository');
const outlineRepository = require('../../repositories/outlineRepository');

const FIRST_BATCH = 3;

function parseMeta(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

function httpError(status, code, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function isDossier(book) {
  if (!book) return false;
  const meta = parseMeta(book.metadata_json);
  return book.source_format === 'dossier' || meta.isDossier === true || String(book.id).startsWith('book-dossier-');
}

function hasSmartChapters(bookId) {
  return Boolean(getDatabase().prepare('SELECT 1 FROM smart_chapters WHERE book_id = ? LIMIT 1').get(bookId));
}

/**
 * The dossier and its Lens book, from either id. Null when `id` is neither a dossier nor a
 * Lens book made from one. lensBookId is null for a dossier with no Lens Reading yet.
 */
function findLensBook(id) {
  const db = getDatabase();
  const book = bookRepository.getById(id);
  if (!book) return null;

  let dossierId = null;
  if (isDossier(book)) {
    dossierId = book.id;
  } else {
    const lc = db.prepare('SELECT re_synthesis_source_id FROM book_lifecycle WHERE book_id = ?').get(id);
    const sourceId = lc && lc.re_synthesis_source_id;
    if (sourceId && sourceId !== id && isDossier(bookRepository.getById(sourceId))) {
      dossierId = sourceId;
    }
  }
  if (!dossierId) return null;

  if (hasSmartChapters(dossierId)) {
    return { dossierId, lensBookId: dossierId, inPlace: true };
  }
  // Asked from a Lens book: that book. Asked from the dossier: its newest live Lens book.
  if (id !== dossierId) {
    return { dossierId, lensBookId: id, inPlace: false };
  }
  const row = db.prepare(`
    SELECT b.id FROM books b
    JOIN book_lifecycle l ON l.book_id = b.id
    WHERE l.re_synthesis_source_id = ?
      AND b.id != ?
      AND COALESCE(l.lifecycle_state, 'active') != 'archived'
      AND l.deleted_at IS NULL
    ORDER BY b.created_at DESC
    LIMIT 1
  `).get(dossierId, dossierId);
  return { dossierId, lensBookId: row ? row.id : null, inPlace: false };
}

/** The coverage marker saved with a Lens book; -Infinity when it has none. */
function markedCoverage(lensBookId) {
  const lensBook = bookRepository.getById(lensBookId);
  const marker = parseMeta(lensBook && lensBook.metadata_json).lensCoverage;
  return marker && Number.isFinite(marker.throughChapter) ? marker.throughChapter : -Infinity;
}

/** The highest dossier chapter number the Lens book was planned from. */
function coveredThrough(link) {
  const marked = markedCoverage(link.lensBookId);
  if (Number.isFinite(marked)) return marked;

  const db = getDatabase();
  if (!link.inPlace) {
    // The copies keep the dossier's chapter numbers (routes/resynthesisRoutes.js).
    const row = db.prepare('SELECT MAX(number) AS n FROM chapters WHERE book_id = ?').get(link.lensBookId);
    return row && row.n != null ? row.n : 0;
  }
  // In place, before the marker existed: the chapters there when its chapters were planned.
  const row = db.prepare(`
    SELECT MAX(c.number) AS n FROM chapters c
    WHERE c.book_id = ?
      AND julianday(c.created_at) <= (SELECT MIN(julianday(created_at)) FROM smart_chapters WHERE book_id = ?)
  `).get(link.dossierId, link.dossierId);
  return row && row.n != null ? row.n : 0;
}

function setCoverage(lensBookId, throughChapter) {
  const book = bookRepository.getById(lensBookId);
  if (!book) return;
  const meta = parseMeta(book.metadata_json);
  meta.lensCoverage = { throughChapter, updatedAt: new Date().toISOString() };
  getDatabase().prepare('UPDATE books SET metadata_json = ? WHERE id = ?').run(JSON.stringify(meta), lensBookId);
}

function newDossierChapters(link) {
  const through = coveredThrough(link);
  return chapterRepository.getByBookId(link.dossierId).filter((c) => c.number > through);
}

/**
 * What the Lens Reading is missing: the dossier's chapters above the coverage marker, grouped
 * by the source they came from, oldest first.
 */
function getPending(id) {
  const link = findLensBook(id);
  if (!link) return null;
  const empty = { dossierId: link.dossierId, lensBookId: link.lensBookId, newChapterCount: 0, sources: [], tooShort: false, busy: false };
  if (!link.lensBookId) return empty;

  const chapters = newDossierChapters(link);
  const semanticChunkRepository = require('../../repositories/semanticChunkRepository');
  const semanticChunker = require('../semantic/semanticChunker');
  const sources = [];
  const byKey = new Map();
  for (const ch of chapters) {
    const meta = parseMeta(ch.metadata_json);
    const title = meta.sourceTitle || ch.title || 'Untitled source';
    const key = `${title}\u0000${meta.addedAt || ''}`;
    let entry = byKey.get(key);
    if (!entry) {
      entry = { title, addedAt: meta.addedAt || ch.created_at || null, chapters: 0, words: 0 };
      byKey.set(key, entry);
      sources.push(entry);
    }
    entry.chapters += 1;
    entry.words += ch.word_count || 0;
  }
  // busy: a task for the dossier or its Lens book is queued or running (one adding these sources,
  // or a source still being added); the notice waits instead of offering its buttons.
  // tooShort: the new sources together are too short for one chunk, so no chapter can be planned
  // from them alone. 'whole' still takes them in, joined to the text beside them.
  const tooShort = chapters.length > 0
    && sources.reduce((sum, s) => sum + s.words, 0) < semanticChunker.minWordCount
    && chapters.every((ch) => semanticChunkRepository.getByChapterId(ch.id).length === 0);
  return { ...empty, newChapterCount: chapters.length, sources, tooShort, busy: isBusy(link) };
}

/** A queued or running task for the dossier or its Lens book, or an "All remaining" run. */
function isBusy(link) {
  const ids = [link.dossierId, link.lensBookId].filter(Boolean);
  const placeholders = ids.map(() => '?').join(',');
  const task = getDatabase().prepare(`
    SELECT 1 FROM import_queue
    WHERE status IN ('queued', 'initializing', 'processing')
      AND book_id IN (${placeholders})
    LIMIT 1
  `).get(...ids);
  if (task) return true;
  const editorialService = require('../synthesis/editorialService');
  const run = editorialService.getSynthesisRun(link.lensBookId);
  const batch = editorialService.getSynthesisProgress(link.lensBookId);
  return Boolean((run && run.status === 'running') || (batch && batch.status === 'generating'));
}

/**
 * Copies the dossier's new chapters into a separate Lens book (same numbers, as
 * "Make the Lens Reading" does). Returns the Lens book's copies. In place: the chapters as they are.
 */
function copyNewChapters(link, chapters) {
  if (link.inPlace) return chapters;
  const now = new Date().toISOString();
  const copies = [];
  for (const ch of chapters) {
    const id = `ch-lens-${link.lensBookId}-${ch.number}`;
    const existing = chapterRepository.getById(id);
    if (existing) {
      copies.push(existing);
      continue;
    }
    copies.push(chapterRepository.create({
      id,
      book_id: link.lensBookId,
      number: ch.number,
      title: ch.title,
      content: ch.content || '',
      canonical_content: ch.canonical_content || null,
      word_count: ch.word_count || 0,
      structural_role: ch.structural_role || 'chapter',
      section_count: ch.section_count || 0,
      metadata_json: ch.metadata_json || '{}',
      created_at: now,
      updated_at: now,
    }));
  }
  return copies;
}

/**
 * The Lens book's saved outline. A book with smart chapters but no saved outline gets one made
 * from those chapters, so new chapters can be added after them without replanning the rest.
 */
function ensureOutlineFromChapters(lensBookId) {
  const existing = outlineRepository.getByBookId(lensBookId);
  if (existing) return existing;
  const book = bookRepository.getById(lensBookId);
  const rows = smartChapterRepository.getByBookId(lensBookId);
  const chapters = rows.map((r) => ({
    chapterId: r.id,
    id: r.id,
    sequence: r.sequence,
    title: r.title,
    sourceSectionIds: r.planned_source_section_ids || r.plannedSourceSectionIds || [],
    plannedWordCount: r.planned_word_count || r.plannedWordCount || 1000,
  }));
  outlineRepository.saveOutline({
    outlineId: `book-editorial-${lensBookId}`,
    collectionId: lensBookId,
    title: `Lens Reading: ${book ? book.title : lensBookId}`,
    type: 'single_book',
    chapters,
  });
  return outlineRepository.getByBookId(lensBookId);
}

/**
 * Mode 'new', run by the import queue (importQueueService, resynthesis task, mode add_new).
 * Copies and indexes the new chapters (separate book), plans chapters from their chunks alone,
 * adds them after the last chapter, writes the first few and checks their sources.
 */
async function addNewSourcesToLens(lensBookId, { onStage = () => {}, shouldStop } = {}) {
  const link = findLensBook(lensBookId);
  if (!link || !link.lensBookId) throw new Error(`No Lens Reading found for ${lensBookId}.`);
  const dossierChapters = newDossierChapters(link);
  if (dossierChapters.length === 0) return { addedChapters: 0, synthesized: 0 };
  const through = Math.max(...dossierChapters.map((c) => c.number));
  // Cancel in the import queue: stop before each step and each chapter. Chapters already
  // planned but not written stay pending, as when the model is down.
  const stopped = () => typeof shouldStop === 'function' && shouldStop();
  const stopIfCancelled = () => {
    if (stopped()) throw new Error('Task cancelled by user');
  };

  stopIfCancelled();
  onStage('copy');
  const lensChapters = copyNewChapters(link, dossierChapters);

  // Index only the new chapters: re-indexing the whole book gives every chunk a new id and
  // would cut the chapters already written off from their sources. If one has no chunk (a copy
  // not indexed yet, or a source too short for one), all the new chapters no Lens chapter was
  // planned from are indexed together, so a short source shares a chunk with its neighbour.
  stopIfCancelled();
  onStage('index');
  const semanticLifecycle = require('../semantic/semanticLifecycle');
  const semanticChunkRepository = require('../../repositories/semanticChunkRepository');
  const chunksOf = new Map(lensChapters.map((ch) => [ch.id, semanticChunkRepository.getByChapterId(ch.id)]));
  if (lensChapters.some((ch) => chunksOf.get(ch.id).length === 0)) {
    const planned = new Set(smartChapterRepository.getByBookId(link.lensBookId)
      .flatMap((r) => r.planned_source_section_ids || []));
    const free = lensChapters.filter((ch) => !chunksOf.get(ch.id).some((c) => planned.has(c.id)));
    await semanticLifecycle.indexChapters(free.map((ch) => ch.id));
  }

  stopIfCancelled();
  onStage('plan');
  const editorialService = require('../synthesis/editorialService');
  const book = bookRepository.getById(link.lensBookId);
  const newChapterIds = new Set(lensChapters.map((c) => c.id));
  const { chapters: planned } = await editorialService.planChapters([book], {
    title: book.title,
    chapterIds: newChapterIds,
  });

  const outline = ensureOutlineFromChapters(link.lensBookId);
  const existing = smartChapterRepository.getByBookId(link.lensBookId);
  const lastSeq = existing.reduce((m, r) => Math.max(m, r.sequence || 0), 0);
  const synthesisType = (existing.find((r) => r.synthesis_type) || {}).synthesis_type || 'single_book';
  const usedIds = new Set(existing.map((r) => r.id));

  const outlineEntries = [];
  const rows = [];
  let seq = lastSeq;
  for (const ch of planned) {
    const sourceSectionIds = Array.isArray(ch.sourceSectionIds) ? ch.sourceSectionIds : [];
    if (sourceSectionIds.length === 0) continue;
    seq += 1;
    let id = `smart-${link.lensBookId}-ch-${seq}`;
    while (usedIds.has(id)) id = `${id}x`;
    usedIds.add(id);
    outlineEntries.push({ ...ch, chapterId: id, id, sequence: seq, sourceSectionIds });
    rows.push({
      id,
      book_id: link.lensBookId,
      sequence: seq,
      title: ch.title,
      status: 'pending',
      planned_source_section_ids: sourceSectionIds,
      planned_word_count: ch.plannedWordCount || 1000,
      synthesis_type: synthesisType,
    });
  }
  if (rows.length === 0) throw new Error('No chapters could be planned from the new sources.');
  stopIfCancelled();

  smartChapterRepository.createBatch(rows);
  outlineRepository.saveOutline({
    outlineId: outline.outlineId,
    collectionId: outline.collectionId || link.lensBookId,
    title: outline.title,
    type: outline.type,
    chapters: [...(outline.chapters || []), ...outlineEntries],
    createdAt: outline.createdAt,
  });
  setCoverage(link.lensBookId, through);

  onStage('synthesis');
  const synthesisService = require('../synthesis/synthesisService');
  const { runWithConcurrency } = require('../synthesis/promisePool');
  let synthesized = 0;
  let modelUnavailable = null; // the plain reason, once the model has failed to answer
  // The check below covers these chapters; on a shared graphics card it must not start between them.
  const sourceCheck = require('../ai/aiService').sharesGraphicsCard() ? 'later' : undefined;
  await runWithConcurrency(outlineEntries.slice(0, FIRST_BATCH), require('../ai/aiService').synthesisConcurrency(), async (entry) => {
    // The other chapters would fail the same way: they stay pending for a later try.
    if (modelUnavailable || stopped()) return;
    try {
      const result = await synthesisService.synthesizeChapter(outline.outlineId, entry.chapterId, { fast: false, sourceCheck });
      if (result && !result.skipped) synthesized += 1;
    } catch (err) {
      if (err && err.code === 'model_unavailable') modelUnavailable = err.message;
      console.warn(`[DossierLens] Chapter ${entry.chapterId} failed: ${err.message}`);
    }
  });

  stopIfCancelled();
  onStage('attribution', { previousFailed: Boolean(modelUnavailable) });
  let sourcesChecked = true;
  try {
    await require('../semantic/provenanceResolver').triggerVerificationForBook(link.lensBookId, { shouldStop });
  } catch (err) {
    sourcesChecked = false;
    console.warn(`[DossierLens] Source check notice for ${link.lensBookId}: ${err.message}`);
  }
  try {
    editorialService.reconcileReadingProgress(link.lensBookId);
  } catch (_) { /* reading progress only */ }
  bookRepository.update(link.lensBookId, { updated_at: new Date().toISOString() });

  return { addedChapters: rows.length, synthesized, sourcesChecked, ...(modelUnavailable ? { modelUnavailable } : {}) };
}

/**
 * POST /api/books/:id/dossier-sources/apply. Checks, then queues the work.
 * Throws errors with .status/.code for the route: 404 not_found,
 * 409 nothing_new | busy | too_short | has_edits.
 */
async function apply(id, { mode, confirmReplaceEdits = false } = {}) {
  if (mode !== 'new' && mode !== 'whole') {
    throw httpError(400, 'bad_mode', 'mode must be "new" or "whole".');
  }
  const link = findLensBook(id);
  if (!link || !link.lensBookId) {
    throw httpError(404, 'not_found', 'This dossier has no Lens Reading yet. Use Make the Lens Reading.');
  }
  const pending = getPending(id);
  if (!pending || pending.newChapterCount === 0) {
    throw httpError(409, 'nothing_new', 'Every source in this dossier is already in its Lens Reading.');
  }
  if (isBusy(link)) {
    throw httpError(409, 'busy', 'This book is already being written. Try again when it has finished.');
  }

  if (mode === 'new' && pending.tooShort) {
    throw httpError(409, 'too_short',
      'What you added is too short to get chapters of its own. Re-make the whole reading to put it in with the other sources.');
  }

  const lensBook = bookRepository.getById(link.lensBookId);
  const importQueueService = require('../ingestion/importQueueService');

  if (mode === 'new') {
    const task = await importQueueService.enqueueResynthesis({
      dossierId: link.dossierId,
      bookId: link.lensBookId,
      title: lensBook.title,
      contentType: lensBook.content_type,
      mode: 'add_new',
    });
    return { taskId: task.id, lensBookId: link.lensBookId, mode };
  }

  // 'whole': check edits before changing anything, then bring the chapters in and write it all again.
  const lensEditService = require('./lensEditService');
  const editedChapters = lensEditService.countEditedChapters(link.lensBookId);
  if (editedChapters > 0 && confirmReplaceEdits !== true) {
    throw httpError(409, 'has_edits',
      `${editedChapters} chapter${editedChapters === 1 ? ' has' : 's have'} your edits. Writing the book again replaces them; the edited versions stay in history.`,
      { editedChapters });
  }
  const dossierChapters = newDossierChapters(link);
  copyNewChapters(link, dossierChapters);
  setCoverage(link.lensBookId, Math.max(...dossierChapters.map((c) => c.number)));
  const bookService = require('../bookService');
  const task = await bookService.resynthesizeWholeBook(link.lensBookId, { confirmReplaceEdits: true });
  return { taskId: task.id, lensBookId: link.lensBookId, mode };
}

module.exports = {
  findLensBook,
  getPending,
  apply,
  addNewSourcesToLens,
  setCoverage,
  markedCoverage,
  // for tests
  coveredThrough,
};
