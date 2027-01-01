'use strict';
/**
 * "All remaining" (Compress menu) runs in the backend until every pending chapter is done.
 *
 * Bug (2026-12-04): a restart mid-chapter left two chapters in 'generating'. Every batch then
 * skipped them, came back short of 10, and the page took that for "nothing left", so
 * "All remaining" stopped after one batch (6-8 chapters of 100+).
 *
 * T1 the boot sweep (releaseStaleClaims) puts 'generating' chapters back to 'pending'
 * T2 a run goes past a chapter claimed elsewhere, an already-failed one and one that fails
 *    during the run, and compresses every other chapter over several batches
 * T3 HTTP: 202 to start; 409 for a second run and for "Compress next N" while it runs;
 *    progress and /compression-runs report it
 * T4 Stop ends the run after the chapters in flight, leaving the rest pending
 * T5 a short book (no outline) gets one when compressed
 * T6 progress: no outline is 200 not_generated, a missing book 404
 *
 * The LLM step (_executeSynthesizeChapter) is stubbed; claiming, failure marking and the
 * batch logic are the real code. No sidecar, no network.
 */

const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const { getDatabase } = require('../db/database');
const app = require('../server');
const editorialService = require('../services/synthesis/editorialService');
const synthesisService = require('../services/synthesis/synthesisService');
const outlineRepository = require('../repositories/outlineRepository');
const smartChapterRepository = require('../repositories/smartChapterRepository');

const stamp = Date.now();
const books = [];

function seedBook(label, count, statusFor = () => 'pending') {
  const db = getDatabase();
  const now = new Date().toISOString();
  const bookId = `test-allrem-${label}-${stamp}`;
  books.push(bookId);
  db.prepare(
    `INSERT INTO books (id, title, author, description, cover_path, content_type, status, created_at, updated_at, original_filename)
     VALUES (?, ?, 'A. Writer', '', NULL, 'research', 'active', ?, ?, 'x.md')`,
  ).run(bookId, `All Remaining ${label}`, now, now);
  const chapters = [];
  for (let i = 1; i <= count; i++) {
    const id = `${bookId}-ch-${i}`;
    db.prepare(
      `INSERT INTO smart_chapters (id, book_id, sequence, title, status, planned_source_section_ids, content, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '[]', NULL, ?, ?)`,
    ).run(id, bookId, i, `Part ${i}`, statusFor(i), now, now);
    chapters.push({ chapterId: id, title: `Part ${i}` });
  }
  return { bookId, outline: { outlineId: `book-editorial-${bookId}`, bookId, chapters } };
}

function statusOf(id) {
  return smartChapterRepository.getById(id).status;
}

