'use strict';
/**
 * Replace in the duplicate-book dialog (session 39).
 *
 * T1 a duplicate import answers 409 DUPLICATE_BOOK with existingBookDetails: highlights, notes,
 *    edited Lens chapters and the folder (bookService.importBook, POST /api/books,
 *    POST /api/import/queue/files and /paste)
 * T2 Replace keeps the old copy when the new import fails
 * T3 Replace removes the old copy only after the new import: same clean-up as erasing a book
 *    (cover file, annotations, lifecycle), the cost ledger is kept, and the new copy takes the
 *    old one's folder
 * T4 the import queue routes no longer delete the old copy up front; a pasted-text replacement
 *    removes it when the queue task completes
 * T5 cancelling a file replacement while it runs keeps the old copy (the queue removes it only
 *    after its last cancel check; the cancel deletes only the new copy)
 * T6 Retry runs a cancelled file import again: its uploaded file is kept until the task is
 *    removed or cleared
 * T7 a dossier that holds the file with other sources is never replaced: the 409 says so
 *    (inDossier) and Replace imports a separate book, keeping the dossier
 *
 * Indexing is stubbed, so no sidecar or model is needed.
 */

const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { getDatabase } = require('../db/database');
const config = require('../config');
const app = require('../server');
const bookService = require('../services/bookService');
const ingestionService = require('../services/ingestion/ingestionService');
const semanticLifecycle = require('../services/semantic/semanticLifecycle');
const folderRepository = require('../repositories/folderRepository');
const importQueueService = require('../services/ingestion/importQueueService');
const importQueueRepository = require('../repositories/importQueueRepository');

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const TEXT = `Replace test ${stamp}.\n\nThe harbour was quiet in the morning. Boats waited on the tide.`;
const PASTE = `Pasted replace test ${stamp}. A short note about the harbour and its boats.`;

const exists = (id) => Boolean(getDatabase().prepare('SELECT 1 FROM books WHERE id = ?').get(id));
const count = (sql, ...a) => getDatabase().prepare(sql).get(...a).n;

function decorate(bookId, folderId, coverRel) {
  const db = getDatabase();
  const now = new Date().toISOString();
  const scId = `${bookId}-sc-edited`;
  db.prepare(
    `INSERT INTO smart_chapters (id, book_id, sequence, title, status, planned_source_section_ids, content, metadata_json, created_at, updated_at)
     VALUES (?, ?, 99, 'Edited', 'generated', '[]', 'Mine.', ?, ?, ?)`,
  ).run(scId, bookId, JSON.stringify({ canonicalBlocks: [{ id: 'lp-e', type: 'paragraph', text: 'Mine.', origin: 'edited' }] }), now, now);
  const ann = db.prepare(
    `INSERT INTO annotations (id, book_id, smart_chapter_id, ranges_json, quote_exact, colour, font, note, created_at, updated_at)
     VALUES (?, ?, ?, '[]', 'Mine', 'yellow', 'reading', ?, ?, ?)`,
  );
  ann.run(`ann-${bookId}-1`, bookId, scId, 'a note', now, now);
  ann.run(`ann-${bookId}-2`, bookId, scId, '', now, now);
  folderRepository.assign([bookId], folderId);
  db.prepare('UPDATE books SET cover_path = ? WHERE id = ?').run(coverRel, bookId);
  db.prepare(
    `INSERT INTO llm_usage (id, book_id, stage, provider, model, total_tokens, created_at)
     VALUES (?, ?, 'synthesis', 'ollama', 'test', 123, ?)`,
  ).run(`usage-${bookId}`, bookId, now);
}

