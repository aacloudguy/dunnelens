'use strict';
/**
 * Compress menu time estimates, measured on this computer (services/synthesis/compressionEstimate.js,
 * frontend/src/lib/compressionEstimate.ts).
 *
 * T1 schema v7: compression_batches exists and user_version is at least 7
 * T2 a clean batch records one row, with the provider and model the chapters used
 * T3 no row for a batch with a failure, one that fell back, mixed models or nothing completed
 * T4 medians per group (one chapter, two or more), an empty group borrows the other's figure,
 *    and recording a batch clears the cache
 * T5 /editorial/progress and /compression-runs serve the estimate: 'no_history' for a model
 *    with no timings, figures for the current one, 'no_model' with no language model
 * T6 the menu's words: estimateSeconds/estimateLabel/remainingLabel/estimateBasis
 *
 * The LLM step (_executeSynthesizeChapter) and the active model are stubbed. No sidecar, no network.
 */

const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { getDatabase } = require('../db/database');
const app = require('../server');
const editorialService = require('../services/synthesis/editorialService');
const synthesisService = require('../services/synthesis/synthesisService');
const outlineRepository = require('../repositories/outlineRepository');
const smartChapterRepository = require('../repositories/smartChapterRepository');
const aiService = require('../services/ai/aiService');
const estimate = require('../services/synthesis/compressionEstimate');

const stamp = Date.now();
const PROVIDER = `stubprov-${stamp}`;
const MODEL = `stub-model-${stamp}`;
const books = [];
const lib = pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'src', 'lib', 'compressionEstimate.ts')).href;

function seedBook(label, count) {
  const db = getDatabase();
  const now = new Date().toISOString();
  const bookId = `test-estimate-${label}-${stamp}`;
  books.push(bookId);
  db.prepare(
    `INSERT INTO books (id, title, author, description, cover_path, content_type, status, created_at, updated_at, original_filename)
     VALUES (?, ?, 'A. Writer', '', NULL, 'research', 'active', ?, ?, 'x.md')`,
  ).run(bookId, `Estimate ${label}`, now, now);
  const chapters = [];
  for (let i = 1; i <= count; i++) {
    const id = `${bookId}-ch-${i}`;
    db.prepare(
      `INSERT INTO smart_chapters (id, book_id, sequence, title, status, planned_source_section_ids, content, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', '[]', NULL, ?, ?)`,
    ).run(id, bookId, i, `Part ${i}`, now, now);
    chapters.push({ chapterId: id, title: `Part ${i}` });
  }
  return { bookId, outline: { outlineId: `book-editorial-${bookId}`, bookId, chapters } };
}

function rowsFor(bookId) {
  return getDatabase().prepare('SELECT * FROM compression_batches WHERE book_id = ?').all(bookId);
}

function insert(completed, wallMs, model = MODEL) {
  getDatabase().prepare(`
    INSERT INTO compression_batches (id, book_id, provider, model, requested, completed, concurrency, wall_ms, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 2, ?, ?)
  `).run(`row-${Math.random()}`, `test-estimate-rows-${stamp}`, PROVIDER, model, completed, completed, wallMs, new Date().toISOString());
}