async function run() {
  console.log('=== compress_all_remaining_test.js ===');

  // Outlines live only in this test; every other id goes to the real repository.
  const outlines = new Map();
  const realGetById = outlineRepository.getById.bind(outlineRepository);
  const realGetByBookId = outlineRepository.getByBookId.bind(outlineRepository);
  outlineRepository.getById = (id) => [...outlines.values()].find((o) => o.outlineId === id) || realGetById(id);
  outlineRepository.getByBookId = (id) => outlines.get(id) || realGetByBookId(id);

  // The LLM step: a short wait, then the chapter is 'generated'. Chapters in failIds throw.
  const failIds = new Set();
  let delayMs = 5;
  const realExecute = synthesisService._executeSynthesizeChapter;
  synthesisService._executeSynthesizeChapter = async (_outline, _chapter, smartId) => {
    await new Promise((r) => setTimeout(r, delayMs));
    if (failIds.has(smartId)) throw new Error('stub LLM failure');
    smartChapterRepository.update(smartId, { status: 'generated', content: 'Lens text.' });
    return { representation: { id: smartId } };
  };

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });

  try {
    console.log('T1: boot sweep releases stale claims');
    {
      const { bookId } = seedBook('t1', 3, (i) => (i === 2 ? 'generating' : 'pending'));
      const released = smartChapterRepository.releaseStaleClaims();
      assert.ok(released >= 1, `released ${released}`);
      assert.equal(statusOf(`${bookId}-ch-2`), 'pending');
      console.log('  PASS');
    }

    console.log('T2: the run goes past stuck and failing chapters');
    {
      // ch 2 claimed by someone else, ch 3 failed before the run, ch 7 fails during it.
      const { bookId, outline } = seedBook('t2', 25, (i) => (i === 2 ? 'generating' : i === 3 ? 'failed' : 'pending'));
      outlines.set(bookId, outline);
      failIds.add(`${bookId}-ch-7`);
      const started = editorialService.startSynthesizeAll(bookId, { batchSize: 3 });
      assert.equal(started.status, 'running');
      assert.equal(started.target, 23);
      const ended = await editorialService.waitForSynthesisRun(bookId);
      assert.equal(ended.status, 'finished', JSON.stringify(ended));
      assert.equal(ended.done, 22);
      assert.equal(ended.failed, 1);
      for (let i = 1; i <= 25; i++) {
        const want = i === 2 ? 'generating' : i === 3 || i === 7 ? 'failed' : 'generated';
        assert.equal(statusOf(`${bookId}-ch-${i}`), want, `chapter ${i}`);
      }
      console.log(`  PASS (${ended.done} done, ${ended.failed} failed of ${ended.target})`);
    }

    console.log('T3: HTTP start, conflicts, progress, run list');
    {
      const { bookId, outline } = seedBook('t3', 12);
      outlines.set(bookId, outline);
      delayMs = 30;
      const r1 = await post(`/api/books/${bookId}/editorial/synthesize-all`);
      assert.equal(r1.status, 202);
      assert.equal((await r1.json()).run.target, 12);
      const r2 = await post(`/api/books/${bookId}/editorial/synthesize-all`);
      assert.equal(r2.status, 409);
      const r3 = await fetch(`${base}/api/books/${bookId}/editorial/synthesize-next`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count: 3 }),
      });
      assert.equal(r3.status, 409);
      const prog = await (await fetch(`${base}/api/books/${bookId}/editorial/progress`)).json();
      assert.equal(prog.status, 'generating');
      assert.equal(prog.run.status, 'running');
      const list = await (await fetch(`${base}/api/books/compression-runs`)).json();
      const mine = list.runs.find((r) => r.bookId === bookId);
      assert.ok(mine, 'run listed');
      assert.equal(mine.title, 'All Remaining t3');
      const ended = await editorialService.waitForSynthesisRun(bookId);
      assert.equal(ended.status, 'finished');
      assert.equal(ended.done, 12);
      const after = await (await fetch(`${base}/api/books/${bookId}/editorial/progress`)).json();
      assert.equal(after.status, 'complete');
      assert.equal(after.run.done, 12);
      console.log('  PASS');
    }

    console.log('T4: Stop ends the run after the chapters in flight');
    {
      const { bookId, outline } = seedBook('t4', 30);
      outlines.set(bookId, outline);
      delayMs = 40;
      editorialService.startSynthesizeAll(bookId);
      await new Promise((r) => setTimeout(r, 60));
      const stop = await fetch(`${base}/api/books/${bookId}/editorial/synthesize-all`, { method: 'DELETE' });
      assert.equal(stop.status, 200);
      const ended = await editorialService.waitForSynthesisRun(bookId);
      assert.equal(ended.status, 'stopped');
      assert.ok(ended.done > 0 && ended.done < 30, `done ${ended.done}`);
      const statuses = outline.chapters.map((c) => statusOf(c.chapterId));
      assert.equal(statuses.filter((s) => s === 'generating').length, 0, 'nothing left claimed');
      assert.equal(statuses.filter((s) => s === 'pending').length, 30 - ended.done);
      const again = await fetch(`${base}/api/books/${bookId}/editorial/synthesize-all`, { method: 'DELETE' });
      assert.equal(again.status, 404);
      console.log(`  PASS (stopped after ${ended.done})`);
    }

    console.log('T5: a short book (no outline from import) gets one when compressed');
    {
      // Import makes no outline under 2,000 words; Compress used to answer 404 "No outline".
      const made = [];
      const realGenerate = editorialService.generateSingleBookOutline;
      try {
        const next = seedBook('t5next', 1);
        const all = seedBook('t5all', 2);
        const pendingFor = new Map([[next.bookId, next.outline], [all.bookId, all.outline]]);
        editorialService.generateSingleBookOutline = async (bookId, options) => {
          made.push({ bookId, fast: options && options.fast });
          await new Promise((r) => setTimeout(r, 20));
          outlines.set(bookId, pendingFor.get(bookId));
          return pendingFor.get(bookId);
        };
        delayMs = 5;
        // Two clicks at once share one outline.
        const [a, b] = await Promise.all([
          fetch(`${base}/api/books/${next.bookId}/editorial/synthesize-next`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ count: 1 }),
          }),
          editorialService.ensureSingleBookOutline(next.bookId),
        ]);
        assert.equal(a.status, 200, await a.clone().text());
        assert.equal(b.outlineId, next.outline.outlineId);
        assert.equal(statusOf(next.outline.chapters[0].chapterId), 'generated');
        const r = await post(`/api/books/${all.bookId}/editorial/synthesize-all`);
        assert.equal(r.status, 202);
        const ended = await editorialService.waitForSynthesisRun(all.bookId);
        assert.equal(ended.done, 2);
        assert.deepEqual(made, [{ bookId: next.bookId, fast: true }, { bookId: all.bookId, fast: true }]);
        const missing = await post('/api/books/no-such-book/editorial/synthesize-all');
        assert.equal(missing.status, 404);
      } finally {
        editorialService.generateSingleBookOutline = realGenerate;
      }
      console.log('  PASS');
    }

    console.log('T6: progress for a book with no outline is 200 not_generated; a missing book is 404');
    {
      // The Book page asks on every visit; a short book used to log a console 404 "No outline".
      const { bookId } = seedBook('t6', 0);
      const res = await fetch(`${base}/api/books/${bookId}/editorial/progress`);
      assert.equal(res.status, 200, await res.clone().text());
      const body = await res.json();
      assert.equal(body.status, 'not_generated');
      assert.equal(body.total, 0);
      assert.equal(body.remaining, 0);
      assert.equal(body.batch, null);
      const missing = await fetch(`${base}/api/books/no-such-book/editorial/progress`);
      assert.equal(missing.status, 404);
      console.log('  PASS');
    }
  } finally {
    synthesisService._executeSynthesizeChapter = realExecute;
    outlineRepository.getById = realGetById;
    outlineRepository.getByBookId = realGetByBookId;
    const db = getDatabase();
    for (const id of books) {
      db.prepare('DELETE FROM smart_chapters WHERE book_id = ?').run(id);
      db.prepare('DELETE FROM books WHERE id = ?').run(id);
    }
    await new Promise((r) => server.close(r));
  }
  console.log('compress_all_remaining_test: all passed');
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
