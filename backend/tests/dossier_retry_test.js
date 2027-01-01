'use strict';
/**
 * Retry after a cancel that lands while a source is being added to a dossier (session 44).
 *
 * The add finishes and is logged before the queue sees the cancel, so the task ends
 * "cancelled" with the source already in the dossier. Retry runs the same task again.
 *
 * T1 pasted text into an existing dossier: Retry does not add it a second time
 * T2 pasted text into a new dossier: Retry reuses the dossier the first run made
 * T3 a file into an existing dossier: the cancel never erases the dossier, and Retry does not
 *    add the file again
 * T4 a web page into an existing dossier: Retry does not add it again
 * T5 the app closed while a saved source was being indexed: trying again finds the source, only
 *    indexes it, and the dossier lists it once
 *
 * bookService.addContentToDossier is stubbed (counted) in T1-T4, indexing in T5, so no sidecar, model or network is needed.
 */

const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const { getDatabase } = require('../db/database');
require('../server');
const bookService = require('../services/bookService');
const importQueueService = require('../services/ingestion/importQueueService');
const importQueueRepository = require('../repositories/importQueueRepository');
const appendLogRepository = require('../repositories/appendLogRepository');

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const exists = (id) => Boolean(getDatabase().prepare('SELECT 1 FROM books WHERE id = ?').get(id));

