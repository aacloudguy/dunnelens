'use strict';
/**
 * A source check that failed is tried again by itself (12 GB card, 2026-12-10: the sidecar stalled for
 * ten minutes during an import, and a chapter ended without source links although the import
 * said "completed").
 *
 * T1 a chapter that cannot be checked does not stop the chapters after it; the pass then rejects
 *    with SOURCE_CHECK_INCOMPLETE and the job is marked failed
 * T2 a check that was already running and fails is noticed, and the chapter is checked again
 * T3 busy, then free: waits for the models and completes
 * T4 a sidecar that stays busy ends the pass within the shared wait budget
 * T5 a sidecar that is not running is not waited for
 * T6 a cancel ends the wait
 * T7 chapters that already have links are left alone
 * T8 the chapter is rewritten during its check: the old text's links are not saved, the new
 *    text is checked; links saved meanwhile (an edit) are kept
 * T9 the background queue (chapters compressed from the book page) retries too, and a forced
 *    retry keeps the links of a newer text
 * T10 models not installed: no retry
 * T11 catch-up at the next start: picks books with unchecked chapters, skips edited chapters,
 *     archived books, and books that failed three times (stopped passes do not count)
 * T12 catch-up gives way to an import and carries on afterwards; does nothing without models
 * T12b a source check queued after writing counts as busy, so the catch-up does not repeat it
 * T12c a retry after the language-model part failed does not embed the chapter again
 * T13 a finished import reports its coverage live, only when its source check failed
 *
 * Fake embeddings and a fake sidecar: no models, no network beyond 127.0.0.1.
 */

const path = require('node:path');
const http = require('node:http');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const { getDatabase } = require('../db/database');
const embeddingService = require('../services/semantic/embeddingService');
const attributionRepository = require('../repositories/attributionRepository');
const smartChapterRepository = require('../repositories/smartChapterRepository');
const semanticChunkRepository = require('../repositories/semanticChunkRepository');
const jobRepository = require('../repositories/jobRepository');
const catchUp = require('../services/semantic/sourceCheckCatchUp');
const resolver = require('../services/semantic/provenanceResolver');

const db = getDatabase();
const run = `scretry-${Date.now()}`;
const now = new Date().toISOString();
const books = [];
const DIM = embeddingService.getDimension();
const vector = () => Array.from({ length: DIM }, (_, i) => (i === 0 ? 1 : 0));
const coded = (code, message = code) => Object.assign(new Error(message), { code });

let failWhen = () => null; // text -> Error | null
let embedCalls = [];
const orig = { embedText: embeddingService.embedText, embedTexts: embeddingService.embedTexts, url: process.env.PYTHON_SIDECAR_URL, config: { ...(resolver.retryConfig || {}) } };
embeddingService.embedText = async (text) => {
  embedCalls.push(text);
  await new Promise((r) => setTimeout(r, 2));
  const err = await failWhen(text);
  if (err) throw err;
  return vector();
};
embeddingService.embedTexts = async (texts) => Promise.all(texts.map((t) => embeddingService.embedText(t)));

function makeBook(n) {
  const bookId = `book-${run}-${books.length}`;
  books.push(bookId);
  db.prepare(`INSERT INTO books (id, title, author, description, content_type, status, created_at, updated_at)
    VALUES (?, 'Retry', 'Tester', '', 'novel', 'ready', ?, ?)`).run(bookId, now, now);
  // One source chunk, already embedded, so each paragraph costs exactly one embed call.
  semanticChunkRepository.insertBatch([{
    id: `chunk-${bookId}`, book_id: bookId, text_content: 'The source.', embedding_json: JSON.stringify(vector()),
  }]);
  const ids = [];
  for (let i = 1; i <= n; i++) {
    const id = `sc-${bookId}-${i}`;
    db.prepare(`INSERT INTO smart_chapters (id, book_id, sequence, title, status, content, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'generated', ?, ?, ?)`).run(id, bookId, i, `Ch ${i}`, `Text of chapter ${i}.`, now, now);
    ids.push(id);
  }
  return { bookId, ids };
}
const rows = (id) => attributionRepository.getBySmartChapterId(id);
const saveRow = (id, method) => attributionRepository.createBatch([{
  id: `attr-${id}-0`, smart_chapter_id: id, paragraph_index: 0, segments: [], source_chunk_ids: [],
  weights: {}, method, confidence: 'high', grounded: true,
}]);
const lastJob = (bookId) => jobRepository.getByBookId(bookId).find((j) => j.id.startsWith('job-verify-book-'));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('T1 one failing chapter does not stop the others', async () => {
  const { bookId, ids } = makeBook(3);
  failWhen = (t) => (t.includes('chapter 2') ? coded('EMBED_PROCESSING_FAILED', 'broken') : null);
  await assert.rejects(resolver.triggerVerificationForBook(bookId), (err) => {
    assert.equal(err.code, 'SOURCE_CHECK_INCOMPLETE');
    assert.deepEqual(err.missing, [ids[1]]);
    assert.match(err.message, /1 of 3 chapters/);
    return true;
  });
  assert.deepEqual(ids.map((id) => rows(id).length), [1, 0, 1]);
  assert.equal(embedCalls.filter((t) => t.includes('chapter 2')).length, 3, 'tried three times');
  assert.equal(lastJob(bookId).status, 'FAILED');
});

