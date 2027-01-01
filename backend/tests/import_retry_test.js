'use strict';
/**
 * Cancel and Retry of an import that makes its own book.
 *
 * The queue used to learn which book a task had made only when the import had finished, and
 * cleaned up cancelled files only. So a cancelled web page left its book and Retry made a second,
 * and a file import cut off by closing the app could not be tried again ("already exists").
 *
 * R1 a web page cancelled while its passages are indexed: its book goes, Retry leaves one book
 * R2 the same for several web pages in one book
 * R3 the app closed while a file was indexed: Retry goes on with the saved book, one copy, and
 *    a highlight made on it stays
 * R4 the app closed while a file was being read: the empty book goes and Retry imports it again
 * R5 a resumed import that is cancelled keeps the book (it was in the library before)
 * R6 going on keeps chapters already written and the plan, and writes only the missing ones
 * R7 a book the reader deleted in between is not brought back: Retry imports a new one
 *
 * Fetching, indexing and the model steps are stubbed: no sidecar, model or network is needed.
 */

const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const { getDatabase } = require('../db/database');
require('../server');
const bookService = require('../services/bookService');
const bookRepository = require('../repositories/bookRepository');
const importQueueService = require('../services/ingestion/importQueueService');
const importQueueRepository = require('../repositories/importQueueRepository');
const semanticLifecycle = require('../services/semantic/semanticLifecycle');
const webFetcher = require('../services/web/webFetcher');
const ingestionService = require('../services/ingestion/ingestionService');
const bookClassifier = require('../services/ai/bookClassifier');
const intelligentSummarizer = require('../services/ai/intelligentSummarizer');
const editorialService = require('../services/synthesis/editorialService');
const provenanceResolver = require('../services/semantic/provenanceResolver');

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const db = () => getDatabase();
const booksTitled = (title) => db().prepare('SELECT * FROM books WHERE title = ?').all(title);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const prose = (seed, n) => `The ${seed} harbour master wrote down every ship that came in on the tide. `.repeat(n);
const titles = [];
const tasks = [];

async function settled(id, ms = 30000) {
  const t0 = Date.now();
  for (;;) {
    const t = importQueueRepository.getById(id);
    if (['completed', 'failed', 'cancelled'].includes(t?.status) && importQueueService.isProcessingCount === 0) return t;
    if (Date.now() - t0 > ms) throw new Error(`task ${id} still ${t?.status}`);
    await sleep(30);
  }
}

async function fileTask(title, words = 40) {
  titles.push(title);
  const task = await importQueueService.enqueueFile({
    file: { buffer: Buffer.from(prose(title, words), 'utf8'), originalname: `${title}.txt` },
    metadata: { title },
  });
  tasks.push(task.id);
  return task;
}