async function waitForTask(id, ms = 30000) {
  const t0 = Date.now();
  for (;;) {
    const t = importQueueRepository.getById(id);
    if (t && ['completed', 'failed', 'cancelled'].includes(t.status)) {
      // cancelTask marks the task at once; wait for the running task to stop and clean up.
      while (importQueueService.isProcessingCount > 0 && Date.now() - t0 < ms) {
        await new Promise((r) => setTimeout(r, 50));
      }
      return importQueueRepository.getById(id);
    }
    if (Date.now() - t0 > ms) throw new Error(`task ${id} still ${t?.status}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function run() {
  console.log('=== dossier_retry_test.js ===');
  const origAdd = bookService.addContentToDossier;
  const calls = [];
  let cancelOnAdd = null; // task id to cancel while the add is running
  bookService.addContentToDossier = async (dossierId, content) => {
    calls.push({ dossierId, title: content.title || content.url || content.originalFilename });
    if (cancelOnAdd) importQueueService.cancelTask(cancelOnAdd);
    return { addedWords: 7 };
  };
  const made = [];
  const tasks = [];

  async function cancelThenRetry(task) {
    tasks.push(task.id);
    cancelOnAdd = task.id;
    importQueueService.tick();
    const cancelled = await waitForTask(task.id);
    cancelOnAdd = null;
    assert.equal(cancelled.status, 'cancelled', cancelled.error || '');
    importQueueService.retryTask(task.id);
    const retried = await waitForTask(task.id);
    assert.equal(retried.status, 'completed', retried.error || '');
    return retried;
  }

  try {
    const dossier = bookService.createDossier({ title: `Retry dossier ${stamp}`, author: 'Research Notes' });
    made.push(dossier.id);

    console.log('T1: pasted text into an existing dossier is added once');
    calls.length = 0;
    let task = await importQueueService.enqueuePaste({ title: `Note ${stamp}`, text: 'A note on tides.', dossierId: dossier.id });
    await cancelThenRetry(task);
    assert.equal(calls.length, 1, 'added once');
    assert.equal(appendLogRepository.getByDossierId(dossier.id).filter((r) => r.source_id === `paste-${task.id}`).length, 1);
    console.log('  ok');

    console.log('T2: pasted text into a new dossier: Retry reuses the dossier it made');
    calls.length = 0;
    const newTitle = `New retry dossier ${stamp}`;
    task = await importQueueService.enqueuePaste({ title: `Note2 ${stamp}`, text: 'Another note.', dossierTitle: newTitle, isNewDossier: true });
    const done = await cancelThenRetry(task);
    const sameTitle = bookService.getAllDossiers().filter((d) => d.title === newTitle);
    made.push(...sameTitle.map((d) => d.id));
    assert.equal(sameTitle.length, 1, 'one dossier, not two');
    assert.equal(done.book_id, sameTitle[0].id);
    assert.equal(calls.length, 1, 'added once');
    console.log('  ok');

    console.log('T3: a file into a dossier: the cancel keeps the dossier; Retry adds it once');
    calls.length = 0;
    task = await importQueueService.enqueueFile({
      file: { buffer: Buffer.from(`File body ${stamp}`, 'utf8'), originalname: `tides-${stamp}.txt` },
      metadata: { dossierId: dossier.id },
    });
    tasks.push(task.id);
    cancelOnAdd = task.id;
    importQueueService.tick();
    const fileCancelled = await waitForTask(task.id);
    cancelOnAdd = null;
    assert.equal(fileCancelled.status, 'cancelled');
    assert.ok(exists(dossier.id), 'the dossier survives a cancelled file add');
    importQueueService.retryTask(task.id);
    const fileDone = await waitForTask(task.id);
    assert.equal(fileDone.status, 'completed', fileDone.error || '');
    assert.equal(calls.length, 1, 'added once');
    console.log('  ok');

    console.log('T4: a web page into a dossier is added once');
    calls.length = 0;
    task = await importQueueService.enqueueWeb({ url: `https://example.com/tides-${stamp}`, title: 'Tides', dossierId: dossier.id });
    await cancelThenRetry(task);
    assert.equal(calls.length, 1, 'added once');
    console.log('  ok');

    console.log('T5: the app closed while a saved source was being indexed');
    bookService.addContentToDossier = origAdd;
    const semanticLifecycle = require('../services/semantic/semanticLifecycle');
    const chapterRepository = require('../repositories/chapterRepository');
    const indexed = [];
    let reached;
    const indexing = new Promise((r) => { reached = r; });
    semanticLifecycle.indexChapters = (ids) => {
      indexed.push(ids);
      // The first time never ends, as when the app is closed.
      if (indexed.length > 1) return Promise.resolve({});
      reached();
      return new Promise(() => {});
    };
    const text = 'The harbour master wrote down every ship that came in on the tide. '.repeat(12);
    const source = { title: `Harbour ${stamp}`, author: 'A. Clerk', text, addId: `paste-closed-${stamp}` };
    const before = chapterRepository.getByBookId(dossier.id).length;
    const listed = () => {
      const meta = bookService.getBook(dossier.id).metadata_json;
      return (typeof meta === 'string' ? JSON.parse(meta) : meta).sources.filter((s) => s.title === source.title).length;
    };
    bookService.addContentToDossier(dossier.id, source);
    await indexing;
    const saved = chapterRepository.getByBookId(dossier.id).length;
    assert.ok(saved > before, 'the source was saved');
    const again = await bookService.addContentToDossier(dossier.id, source);
    assert.equal(chapterRepository.getByBookId(dossier.id).length, saved, 'not saved twice');
    assert.equal(listed(), 1, 'listed once');
    assert.deepEqual(indexed[1], indexed[0], 'the same chapters are indexed');
    assert.ok(again.addedWords > 100);
    // The same text added on purpose, as another task, is still added.
    await bookService.addContentToDossier(dossier.id, { ...source, addId: `paste-other-${stamp}` });
    assert.equal(listed(), 2);
    console.log('  ok');

    console.log('ALL dossier_retry_test.js TESTS PASSED');
  } finally {
    bookService.addContentToDossier = origAdd;
    const db = getDatabase();
    const bookRepository = require('../repositories/bookRepository');
    for (const id of made) {
      try {
        db.prepare('DELETE FROM dossier_append_log WHERE dossier_id = ?').run(id);
        if (exists(id)) bookRepository.delete(id);
      } catch (_) {}
    }
    for (const id of tasks) {
      try {
        importQueueService.removeTask(id);
      } catch (_) {}
    }
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
