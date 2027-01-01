/**
 * backend/tests/f_source_check_route_test.js
 *
 * Source-check coverage and the route that runs the check again (2026-11-28: every
 * PROVENANCE_VERIFY job of an import failed while the sidecar was starved, and the book still
 * looked fully sourced).
 *
 * T1: GET /api/books/:id reports source_check { chapters, verified, running } from
 *     smart_chapters, paragraph_attributions and processing_jobs
 * T2: POST /api/books/:id/provenance/verify answers 202 and starts an unforced check
 *     (forced checks delete existing rows first; a failing sidecar would wipe good links)
 * T3: a second POST while the check runs answers 409 and starts nothing
 * T4: an unknown book answers 404; a book with no generated chapters answers 409
 */

'use strict';

const assert = require('assert');
const http = require('http');
const { getDatabase } = require('../db/database');
const provenanceResolver = require('../services/semantic/provenanceResolver');
const app = require('../server');

async function runTests() {
  console.log('================================================================');
  console.log('RUNNING SOURCE CHECK ROUTE TESTS');
  console.log('================================================================\n');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const db = getDatabase();
  const run = `srcchk-${Date.now()}`;
  const bookId = `book-${run}`;
  const emptyBookId = `book-${run}-empty`;
  const now = new Date().toISOString();
  const origTrigger = provenanceResolver.triggerVerificationForBook;
  let passed = 0;

  const post = (path) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });

  try {
    const insertBook = db.prepare(`
      INSERT INTO books (id, title, author, description, content_type, status, created_at, updated_at)
      VALUES (?, ?, 'Tester', 'Source check test', 'novel', 'ready', ?, ?)`);
    insertBook.run(bookId, 'Source Check Book', now, now);
    insertBook.run(emptyBookId, 'Source Check Empty Book', now, now);

    const insertChapter = db.prepare(`
      INSERT INTO smart_chapters (id, book_id, sequence, title, status, content, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'Derived text.', ?, ?)`);
    insertChapter.run(`sc-${run}-1`, bookId, 1, 'One', 'generated', now, now);
    insertChapter.run(`sc-${run}-2`, bookId, 2, 'Two', 'generated', now, now);
    insertChapter.run(`sc-${run}-3`, bookId, 3, 'Three', 'generated', now, now);
    insertChapter.run(`sc-${run}-4`, bookId, 4, 'Four', 'pending', now, now);

    const insertAttr = db.prepare(`
      INSERT INTO paragraph_attributions (
        id, smart_chapter_id, paragraph_index, segments_json, source_chunk_ids,
        weights_json, method, confidence, grounded, verified_at
      ) VALUES (?, ?, ?, '[]', '[]', '{}', 'c_primary', 'high', 1, ?)`);
    insertAttr.run(`pa-${run}-1a`, `sc-${run}-1`, 0, now);
    insertAttr.run(`pa-${run}-1b`, `sc-${run}-1`, 1, now);

    // T1
    {
      const res = await fetch(`${base}/api/books/${bookId}`);
      assert.strictEqual(res.status, 200);
      const { book } = await res.json();
      assert.deepStrictEqual(book.source_check, { chapters: 3, verified: 1, running: false, retries_at_start: true });
      console.log('  ✓ T1 source_check counts generated chapters, verified chapters and running jobs');
      passed++;
    }

    // T2
    const calls = [];
    provenanceResolver.triggerVerificationForBook = (id, options) => {
      calls.push({ id, options });
      // Like the real method, the job row exists as soon as the call starts.
      db.prepare(`INSERT INTO processing_jobs (id, book_id, type, status, progress, started_at)
                  VALUES (?, ?, 'PROVENANCE_VERIFY', 'PROCESSING', 0, ?)`).run(`job-${run}`, id, now);
      return new Promise(() => {});
    };
    {
      const res = await post(`/api/books/${bookId}/provenance/verify`);
      assert.strictEqual(res.status, 202);
      const body = await res.json();
      assert.strictEqual(body.accepted, true);
      assert.strictEqual(body.source_check.running, true);
      assert.deepStrictEqual(calls, [{ id: bookId, options: undefined }], 'never forced: a forced check deletes good rows first');
      const { book } = await (await fetch(`${base}/api/books/${bookId}`)).json();
      assert.strictEqual(book.source_check.running, true);
      console.log('  ✓ T2 POST verify answers 202 and starts an unforced check');
      passed++;
    }

    // T3
    {
      const res = await post(`/api/books/${bookId}/provenance/verify`);
      assert.strictEqual(res.status, 409);
      assert.strictEqual(calls.length, 1, 'no second check while one runs');
      console.log('  ✓ T3 a second POST while running answers 409');
      passed++;
    }

    // T4
    {
      const missing = await post(`/api/books/book-${run}-missing/provenance/verify`);
      assert.strictEqual(missing.status, 404);
      const empty = await post(`/api/books/${emptyBookId}/provenance/verify`);
      assert.strictEqual(empty.status, 409);
      assert.strictEqual(calls.length, 1);
      console.log('  ✓ T4 unknown book 404; no compressed chapters 409');
      passed++;
    }
  } finally {
    provenanceResolver.triggerVerificationForBook = origTrigger;
    db.prepare('DELETE FROM processing_jobs WHERE book_id IN (?, ?)').run(bookId, emptyBookId);
    db.prepare('DELETE FROM paragraph_attributions WHERE smart_chapter_id LIKE ?').run(`sc-${run}-%`);
    db.prepare('DELETE FROM smart_chapters WHERE book_id IN (?, ?)').run(bookId, emptyBookId);
    db.prepare('DELETE FROM books WHERE id IN (?, ?)').run(bookId, emptyBookId);
    await new Promise((resolve) => server.close(resolve));
  }

  console.log(`\n${passed}/4 passed`);
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Source check route test failed:', err);
    process.exit(1);
  });
