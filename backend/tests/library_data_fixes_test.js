'use strict';
/**
 * Library and queue data (review session 44, chunk 4).
 *
 * T1 Clear finished keeps the staged upload of a failed or interrupted import, so Retry works;
 *    it still deletes the staged files of the tasks it removes
 * T2 deleting a book deletes its editorial outlines
 * T3 the reading snapshot picks the chapter touched last when opened_at/read_at mix the two
 *    stored date formats (ISO "…T…Z" and "YYYY-MM-DD HH:MM:SS")
 * T4 deleting a book that does not exist answers 404 and leaves no lifecycle row behind
 * T5 a delete that fails part-way changes nothing (operations run in one transaction)
 * T6 the seed-book self-heal does not rewrite an ordinary title on every start
 */

const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { getDatabase } = require('../db/database');
const app = require('../server');
const bookService = require('../services/bookService');
const bookRepository = require('../repositories/bookRepository');
const bookLifecycleRepository = require('../repositories/bookLifecycleRepository');
const bookLifecycleService = require('../services/lifecycle/bookLifecycleService');
const importQueueRepository = require('../repositories/importQueueRepository');

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-libdata-'));

function addSmartChapter(db, bookId, seq, { openedAt = null, readAt = null } = {}) {
  const id = `sc-${bookId}-${seq}`;
  db.prepare(`INSERT INTO smart_chapters (id, book_id, sequence, title, status, content, opened_at, read_at, created_at, updated_at)
              VALUES (?, ?, ?, ?, 'generated', 'Text.', ?, ?, datetime('now'), datetime('now'))`)
    .run(id, bookId, seq, `Chapter ${seq}`, openedAt, readAt);
  return id;
}

(async () => {
  const db = getDatabase();
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const made = [];
  let failed = 0;
  const test = async (name, fn) => {
    try { await fn(); console.log(`  ✓ ${name}`); } catch (err) { failed++; console.error(`  ✗ ${name}\n    ${err.stack}`); }
  };

  console.log('=== LIBRARY DATA FIXES ===');

  await test('T1 Clear finished keeps what Retry needs', () => {
    const staged = (name) => { const p = path.join(tmp, name); fs.writeFileSync(p, 'x'); return p; };
    const failedPath = staged('failed.txt');
    const interruptedPath = staged('interrupted.txt');
    const donePath = staged('done.txt');
    const mk = (status, p) => importQueueRepository.create({
      id: `t-${status}-${stamp}`, type: 'file', source_title: status, status, source_meta: { stagingPath: p },
    });
    mk('failed', failedPath);
    mk('interrupted', interruptedPath);
    mk('completed', donePath);
    importQueueRepository.clearCompleted();
    assert.ok(fs.existsSync(failedPath), 'failed task keeps its staged file');
    assert.ok(fs.existsSync(interruptedPath), 'interrupted task keeps its staged file');
    assert.ok(importQueueRepository.getById(`t-failed-${stamp}`), 'failed task still listed');
    assert.equal(fs.existsSync(donePath), false, 'a removed task loses its staged file');
    assert.equal(importQueueRepository.getById(`t-completed-${stamp}`), null);
    for (const s of ['failed', 'interrupted']) db.prepare('DELETE FROM import_queue WHERE id = ?').run(`t-${s}-${stamp}`);
  });

  await test('T2 deleting a book deletes its outlines', () => {
    const book = bookRepository.create({ title: `Outlines ${stamp}`, author: 'A. Writer', content_type: 'novel' });
    db.prepare(`INSERT INTO editorial_outlines (outlineId, collectionId, title, chapters, createdAt)
                VALUES (?, ?, 'Plan', '[]', datetime('now'))`).run(`ol-${stamp}`, book.id);
    bookRepository.delete(book.id);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM editorial_outlines WHERE collectionId = ?').get(book.id).n, 0);
  });

  await test('T3 the snapshot compares dates, not strings', () => {
    const book = bookRepository.create({ title: `Dates ${stamp}`, author: 'A. Writer', content_type: 'novel' });
    made.push(book.id);
    db.prepare('DELETE FROM book_lifecycle WHERE book_id = ?').run(book.id);
    // Chapter 1 was opened an hour AFTER chapter 2, but its date format sorts lower as a string.
    addSmartChapter(db, book.id, 1, { openedAt: '2026-12-08 10:00:00' });
    addSmartChapter(db, book.id, 2, { openedAt: '2026-12-08T09:00:00.000Z' });
    const lc = bookLifecycleService.ensureLifecycle(book.id);
    assert.equal(lc.last_read_sequence, 1);
  });

  await test('T4 deleting a missing book is a 404 with no ghost row', async () => {
    const id = `no-such-book-${stamp}`;
    const res = await fetch(`${base}/api/books/${id}`, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation: 'B' }),
    });
    assert.equal(res.status, 404);
    assert.equal(bookLifecycleRepository.getByBookId(id), null);
  });

  await test('T5 a failed delete changes nothing', () => {
    const book = bookRepository.create({ title: `Atomic ${stamp}`, author: 'A. Writer', content_type: 'novel' });
    made.push(book.id);
    addSmartChapter(db, book.id, 1);
    db.prepare(`INSERT INTO chapters (id, book_id, number, title, content, created_at, updated_at)
                VALUES (?, ?, 1, 'One', 'Source text.', datetime('now'), datetime('now'))`).run(`ch-${stamp}`, book.id);
    bookLifecycleService.ensureLifecycle(book.id);
    const real = bookLifecycleRepository.markArchived;
    bookLifecycleRepository.markArchived = () => { throw new Error('disk full'); };
    try {
      assert.throws(() => bookService.deleteBook(book.id, 'B'), /disk full/);
    } finally {
      bookLifecycleRepository.markArchived = real;
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM smart_chapters WHERE book_id = ?').get(book.id).n, 1, 'Lens chapters kept');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chapters WHERE book_id = ?').get(book.id).n, 1, 'source kept');
  });

  await test('T6 the seed self-heal leaves ordinary titles alone', () => {
    const file = path.join(tmp, 'seed.db');
    const open = () => require('node:child_process').execFileSync(process.execPath,
      ['-e', "require('./backend/db/database').getDatabase()"],
      { cwd: path.join(__dirname, '..', '..'), env: { ...process.env, DB_PATH: file }, stdio: 'ignore' });
    open();
    let d = new Database(file);
    d.prepare(`INSERT INTO books (id, title, author, content_type, created_at, updated_at)
               VALUES ('seed-1', 'The Curious World Of Cats', 'Someone Else', 'novel', '2001-01-01', '2001-01-01')`).run();
    d.close();
    open();
    d = new Database(file, { readonly: true });
    const row = d.prepare("SELECT title, updated_at FROM books WHERE id = 'seed-1'").get();
    d.close();
    assert.equal(row.title, 'The Curious World Of Cats', 'a title with no _ or - is not replaced');
    assert.equal(row.updated_at, '2001-01-01', 'and the book is not touched');
  });

  for (const id of made) { try { bookRepository.delete(id); } catch (_) {} db.prepare('DELETE FROM book_lifecycle WHERE book_id = ?').run(id); }
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  if (failed) { console.error(`\n${failed} test(s) failed`); process.exit(1); }
  console.log('\nAll library data fix tests passed.');
  process.exit(0);
})();