async function run() {
  console.log('=== import_retry_test.js ===');
  // What each step does; a test swaps `onIndex` or `onIngest` to stop the import there.
  let onIndex = async () => {};
  let onIngest = async () => {};
  const indexed = [];
  semanticLifecycle.indexBook = async (id) => {
    indexed.push(id);
    await onIndex(id);
    db().prepare("UPDATE books SET semantic_status = 'indexed' WHERE id = ?").run(id);
    return {};
  };
  const realIngest = ingestionService.ingest.bind(ingestionService);
  ingestionService.ingest = async (args) => { await onIngest(); return realIngest(args); };
  webFetcher.fetch = async (url) => ({
    url, finalUrl: url,
    html: `<html><head><title>Tides</title></head><body><article><h1>Tides</h1><p>${prose('web', 20)}</p><p>${prose('sea', 20)}</p></article></body></html>`,
  });
  bookClassifier.classifyBook = async () => ({});
  intelligentSummarizer.generateSynopsis = async () => ({});
  provenanceResolver.triggerVerificationForBook = async () => ({ verifiedCount: 0 });
  let planned = 0;
  editorialService.generateSingleBookOutline = async () => { planned += 1; return { chapters: [] }; };

  /** As when the app is closed at that step: the run never goes on, and the next start sweeps up. */
  async function closeAppDuring(task, stopAt) {
    let reached;
    const there = new Promise((r) => { reached = r; });
    const never = () => { reached(); return new Promise(() => {}); };
    if (stopAt === 'index') onIndex = never; else onIngest = never;
    importQueueService.tick();
    await there;
    onIndex = async () => {}; onIngest = async () => {};
    importQueueService.isProcessingCount = 0;
    importQueueService.currentTaskIds.clear();
    importQueueService.cancellationTokens.clear();
    // The boot sweep of db/database.js for books that never got their chapters.
    db().prepare("UPDATE books SET status = 'failed' WHERE status = 'processing' AND (SELECT COUNT(*) FROM chapters c WHERE c.book_id = books.id) = 0").run();
    importQueueRepository.markStaleTasksInterrupted();
    assert.equal(importQueueRepository.getById(task.id).status, 'failed');
  }

  async function cancelWhileIndexingThenRetry(task, title) {
    tasks.push(task.id);
    onIndex = async () => { importQueueService.cancelTask(task.id); };
    const cancelled = await settled(task.id);
    onIndex = async () => {};
    assert.equal(cancelled.status, 'cancelled', cancelled.error || '');
    assert.equal(booksTitled(title).length, 0, 'the cancelled book is gone');
    assert.ok(importQueueRepository.getQueue().history.some((t) => t.id === task.id), 'still listed, for Retry');
    importQueueService.retryTask(task.id);
    const done = await settled(task.id);
    assert.equal(done.status, 'completed', done.error || '');
    assert.equal(booksTitled(title).length, 1, 'one book after Retry');
    assert.equal(done.book_id, booksTitled(title)[0].id);
  }

  try {
    console.log('R1: a cancelled web page');
    let title = `Web ${stamp}`; titles.push(title);
    await cancelWhileIndexingThenRetry(await importQueueService.enqueueWeb({ url: 'https://example.com/a', title }), title);

    console.log('R2: cancelled web pages in one book');
    title = `Web many ${stamp}`; titles.push(title);
    await cancelWhileIndexingThenRetry(await importQueueService.enqueueWebMulti({
      sources: [{ url: 'https://example.com/a' }, { url: 'https://example.com/b' }], title,
    }), title);

    console.log('R3: the app closed while a file was indexed');
    title = `Closed late ${stamp}`;
    let task = await fileTask(title);
    await closeAppDuring(task, 'index');
    const [saved] = booksTitled(title);
    const now = new Date().toISOString();
    const annotationColumns = db().prepare('PRAGMA table_info(annotations)').all();
    const row = Object.fromEntries(annotationColumns.filter((c) => c.notnull && c.dflt_value === null).map((c) => [c.name, /INT/i.test(c.type) ? 0 : 'x']));
    Object.assign(row, { id: `ann-${stamp}`, book_id: saved.id });
    for (const c of ['created_at', 'updated_at']) if (annotationColumns.some((x) => x.name === c)) row[c] = now;
    const cols = Object.keys(row);
    db().prepare(`INSERT INTO annotations (${cols.join(',')}) VALUES (${cols.map((c) => `@${c}`).join(',')})`).run(row);
    importQueueService.retryTask(task.id);
    let done = await settled(task.id);
    assert.equal(done.status, 'completed', done.error || '');
    assert.deepEqual(booksTitled(title).map((b) => b.id), [saved.id], 'the same book, once');
    assert.equal(booksTitled(title)[0].status, 'active');
    assert.equal(db().prepare('SELECT COUNT(*) AS n FROM annotations WHERE book_id = ?').get(saved.id).n, 1, 'the highlight stays');

    console.log('R4: the app closed while a file was being read');
    title = `Closed early ${stamp}`;
    task = await fileTask(title);
    await closeAppDuring(task, 'ingest');
    const [empty] = booksTitled(title);
    assert.equal(empty.import_completed_at, null);
    importQueueService.retryTask(task.id);
    done = await settled(task.id);
    assert.equal(done.status, 'completed', done.error || '');
    assert.equal(booksTitled(title).length, 1);
    assert.notEqual(booksTitled(title)[0].id, empty.id);

    console.log('R5: a resumed import that is cancelled keeps the book');
    title = `Resumed ${stamp}`;
    task = await fileTask(title);
    await closeAppDuring(task, 'index');
    onIndex = async () => { importQueueService.cancelTask(task.id); };
    importQueueService.retryTask(task.id);
    done = await settled(task.id);
    onIndex = async () => {};
    assert.equal(done.status, 'cancelled');
    assert.equal(booksTitled(title).length, 1, 'kept');
    importQueueService.retryTask(task.id);
    assert.equal((await settled(task.id)).status, 'completed');
    assert.equal(booksTitled(title).length, 1);

    console.log('R6: chapters already written stay');
    title = `Long ${stamp}`;
    task = await fileTask(title, 200); // over 2,000 words: planned and compressed on import
    await closeAppDuring(task, 'index');
    const { id } = booksTitled(title)[0];
    db().prepare("UPDATE books SET semantic_status = 'indexed' WHERE id = ?").run(id);
    for (const [seq, status] of [[1, 'generated'], [2, 'pending'], [3, 'pending'], [4, 'pending']]) {
      db().prepare(
        `INSERT INTO smart_chapters (id, book_id, sequence, title, status, planned_source_section_ids, content, created_at, updated_at)
         VALUES (?, ?, ?, 'C', ?, '[]', ?, ?, ?)`,
      ).run(`${id}-s${seq}`, id, seq, status, status === 'generated' ? 'Written.' : null, now, now);
    }
    const asked = [];
    editorialService.getSingleBookOutline = () => ({ outlineId: 'o', chapters: [1, 2, 3, 4].map((n) => ({ chapterId: `${id}-s${n}` })) });
    editorialService.synthesizeNextChapters = async (_id, n) => { asked.push(n); return { synthesizedCount: n }; };
    planned = 0; indexed.length = 0;
    importQueueService.retryTask(task.id);
    done = await settled(task.id);
    assert.equal(done.status, 'completed', done.error || '');
    assert.equal(planned, 0, 'not planned again (that deletes the chapters)');
    assert.equal(indexed.length, 0, 'not indexed again');
    assert.deepEqual(asked, [1, 1], 'two of the first three were missing');
    assert.equal(db().prepare('SELECT content FROM smart_chapters WHERE id = ?').get(`${id}-s1`).content, 'Written.');

    console.log('R7: a book deleted in between');
    title = `Deleted ${stamp}`;
    task = await fileTask(title);
    await closeAppDuring(task, 'index');
    const old = booksTitled(title)[0].id;
    require('../services/lifecycle/bookLifecycleService').ensureLifecycle(old);
    db().prepare("UPDATE book_lifecycle SET lifecycle_state = 'archived', in_library = 0, in_research = 0 WHERE book_id = ?").run(old);
    importQueueService.retryTask(task.id);
    done = await settled(task.id);
    assert.equal(done.status, 'completed', done.error || '');
    assert.notEqual(done.book_id, old);

    console.log('✅ import_retry_test.js passed');
  } finally {
    for (const t of titles) for (const b of booksTitled(t)) {
      db().prepare('DELETE FROM annotations WHERE book_id = ?').run(b.id);
      bookRepository.delete(b.id);
    }
    for (const id of tasks) try { importQueueService.removeTask(id); } catch (_) { /* gone */ }
  }
}

run().then(() => process.exit(0)).catch((err) => { console.error('❌ import_retry_test.js failed:', err); process.exit(1); });