async function run() {
  console.log('=== compression_estimate_test.js ===');

  const outlines = new Map();
  const realGetById = outlineRepository.getById.bind(outlineRepository);
  const realGetByBookId = outlineRepository.getByBookId.bind(outlineRepository);
  outlineRepository.getById = (id) => [...outlines.values()].find((o) => o.outlineId === id) || realGetById(id);
  outlineRepository.getByBookId = (id) => outlines.get(id) || realGetByBookId(id);

  // The LLM step. Per-chapter behaviour by smart id: fail, fall back or use another model.
  const failIds = new Set();
  const fellBackIds = new Set();
  const otherModelIds = new Set();
  const realExecute = synthesisService._executeSynthesizeChapter;
  synthesisService._executeSynthesizeChapter = async (_outline, _chapter, smartId) => {
    await new Promise((r) => setTimeout(r, 20));
    if (failIds.has(smartId)) throw new Error('stub LLM failure');
    const metadata = fellBackIds.has(smartId) ? { fell_back: true } : {};
    const sc = smartChapterRepository.update(smartId, { status: 'generated', content: 'Lens text.', metadata_json: metadata });
    return {
      smartChapter: sc,
      representation: sc,
      provider: PROVIDER,
      model: otherModelIds.has(smartId) ? `${MODEL}-other` : MODEL,
    };
  };

  // The model synthesis would use now.
  const realIsAvailable = aiService.isAvailable;
  const realGetActive = aiService.getActiveProvider;
  let active = { getName: () => PROVIDER, model: MODEL };
  aiService.isAvailable = () => Boolean(active);
  aiService.getActiveProvider = () => active;

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    console.log('T1: schema v7');
    {
      const db = getDatabase();
      assert.ok(db.pragma('user_version', { simple: true }) >= 7);
      const cols = db.prepare('PRAGMA table_info(compression_batches)').all().map((c) => c.name);
      for (const c of ['provider', 'model', 'requested', 'completed', 'concurrency', 'wall_ms']) {
        assert.ok(cols.includes(c), `column ${c}`);
      }
      console.log('  PASS');
    }

    console.log('T2: a clean batch records one row');
    {
      const { bookId, outline } = seedBook('t2', 3);
      outlines.set(bookId, outline);
      const result = await editorialService.synthesizeNextChapters(bookId, 3);
      assert.equal(result.synthesizedCount, 3);
      const rows = rowsFor(bookId);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].provider, PROVIDER);
      assert.equal(rows[0].model, MODEL);
      assert.equal(rows[0].completed, 3);
      assert.equal(rows[0].requested, 3);
      assert.ok(rows[0].wall_ms >= 20, `wall_ms ${rows[0].wall_ms}`);
      console.log(`  PASS (${rows[0].wall_ms} ms)`);
    }

    console.log('T3: unfair batches record nothing');
    {
      const fail = seedBook('t3a', 3);
      outlines.set(fail.bookId, fail.outline);
      failIds.add(`${fail.bookId}-ch-2`);
      await editorialService.synthesizeNextChapters(fail.bookId, 3);
      assert.equal(rowsFor(fail.bookId).length, 0, 'a failure');

      const fell = seedBook('t3b', 3);
      outlines.set(fell.bookId, fell.outline);
      fellBackIds.add(`${fell.bookId}-ch-1`);
      await editorialService.synthesizeNextChapters(fell.bookId, 3);
      assert.equal(rowsFor(fell.bookId).length, 0, 'a fallback');

      const mixed = seedBook('t3c', 3);
      outlines.set(mixed.bookId, mixed.outline);
      otherModelIds.add(`${mixed.bookId}-ch-3`);
      await editorialService.synthesizeNextChapters(mixed.bookId, 3);
      assert.equal(rowsFor(mixed.bookId).length, 0, 'mixed models');

      assert.equal(estimate.recordBatch({ bookId: 'x', requested: 3, concurrency: 2, wallMs: 100, chapters: [] }), false);
      assert.equal(estimate.recordBatch({
        bookId: 'x', requested: 3, concurrency: 2, wallMs: 100,
        chapters: [{ status: 'completed', provider: PROVIDER, model: MODEL }, { status: 'stopped' }],
      }), false, 'a stop');
      console.log('  PASS');
    }

    console.log('T4: medians per group and the cache');
    {
      getDatabase().prepare('DELETE FROM compression_batches WHERE provider = ?').run(PROVIDER);
      estimate.invalidate();
      // Only multi-chapter batches: 3 chapters in 30 s, 60 s, 90 s → 10, 20, 30 s a chapter.
      insert(3, 30_000);
      insert(3, 60_000);
      insert(3, 90_000);
      estimate.invalidate();
      let r = estimate.secondsPerChapter(PROVIDER, MODEL);
      assert.equal(r.perChapterMulti, 20);
      assert.equal(r.perChapterSingle, 20, 'single borrows multi');
      assert.equal(r.basisBatches, 3);

      // A single-chapter batch written straight to the table is not seen until the cache clears...
      insert(1, 45_000);
      r = estimate.secondsPerChapter(PROVIDER, MODEL);
      assert.equal(r.perChapterSingle, 20, 'cached');
      // ...and recording a batch clears it.
      assert.equal(estimate.recordBatch({
        bookId: `test-estimate-rows-${stamp}`, requested: 1, concurrency: 2, wallMs: 55_000,
        chapters: [{ status: 'completed', provider: PROVIDER, model: MODEL }],
      }), true);
      r = estimate.secondsPerChapter(PROVIDER, MODEL);
      assert.equal(r.perChapterSingle, 50, 'median of 45 and 55');
      assert.equal(r.perChapterMulti, 20);
      assert.equal(r.basisBatches, 5);

      assert.equal(estimate.median([]), null);
      assert.equal(estimate.median([3, 1, 2]), 2);
      console.log('  PASS');
    }

    console.log('T5: the routes serve the estimate');
    {
      const { bookId, outline } = seedBook('t5', 2);
      outlines.set(bookId, outline);
      let body = await (await fetch(`${base}/api/books/${bookId}/editorial/progress`)).json();
      assert.equal(body.estimate.provider, PROVIDER);
      assert.equal(body.estimate.model, MODEL);
      assert.equal(body.estimate.perChapterMulti, 20);
      assert.equal(body.estimate.perChapterSingle, 50);
      assert.equal(body.estimate.reason, null);

      const runs = await (await fetch(`${base}/api/books/compression-runs`)).json();
      assert.equal(runs.estimate.perChapterMulti, 20);

      active = { getName: () => PROVIDER, model: `${MODEL}-never-used` };
      body = await (await fetch(`${base}/api/books/${bookId}/editorial/progress`)).json();
      assert.equal(body.estimate.reason, 'no_history');
      assert.equal(body.estimate.perChapterMulti, null);

      active = null;
      body = await (await fetch(`${base}/api/books/${bookId}/editorial/progress`)).json();
      assert.equal(body.estimate.reason, 'no_model');
      active = { getName: () => PROVIDER, model: MODEL };
      console.log('  PASS');
    }

    console.log('T6: the menu words');
    {
      const { estimateSeconds, estimateLabel, remainingLabel, estimateBasis } = await import(lib);
      const est = { provider: 'ollama', model: 'gemma4:12b', perChapterSingle: 50, perChapterMulti: 20, basisBatches: 5, reason: null };
      assert.equal(estimateSeconds(1, est), 50);
      assert.equal(estimateSeconds(3, est), 60);
      assert.equal(estimateSeconds(0, est), null);
      assert.equal(estimateLabel(10, est), 'about 3 min');
      assert.equal(estimateLabel(3, est), 'about 1 min');
      assert.equal(remainingLabel(180, est), 'about 1 h left');
      assert.equal(estimateLabel(3, { ...est, reason: 'no_history', perChapterMulti: null }), null);
      assert.equal(estimateLabel(3, null), null);
      assert.equal(estimateBasis(est), 'Times are measured from the last 5 compressions with gemma4:12b on this computer.');
      assert.equal(estimateBasis({ ...est, basisBatches: 1 }), 'Times are measured from 1 earlier compression with gemma4:12b on this computer.');
      assert.equal(
        estimateBasis({ ...est, reason: 'no_history', basisBatches: 0 }),
        'No time estimate yet: nothing has been compressed with gemma4:12b on this computer.',
      );
      assert.equal(estimateBasis({ ...est, reason: 'no_model', model: null }), 'No time estimate: no language model is set up.');
      console.log('  PASS');
    }
  } finally {
    synthesisService._executeSynthesizeChapter = realExecute;
    outlineRepository.getById = realGetById;
    outlineRepository.getByBookId = realGetByBookId;
    aiService.isAvailable = realIsAvailable;
    aiService.getActiveProvider = realGetActive;
    const db = getDatabase();
    db.prepare('DELETE FROM compression_batches WHERE provider = ?').run(PROVIDER);
    for (const id of books) {
      db.prepare('DELETE FROM smart_chapters WHERE book_id = ?').run(id);
      db.prepare('DELETE FROM books WHERE id = ?').run(id);
    }
    estimate.invalidate();
    await new Promise((r) => server.close(r));
  }
  console.log('compression_estimate_test: all passed');
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