test('T2 a failing check already in flight is noticed', async () => {
  const { bookId, ids } = makeBook(1);
  let first = true;
  failWhen = () => {
    const err = first ? coded('EMBED_PROCESSING_FAILED') : null;
    first = false;
    return err;
  };
  const other = resolver.verifyRepresentation(ids[0]).catch(() => 'failed');
  const result = await resolver.triggerVerificationForBook(bookId);
  assert.equal(await other, 'failed');
  assert.equal(result.verifiedCount, 1);
  assert.equal(rows(ids[0]).length, 1);
});

test('T3 busy, then free', async () => {
  const { bookId, ids } = makeBook(2);
  let left = 4;
  failWhen = () => (left-- > 0 ? coded('EMBED_SIDECAR_BUSY') : null);
  await resolver.triggerVerificationForBook(bookId);
  assert.deepEqual(ids.map((id) => rows(id).length), [1, 1]);
  assert.equal(lastJob(bookId).status, 'COMPLETED');
});

test('T4 stays busy: the wait is shared and bounded', async () => {
  const { bookId } = makeBook(4);
  failWhen = () => coded('EMBED_SIDECAR_BUSY');
  const startedAt = Date.now();
  await assert.rejects(resolver.triggerVerificationForBook(bookId), { code: 'SOURCE_CHECK_INCOMPLETE' });
  const ms = Date.now() - startedAt;
  assert.ok(ms >= 250 && ms < 900, `one 300 ms budget for all four chapters, took ${ms} ms`);
});

test('T5 sidecar not running: not waited for', async () => {
  const { bookId } = makeBook(5);
  process.env.PYTHON_SIDECAR_URL = 'http://127.0.0.1:1';
  resolver.retryConfig.waitBudgetMs = 60000;
  failWhen = () => coded('EMBED_MODEL_UNAVAILABLE');
  const startedAt = Date.now();
  await assert.rejects(resolver.triggerVerificationForBook(bookId), { code: 'SOURCE_CHECK_INCOMPLETE' });
  assert.ok(Date.now() - startedAt < 3000);
  assert.equal(embedCalls.length, 1, 'the other chapters do not repeat the long start-up wait');
});

test('T6 a cancel ends the wait', async () => {
  const { bookId } = makeBook(2);
  resolver.retryConfig.waitBudgetMs = 60000;
  failWhen = () => coded('EMBED_SIDECAR_BUSY');
  let stop = false;
  setTimeout(() => { stop = true; }, 80);
  const startedAt = Date.now();
  await assert.rejects(resolver.triggerVerificationForBook(bookId, { shouldStop: () => stop }), { code: 'SOURCE_CHECK_STOPPED' });
  assert.ok(Date.now() - startedAt < 2000);
});

test('T7 chapters with links are left alone', async () => {
  const { bookId, ids } = makeBook(2);
  saveRow(ids[0], 'kept');
  await resolver.triggerVerificationForBook(bookId);
  assert.equal(rows(ids[0])[0].method, 'kept');
  assert.ok(!embedCalls.some((t) => t.includes('chapter 1')));
  assert.equal(rows(ids[1]).length, 1);
});

test('T8 a chapter changed during its check', async () => {
  const { bookId, ids } = makeBook(2);
  failWhen = (t) => {
    if (t === 'Text of chapter 1.') smartChapterRepository.update(ids[0], { content: 'New one.\n\nNew two.' });
    if (t === 'Text of chapter 2.') {
      smartChapterRepository.update(ids[1], { content: 'Edited by the reader.' });
      saveRow(ids[1], 'edit');
    }
    return null;
  };
  await resolver.triggerVerificationForBook(bookId);
  assert.equal(rows(ids[0]).length, 2, 'links of the new text');
  assert.deepEqual(rows(ids[1]).map((r) => r.method), ['edit']);
});

