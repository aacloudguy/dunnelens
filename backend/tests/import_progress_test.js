/**
 * Import progress (UI standard v3 §13, performance pass 2026-11-30):
 * liveness and the estimate from earlier imports on this computer.
 *
 * Fixture imports are written into the test DB and removed again.
 */

'use strict';

const assert = require('assert');
const { getDatabase } = require('../db/database');
const importProgress = require('../services/ingestion/importProgress');
const importQueueRepository = require('../repositories/importQueueRepository');

const db = getDatabase();
const PREFIX = `iptest-${Date.now()}`;
const created = { books: [], tasks: [], hidden: [] };
// Earlier suites leave completed imports in the shared test DB; they would
// change the history this test computes from. Hide them for the test.
const HIDDEN_STATUS = 'hidden_by_import_progress_test';

function iso(msAgo) {
  return new Date(Date.now() - msAgo).toISOString();
}

function addBook(id, words) {
  const now = iso(0);
  db.prepare('INSERT INTO books (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, id, now, now);
  db.prepare(`INSERT INTO chapters (id, book_id, number, title, content, word_count, created_at, updated_at)
              VALUES (?, ?, 1, 'One', 'x', ?, ?, ?)`).run(`${id}-ch1`, id, words, now, now);
  created.books.push(id);
}

function stage(name, status, startedMsAgo, durationSec) {
  const started = startedMsAgo === null ? null : iso(startedMsAgo);
  const completed = status === 'done' ? iso(startedMsAgo - durationSec * 1000) : null;
  return { stage: name, status, started_at: started, completed_at: completed };
}

function addTask(id, { status, bookId, fileBytes, stages }) {
  db.prepare(`INSERT INTO import_queue (id, type, source_title, source_meta, status, book_id, created_at, started_at, completed_at, stages_json)
              VALUES (?, 'file', ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id, id, JSON.stringify({ file_size: fileBytes }), status, bookId, iso(3_600_000), iso(3_600_000),
    status === 'completed' ? iso(1000) : null, JSON.stringify(stages));
  created.tasks.push(id);
}

function cleanup() {
  for (const id of created.hidden) db.prepare("UPDATE import_queue SET status = 'completed' WHERE id = ? AND status = ?").run(id, HIDDEN_STATUS);
  created.hidden = [];
  for (const id of created.tasks) db.prepare('DELETE FROM import_queue WHERE id = ?').run(id);
  for (const id of created.books) {
    db.prepare('DELETE FROM chapters WHERE book_id = ?').run(id);
    db.prepare('DELETE FROM books WHERE id = ?').run(id);
  }
  importProgress.invalidateHistory();
  importProgress.resetActivity();
}

const ALL = ['ingest', 'semantic_index', 'classify', 'outline', 'synopsis', 'synthesis', 'attribution'];

function run() {
  let passed = 0;
  const test = (name, fn) => {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  };
  console.log('Import progress (importProgress)');

  // Start from no completed imports at all.
  created.hidden = db.prepare("SELECT id FROM import_queue WHERE status = 'completed'").all().map((r) => r.id);
  for (const id of created.hidden) db.prepare('UPDATE import_queue SET status = ? WHERE id = ?').run(HIDDEN_STATUS, id);
  const othersCompleted = 0;

  try {
    importProgress.invalidateHistory();
    addBook(`${PREFIX}-run`, 20000);
    addTask(`${PREFIX}-running`, {
      status: 'processing',
      bookId: `${PREFIX}-run`,
      fileBytes: 2 * 1024 * 1024,
      stages: [
        stage('ingest', 'done', 120_000, 10),
        stage('semantic_index', 'running', 30_000, 0),
        ...ALL.slice(2).map((s) => stage(s, 'pending', null, 0)),
      ],
    });

    if (othersCompleted === 0) {
      test('no completed imports: says there is no history instead of guessing', () => {
        const info = importProgress.describe(importQueueRepository.getById(`${PREFIX}-running`));
        assert.strictEqual(info.estimate.remainingSec, null);
        assert.strictEqual(info.estimate.reason, 'no_history');
        assert.strictEqual(info.estimate.basisImports, 0);
      });
    }

    // Two earlier imports of 10,000 words: semantic_index took 60 s and 80 s
    // (6 and 8 s per 1,000 words; median 7), every later stage 10 s each
    // (1 s per 1,000 words).
    for (const [n, indexSec] of [[1, 60], [2, 80]]) {
      const bookId = `${PREFIX}-past${n}`;
      addBook(bookId, 10000);
      addTask(`${PREFIX}-done${n}`, {
        status: 'completed',
        bookId,
        fileBytes: 1024 * 1024,
        stages: [
          stage('ingest', 'done', 900_000, 5),
          stage('semantic_index', 'done', 800_000, indexSec),
          ...ALL.slice(2).map((s, i) => stage(s, 'done', 600_000 - i * 20_000, 10)),
        ],
      });
    }
    importProgress.invalidateHistory();

    test('estimate scales earlier stage times by size (this computer only)', () => {
      const info = importProgress.describe(importQueueRepository.getById(`${PREFIX}-running`));
      const e = info.estimate;
      assert.ok(e.basisImports >= 2, `basis ${e.basisImports}`);
      if (othersCompleted === 0) {
        // 20,000 words: index 7 s/kw x 20 = 140 s, 30 s elapsed -> 110 s;
        // 5 later stages x 1 s/kw x 20 = 100 s. Total 210 s.
        assert.ok(Math.abs(e.remainingSec - 210) <= 3, `remaining ${e.remainingSec}`);
      } else {
        assert.ok(e.remainingSec > 0);
      }
      assert.strictEqual(e.stageOverdue, false);
    });

    test('a stage past its usual time is flagged and not counted again', () => {
      db.prepare('UPDATE import_queue SET stages_json = ? WHERE id = ?').run(JSON.stringify([
        stage('ingest', 'done', 900_000, 10),
        stage('semantic_index', 'running', 600_000, 0), // 600 s > 140 s predicted
        ...ALL.slice(2).map((s) => stage(s, 'pending', null, 0)),
      ]), `${PREFIX}-running`);
      const info = importProgress.describe(importQueueRepository.getById(`${PREFIX}-running`));
      assert.strictEqual(info.estimate.stageOverdue, true);
      if (othersCompleted === 0) assert.ok(Math.abs(info.estimate.remainingSec - 100) <= 3);
    });

    test('words unknown (file not read yet): no estimate, with the reason', () => {
      addTask(`${PREFIX}-fresh`, {
        status: 'processing',
        bookId: null,
        fileBytes: 1024 * 1024,
        stages: [stage('ingest', 'running', 5_000, 0), ...ALL.slice(1).map((s) => stage(s, 'pending', null, 0))],
      });
      const info = importProgress.describe(importQueueRepository.getById(`${PREFIX}-fresh`));
      assert.strictEqual(info.estimate.remainingSec, null);
      assert.strictEqual(info.estimate.reason, 'size_unknown');
    });

    test('activity notes set the detail and the heartbeat', () => {
      importProgress.resetActivity();
      const before = Date.now();
      importProgress.note('Indexing: batch 3 of 5');
      const info = importProgress.describe(importQueueRepository.getById(`${PREFIX}-running`));
      assert.strictEqual(info.activityDetail, 'Indexing: batch 3 of 5');
      assert.ok(Date.parse(info.lastActivityAt) >= before - 5);
      assert.strictEqual(info.quietAfterSec, importProgress._internals.QUIET_AFTER_SEC);
    });

    test('a note gives way to the stage label once a later stage starts', () => {
      importProgress.resetActivity();
      importProgress.note('Indexing: batch 8 of 8');
      const later = new Date(Date.now() + 1000).toISOString();
      const task = importQueueRepository.getById(`${PREFIX}-running`);
      const stages = [
        ...task.stages.filter((s) => s.stage !== 'classify'),
        { stage: 'classify', status: 'running', started_at: later, completed_at: null },
      ];
      const info = importProgress.describe({ ...task, stages });
      assert.strictEqual(info.activityDetail, null, 'stale note must not outlive its stage');
    });

    test('while waiting for the model, silence up to its timeout is expected', () => {
      importProgress.resetActivity();
      importProgress.modelCallStarted(600_000);
      importProgress.modelCallStarted(180_000); // overlapping call
      let info = importProgress.describe(importQueueRepository.getById(`${PREFIX}-running`));
      assert.strictEqual(info.activityDetail, 'Waiting for the language model');
      assert.strictEqual(info.quietAfterSec, 600 + importProgress._internals.LLM_GRACE_SEC);
      importProgress.modelCallFinished();
      info = importProgress.describe(importQueueRepository.getById(`${PREFIX}-running`));
      assert.strictEqual(info.activityDetail, 'Waiting for the language model', 'one call still running');
      importProgress.modelCallFinished();
      info = importProgress.describe(importQueueRepository.getById(`${PREFIX}-running`));
      assert.notStrictEqual(info.activityDetail, 'Waiting for the language model');
      assert.strictEqual(info.quietAfterSec, importProgress._internals.QUIET_AFTER_SEC);
    });

    test('the wait for the model is timed from when the call is sent, not queued', () => {
      importProgress.resetActivity();
      importProgress.modelCallStarted(600_000); // queued behind another request
      const queuedAt = Date.parse(importProgress.describe(importQueueRepository.getById(`${PREFIX}-running`)).waitingForModelSince);
      const realNow = Date.now;
      Date.now = () => realNow() + 60_000; // a minute in the queue
      try {
        importProgress.modelCallSent();
      } finally {
        Date.now = realNow;
      }
      const info = importProgress.describe(importQueueRepository.getById(`${PREFIX}-running`));
      assert.strictEqual(info.activityDetail, 'Waiting for the language model');
      assert.ok(Date.parse(info.waitingForModelSince) >= queuedAt + 59_000, 'restarted when sent');
      importProgress.modelCallFinished(true);
      assert.strictEqual(importProgress.describe(importQueueRepository.getById(`${PREFIX}-running`)).waitingForModelSince, null);
    });

    test('queue rows carry progressInfo only for the running task', () => {
      assert.ok(importQueueRepository.getById(`${PREFIX}-running`).progressInfo);
      assert.strictEqual(importQueueRepository.getById(`${PREFIX}-done1`).progressInfo, null);
    });
  } finally {
    cleanup();
  }

  console.log(`ALL ${passed} IMPORT PROGRESS TESTS PASS`);
  process.exit(0);
}

try {
  run();
} catch (err) {
  console.error('IMPORT PROGRESS TEST FAILED:', err);
  cleanup();
  process.exit(1);
}