async function waitForTask(id, ms = 30000) {
  const t0 = Date.now();
  for (;;) {
    const t = importQueueRepository.getById(id);
    if (t && ['completed', 'failed', 'cancelled'].includes(t.status)) return t;
    if (Date.now() - t0 > ms) throw new Error(`task ${id} still ${t?.status}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function run() {
  console.log('=== replace_duplicate_test.js ===');
  const origIndexBook = semanticLifecycle.indexBook;
  const origIndexChapter = semanticLifecycle.indexChapter;
  semanticLifecycle.indexBook = async () => ({ skipped: true });
  semanticLifecycle.indexChapter = async () => ({ skipped: true });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const folder = folderRepository.create(`Replace test ${stamp}`);
  const coversDir = path.join(config.STORAGE_DIR, 'covers');
  fs.mkdirSync(coversDir, { recursive: true });
  const coverRel = `covers/replace-test-${stamp}.png`;
  const coverAbs = path.join(config.STORAGE_DIR, coverRel);
  const made = [];

  try {
    const first = await bookService.importBook({ title: `Replace Original ${stamp}`, text: TEXT, contentType: 'novel' });
    const oldId = first.book.id;
    made.push(oldId);
    fs.writeFileSync(coverAbs, 'png');
    decorate(oldId, folder.id, coverRel);

    console.log('T1: 409 says what Replace would delete');
    const want = { highlights: 2, notes: 1, editedChapters: 1, folderName: folder.name, inDossier: false };
    await assert.rejects(
      bookService.importBook({ title: 'Dup', text: TEXT, contentType: 'novel' }),
      (err) => {
        assert.equal(err.code, 'DUPLICATE_BOOK');
        assert.equal(err.existingBookId, oldId);
        assert.deepEqual(err.existingBookDetails, want);
        return true;
      },
    );
    let res = await fetch(`${base}/api/books`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Dup', text: TEXT }),
    });
    assert.equal(res.status, 409);
    assert.deepEqual((await res.json()).existingBookDetails, want);

    const form = new FormData();
    form.append('files', new Blob([Buffer.from(TEXT, 'utf8')], { type: 'text/plain' }), 'dup.txt');
    res = await fetch(`${base}/api/import/queue/files`, { method: 'POST', body: form });
    assert.equal(res.status, 409);
    let json = await res.json();
    assert.equal(json.code, 'DUPLICATE_BOOK');
    assert.equal(json.existingBookTitle, `Replace Original ${stamp}`);
    assert.deepEqual(json.existingBookDetails, want);
    console.log('  ok');

    console.log('T2: a failed replacement keeps the old copy');
    const origIngest = ingestionService.ingest;
    ingestionService.ingest = async () => {
      throw new Error('simulated parse failure');
    };
    try {
      await assert.rejects(
        bookService.importBook({ title: 'Dup', text: TEXT, contentType: 'novel', replace: true }),
        /simulated parse failure/,
      );
    } finally {
      ingestionService.ingest = origIngest;
    }
    assert.ok(exists(oldId), 'old copy still there');
    assert.equal(count('SELECT COUNT(*) AS n FROM annotations WHERE book_id = ?', oldId), 2);
    assert.ok(fs.existsSync(coverAbs), 'cover still there');
    // the failed attempt may leave a failed book row; drop it so it is not a duplicate later
    for (const r of getDatabase().prepare("SELECT id FROM books WHERE id != ? AND metadata_json LIKE ?").all(oldId, '%' + crypto.createHash('sha256').update(TEXT).digest('hex') + '%')) {
      require('../repositories/bookRepository').delete(r.id);
    }
    console.log('  ok');

    console.log('T3: a successful replacement removes the old copy like Delete, and keeps its folder');
    const second = await bookService.importBook({ title: `Replace New ${stamp}`, text: TEXT, contentType: 'novel', replace: true });
    const newId = second.book.id;
    made.push(newId);
    assert.notEqual(newId, oldId);
    assert.ok(exists(newId));
    assert.ok(!exists(oldId), 'old copy removed');
    assert.equal(count('SELECT COUNT(*) AS n FROM annotations WHERE book_id = ?', oldId), 0);
    assert.equal(count('SELECT COUNT(*) AS n FROM smart_chapters WHERE book_id = ?', oldId), 0);
    assert.equal(count('SELECT COUNT(*) AS n FROM book_lifecycle WHERE book_id = ?', oldId), 0);
    assert.equal(count('SELECT COUNT(*) AS n FROM llm_usage WHERE book_id = ?', oldId), 1, 'cost ledger kept');
    assert.ok(!fs.existsSync(coverAbs), 'cover file removed');
    const nf = getDatabase().prepare('SELECT folder_id FROM book_folders WHERE book_id = ?').get(newId);
    assert.equal(nf?.folder_id, folder.id, 'new copy in the old folder');
    console.log('  ok');

    console.log('T4: queue routes keep the old copy until the replacement is in');
    // pasted text: the 409 carries the details, and Replace removes the old copy at completion
    const pasted = await bookService.importBook({ title: `Paste Original ${stamp}`, text: PASTE, contentType: 'novel' });
    made.push(pasted.book.id);
    res = await fetch(`${base}/api/import/queue/paste`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Dup paste', text: PASTE, isNewDossier: true }),
    });
    assert.equal(res.status, 409);
    json = await res.json();
    assert.deepEqual(json.existingBookDetails, { highlights: 0, notes: 0, editedChapters: 0, folderName: null, inDossier: false });

    // Hold the queue so the route's answer can be checked before the task runs.
    const origTick = importQueueService.tick;
    importQueueService.tick = () => {};
    res = await fetch(`${base}/api/import/queue/paste`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: `Dup paste ${stamp}`, text: PASTE, isNewDossier: true, replace: true }),
    });
    assert.equal(res.status, 201);
    const task = (await res.json()).task;
    assert.ok(exists(pasted.book.id), 'old copy kept while the replacement waits');
    assert.equal(importQueueRepository.getById(task.id).source_meta.replacesBookId, pasted.book.id);
    importQueueService.tick = origTick;
    importQueueService.tick();
    const done = await waitForTask(task.id);
    assert.equal(done.status, 'completed', done.error || '');
    if (done.book_id) made.push(done.book_id);
    assert.ok(!exists(pasted.book.id), 'old copy removed once the paste is in');

    // a file: Replace goes through the queue task (source_meta.replace) into importBook
    const FILE_TEXT = `File replace test ${stamp}.\n\nThe lighthouse keeper wrote in his log every evening.`;
    const filed = await bookService.importBook({ title: `File Original ${stamp}`, text: FILE_TEXT, contentType: 'novel' });
    made.push(filed.book.id);
    const fileForm = new FormData();
    fileForm.append('files', new Blob([Buffer.from(FILE_TEXT, 'utf8')], { type: 'text/plain' }), 'lighthouse.txt');
    fileForm.append('replace', 'true');
    importQueueService.tick = () => {};
    res = await fetch(`${base}/api/import/queue/files`, { method: 'POST', body: fileForm });
    assert.equal(res.status, 201);
    const fileTask = (await res.json()).tasks[0];
    assert.ok(exists(filed.book.id), 'old copy kept while the replacement waits');
    assert.equal(importQueueRepository.getById(fileTask.id).source_meta.replace, true);
    importQueueService.tick = origTick;
    importQueueService.tick();
    const fileDone = await waitForTask(fileTask.id);
    assert.equal(fileDone.status, 'completed', fileDone.error || '');
    if (fileDone.book_id) made.push(fileDone.book_id);
    assert.ok(!exists(filed.book.id), 'old copy removed once the file is in');
    assert.ok(exists(fileDone.book_id));
    console.log('  ok');

    console.log('T5: cancelling a running replacement keeps the old copy');
    const CANCEL_TEXT = `Cancel replace test ${stamp}.\n\nThe ferry left late because of the fog.`;
    const kept = await bookService.importBook({ title: `Cancel Original ${stamp}`, text: CANCEL_TEXT, contentType: 'novel' });
    made.push(kept.book.id);
    const cancelForm = new FormData();
    cancelForm.append('files', new Blob([Buffer.from(CANCEL_TEXT, 'utf8')], { type: 'text/plain' }), 'ferry.txt');
    cancelForm.append('replace', 'true');
    importQueueService.tick = () => {};
    res = await fetch(`${base}/api/import/queue/files`, { method: 'POST', body: cancelForm });
    assert.equal(res.status, 201);
    const cancelTask = (await res.json()).tasks[0];
    // The user cancels while the new copy is being indexed, inside importBook.
    let cancelledNewId = null;
    semanticLifecycle.indexBook = async (id) => {
      cancelledNewId = id;
      importQueueService.cancelTask(cancelTask.id);
      return { skipped: true };
    };
    importQueueService.tick = origTick;
    importQueueService.tick();
    const cancelled = await waitForTask(cancelTask.id);
    semanticLifecycle.indexBook = async () => ({ skipped: true });
    assert.equal(cancelled.status, 'cancelled');
    // cancelTask marks the task at once; wait for the running import to stop and clean up
    for (let i = 0; i < 100 && importQueueService.isProcessingCount > 0; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(importQueueService.isProcessingCount, 0, 'the cancelled import stopped');
    assert.ok(exists(kept.book.id), 'old copy kept after a cancelled replacement');
    assert.ok(cancelledNewId, 'the new copy was being imported');
    made.push(cancelledNewId);
    assert.ok(!exists(cancelledNewId), 'the cancelled new copy is erased, not left in Research');
    assert.equal(importQueueRepository.getById(cancelTask.id)?.status, 'cancelled', 'the task stays listed as cancelled');
    console.log('  ok');

    console.log('T6: Retry runs a cancelled file import again (its upload is kept)');
    res = await fetch(`${base}/api/import/queue/${cancelTask.id}/retry`, { method: 'POST' });
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
    const retried = await waitForTask(cancelTask.id);
    assert.equal(retried.status, 'completed', retried.error || '');
    if (retried.book_id) made.push(retried.book_id);
    assert.ok(exists(retried.book_id), 'the retried import made its book');
    assert.ok(!exists(kept.book.id), 'and, as a Replace, removed the old copy once it was in');
    console.log('  ok');

    console.log('T7: a dossier holding the file with other sources is kept; Replace makes a separate book');
    const SOURCE_TEXT = `Dossier source test ${stamp}.\n\nThe tide tables were printed every spring.`;
    const sourceHash = crypto.createHash('sha256').update(Buffer.from(SOURCE_TEXT, 'utf8')).digest('hex');
    const dossier = bookService.createDossier({ title: `Dossier ${stamp}`, author: 'Research Notes' });
    made.push(dossier.id);
    const appendLogRepository = require('../repositories/appendLogRepository');
    const now = new Date().toISOString();
    for (const [n, hash] of [['one', sourceHash], ['two', crypto.createHash('sha256').update(`other ${stamp}`).digest('hex')]]) {
      appendLogRepository.recordAppend({
        dossier_id: dossier.id, book_id: dossier.id, source_id: `src-${n}-${stamp}`, source_type: 'file',
        file_name: `${n}.txt`, file_hash: hash, file_size: 10, char_count: 0, word_count: 0, appended_at: now,
      });
    }
    await assert.rejects(
      bookService.importBook({ title: 'Dup source', text: SOURCE_TEXT, contentType: 'novel' }),
      (err) => {
        assert.equal(err.existingBookId, dossier.id);
        assert.equal(err.existingBookDetails.inDossier, true);
        assert.match(err.message, /Import it as its own book/);
        return true;
      },
    );
    const srcForm = new FormData();
    srcForm.append('files', new Blob([Buffer.from(SOURCE_TEXT, 'utf8')], { type: 'text/plain' }), 'tides.txt');
    res = await fetch(`${base}/api/import/queue/files`, { method: 'POST', body: srcForm });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).existingBookDetails.inDossier, true);
    res = await fetch(`${base}/api/import/queue/paste`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Dup source', text: SOURCE_TEXT }),
    });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).existingBookDetails.inDossier, true);
    // pasted text with Replace: no old copy is marked for removal
    importQueueService.tick = () => {};
    res = await fetch(`${base}/api/import/queue/paste`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: `Dup source ${stamp}`, text: SOURCE_TEXT, isNewDossier: true, replace: true }),
    });
    importQueueService.tick = origTick;
    assert.equal(res.status, 201);
    const srcPasteTask = (await res.json()).task;
    assert.equal(importQueueRepository.getById(srcPasteTask.id).source_meta.replacesBookId ?? null, null);
    importQueueService.cancelTask(srcPasteTask.id);
    // a file with Replace: the new book is made and the dossier stays
    const separate = await bookService.importBook({ title: `Separate ${stamp}`, text: SOURCE_TEXT, contentType: 'novel', replace: true });
    made.push(separate.book.id);
    assert.equal(separate.replacedBookId, null);
    assert.ok(exists(dossier.id), 'dossier kept');
    assert.equal(appendLogRepository.countByDossierId(dossier.id), 2, 'its sources kept');
    assert.ok(exists(separate.book.id));
    console.log('  ok');

    console.log('ALL replace_duplicate_test.js TESTS PASSED');
  } finally {
    semanticLifecycle.indexBook = origIndexBook;
    semanticLifecycle.indexChapter = origIndexChapter;
    const bookRepository = require('../repositories/bookRepository');
    try {
      getDatabase().prepare('DELETE FROM dossier_append_log WHERE dossier_id IN (' + made.map(() => '?').join(',') + ')').run(...made);
    } catch (_) {}
    for (const id of made) {
      try {
        if (exists(id)) bookRepository.delete(id);
      } catch (_) {}
    }
    try {
      getDatabase().prepare('DELETE FROM llm_usage WHERE book_id IN (' + made.map(() => '?').join(',') + ')').run(...made);
    } catch (_) {}
    try {
      folderRepository.remove(folder.id);
    } catch (_) {}
    try {
      fs.unlinkSync(coverAbs);
    } catch (_) {}
    await new Promise((r) => server.close(r));
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