test('T9 the background queue retries; a forced retry keeps newer links', async () => {
  const { ids } = makeBook(2);
  let left = 2;
  failWhen = () => (left-- > 0 ? coded('EMBED_SIDECAR_BUSY') : null);
  assert.ok(await resolver.queueVerification(ids[0]));
  assert.equal(rows(ids[0]).length, 1);

  // A check of the old text is running, so the queued check is forced. It fails once; before
  // the second try the reader edits the chapter.
  let checks = 0;
  failWhen = (t) => {
    if (!t.startsWith('Text of chapter 2')) return null;
    checks += 1;
    if (checks !== 2) return null;
    smartChapterRepository.update(ids[1], { content: 'Edited by the reader.' });
    attributionRepository.deleteBySmartChapterId(ids[1]);
    saveRow(ids[1], 'edit');
    return coded('EMBED_PROCESSING_FAILED');
  };
  const earlier = resolver.verifyRepresentation(ids[1]);
  const queued = resolver.queueVerification(ids[1]);
  await Promise.all([earlier, queued]);
  assert.equal(checks, 2);
  assert.deepEqual(rows(ids[1]).map((r) => r.method), ['edit']);
});

test('T10 models not installed: no retry', async () => {
  const { bookId } = makeBook(1);
  failWhen = () => Object.assign(coded('EMBED_PROCESSING_FAILED'), { sidecarCode: 'MODELS_NOT_INSTALLED' });
  await assert.rejects(resolver.triggerVerificationForBook(bookId), { code: 'SOURCE_CHECK_INCOMPLETE' });
  assert.equal(embedCalls.length, 1);
});

test('T11 catch-up: which books and chapters', async () => {
  const plain = makeBook(2);
  const edited = makeBook(1);
  const archived = makeBook(1);
  const complete = makeBook(1);
  const hopeless = makeBook(1);
  saveRow(plain.ids[0], 'kept');
  saveRow(complete.ids[0], 'kept');
  smartChapterRepository.update(edited.ids[0], {
    metadata_json: { canonicalBlocks: [{ id: 'x', type: 'paragraph', text: 'Mine.', origin: 'yours' }] },
  });
  db.prepare(`INSERT INTO book_lifecycle (id, book_id, lifecycle_state, created_at, updated_at)
    VALUES (?, ?, 'archived', ?, ?)`).run(`lc-${archived.bookId}`, archived.bookId, now, now);
  const addJob = (i, status, error) => db.prepare(`
    INSERT INTO processing_jobs (id, book_id, type, status, error, started_at) VALUES (?, ?, 'PROVENANCE_VERIFY', ?, ?, ?)
  `).run(`job-verify-book-${hopeless.bookId}-${i}`, hopeless.bookId, status, error, new Date(Date.now() + i * 1000).toISOString());
  addJob(1, 'FAILED', 'x');
  addJob(2, 'FAILED', 'x');
  addJob(3, 'FAILED', 'The source check was stopped.');

  const mine = () => catchUp.booksToCheck().filter((id) => [plain, edited, archived, complete, hopeless].some((b) => b.bookId === id)).sort();
  assert.deepEqual(catchUp.uncheckedChapters(plain.bookId), [plain.ids[1]]);
  assert.deepEqual(mine(), [plain.bookId, hopeless.bookId].sort(), 'two failures and a stop: tried again');
  addJob(4, 'FAILED', 'x');
  assert.deepEqual(mine(), [plain.bookId], 'three failures: given up');
  addJob(5, 'COMPLETED', null);
  assert.deepEqual(mine(), [plain.bookId, hopeless.bookId].sort(), 'a complete pass starts the count again');
});

test('T12b catch-up counts queued source checks as busy', async () => {
  const { ids } = makeBook(1);
  assert.equal(resolver.hasBackgroundWork(), false);
  const queued = resolver.queueVerification(ids[0]);
  assert.equal(resolver.hasBackgroundWork(), true);
  assert.equal(catchUp.appIsBusy(), true, 'the catch-up waits for the queued check');
  await queued;
  await resolver.whenBackgroundIdle();
  assert.equal(resolver.hasBackgroundWork(), false);
});

test('T12b2 the catch-up gives way while read aloud is in use', () => {
  const voiceUse = require('../services/ai/voiceUse');
  assert.equal(catchUp.appIsBusy(), false);
  voiceUse.noteVoiceUse();
  assert.equal(catchUp.appIsBusy(), true, 'someone is listening');
  voiceUse.noteVoiceUse(Date.now() - voiceUse.QUIET_MS);
  assert.equal(catchUp.appIsBusy(), false, 'they stopped a while ago');
});

test('T12c a retry after the language-model part failed reuses the embeddings', async () => {
  const arbiter = require('../services/semantic/attributionArbiter');
  const { bookId, ids } = makeBook(1);
  const original = arbiter.resolveParagraphAttribution;
  let calls = 0;
  arbiter.resolveParagraphAttribution = async (...args) => {
    calls += 1;
    if (calls === 1) throw new Error('model gone');
    return original.apply(arbiter, args);
  };
  try {
    assert.ok(await resolver.queueVerification(ids[0]));
  } finally {
    arbiter.resolveParagraphAttribution = original;
  }
  assert.equal(calls, 2, 'tried again');
  assert.equal(embedCalls.filter((t) => t.includes('chapter 1')).length, 1, 'embedded once');
  assert.equal(rows(ids[0]).length, 1);
  const jobs = jobRepository.getByBookId(bookId).filter((j) => j.id.startsWith('job-provenance-'));
  assert.deepEqual(jobs.map((j) => j.status).sort(), ['COMPLETED', 'FAILED'], 'the retry has a job of its own');
});

test('T12 catch-up gives way to an import', async () => {
  const { bookId, ids } = makeBook(3);
  const readyCalls = [];
  const none = await catchUp.runCatchUp({ books: [bookId], isBusy: () => false, ready: async () => { readyCalls.push(1); return false; } });
  assert.deepEqual(none, { checked: [], failed: [] });
  assert.equal(readyCalls.length, 1);
  assert.equal(embedCalls.length, 0);

  let busy = false;
  failWhen = (text) => {
    if (text === 'Text of chapter 1.' && rows(ids[0]).length === 0 && !busy) {
      busy = true;
      setTimeout(() => {
        assert.equal(rows(ids[1]).length, 0, 'nothing is checked while the import runs');
        busy = false;
      }, 150);
    }
    return null;
  };
  // Only this book: earlier tests and suites left others unchecked.
  const result = await catchUp.runCatchUp({ books: [bookId], isBusy: () => busy, ready: async () => true, pollMs: 10 });
  assert.deepEqual(result.checked, [bookId]);
  assert.deepEqual(ids.map((id) => rows(id).length), [1, 1, 1]);
  assert.equal(catchUp.failedPasses(bookId), 0);
});

test('T13 a finished import reports its coverage', async () => {
  const importQueueRepository = require('../repositories/importQueueRepository');
  const { bookId, ids } = makeBook(2);
  saveRow(ids[0], 'kept');
  const format = (status, stage) => importQueueRepository._formatRow({
    id: 'q', status, book_id: bookId, stages_json: JSON.stringify([{ stage: 'attribution', status: stage }]),
  }).sourceCheck;
  assert.deepEqual(format('completed', 'failed'), { chapters: 2, verified: 1, running: false });
  assert.equal(format('completed', 'done'), null);
  saveRow(ids[1], 'later');
  assert.equal(format('completed', 'failed').verified, 2);
});

(async () => {
  const sidecar = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ status: 'ok' }));
  });
  await new Promise((r) => sidecar.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${sidecar.address().port}`;
  let failed = 0;
  for (const { name, fn } of tests) {
    process.env.PYTHON_SIDECAR_URL = url;
    if (resolver.retryConfig) Object.assign(resolver.retryConfig, { waitBudgetMs: 300, probeTimeoutMs: 100, pauseMs: 20 });
    failWhen = () => null;
    embedCalls = [];
    try {
      await fn();
      console.log(`  ok  ${name}`);
    } catch (err) {
      failed++;
      console.error(`  FAIL ${name}\n${err.stack}`);
    }
    await resolver.whenBackgroundIdle();
  }
  Object.assign(embeddingService, { embedText: orig.embedText, embedTexts: orig.embedTexts });
  if (resolver.retryConfig) Object.assign(resolver.retryConfig, orig.config);
  for (const id of books) {
    db.prepare('DELETE FROM book_lifecycle WHERE book_id = ?').run(id);
    db.prepare('DELETE FROM processing_jobs WHERE book_id = ?').run(id);
    db.prepare('DELETE FROM paragraph_attributions WHERE smart_chapter_id LIKE ?').run(`sc-${id}-%`);
    db.prepare('DELETE FROM smart_chapters WHERE book_id = ?').run(id);
    db.prepare('DELETE FROM semantic_chunks WHERE book_id = ?').run(id);
    db.prepare('DELETE FROM books WHERE id = ?').run(id);
  }
  sidecar.close();
  if (failed) {
    console.error(`${failed} of ${tests.length} failed`);
    process.exit(1);
  }
  console.log(`source_check_retry_test: all ${tests.length} passed`);
  process.exit(0);
})();
