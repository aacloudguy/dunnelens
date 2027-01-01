'use strict';
/**
 * GET /api/books carries what the Library needs to say where each book stands (page-first
 * redesign, chunk 3): generated_chapter_count, pending_chapter_count (pending + generating),
 * read_chapter_count and last_opened_at (the latest chapter opening).
 *
 * T1 a book with generated, pending, generating and failed chapters, one read; openings stored in
 *    both formats (ISO and SQLite's "YYYY-MM-DD HH:MM:SS") compare as times
 * T2 a book never opened: last_opened_at null, read 0
 * T3 GET /api/books/:id/resume-target orders the same mixed formats as times
 */

const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const { getDatabase } = require('../db/database');
const app = require('../server');

const stamp = Date.now();
const bookIds = [];

function seedBook(label, chapters) {
  const db = getDatabase();
  const now = new Date().toISOString();
  const id = `test-listcounts-${label}-${stamp}`;
  bookIds.push(id);
  db.prepare(
    `INSERT INTO books (id, title, author, description, cover_path, content_type, status, created_at, updated_at, original_filename)
     VALUES (?, ?, 'A. Writer', '', NULL, 'novel', 'active', ?, ?, 'x.md')`,
  ).run(id, `List Counts ${label}`, now, now);
  const insert = db.prepare(
    `INSERT INTO smart_chapters (id, book_id, sequence, title, status, planned_source_section_ids, content, opened_at, read_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, '[]', 'Text.', ?, ?, ?, ?)`,
  );
  chapters.forEach((c, i) => {
    insert.run(`${id}-sc${i + 1}`, id, i + 1, `Chapter ${i + 1}`, c.status, c.opened_at ?? null, c.read_at ?? null, now, now);
  });
  return id;
}

async function run() {
  console.log('=== library_list_counts_test.js ===');
  const db = getDatabase();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const started = seedBook('started', [
      { status: 'generated', opened_at: '2026-11-01T09:00:00.000Z', read_at: '2026-11-01T10:00:00.000Z' },
      { status: 'generated', opened_at: '2026-11-03T09:00:00.000Z' },
      { status: 'generated', opened_at: '2026-11-03 18:30:00' },
      { status: 'pending' },
      { status: 'generating' },
      { status: 'failed' },
    ]);
    const fresh = seedBook('fresh', [{ status: 'generated' }, { status: 'pending' }]);

    const res = await fetch(`${base}/api/books`);
    assert.equal(res.status, 200);
    const { books } = await res.json();
    const byId = new Map(books.map((b) => [b.id, b]));

    console.log('T1: counts and last opening of a book in progress');
    const a = byId.get(started);
    assert.ok(a, 'seeded book is listed');
    assert.equal(a.chapter_count, 6);
    assert.equal(a.generated_chapter_count, 3);
    assert.equal(a.pending_chapter_count, 2, 'pending and generating both count as waiting');
    assert.equal(a.read_chapter_count, 1);
    assert.equal(a.last_opened_at, '2026-11-03T18:30:00Z', 'the two stored formats compare as times');
    console.log('  PASS');

    console.log('T2: a book never opened');
    const b = byId.get(fresh);
    assert.ok(b);
    assert.equal(b.generated_chapter_count, 1);
    assert.equal(b.pending_chapter_count, 1);
    assert.equal(b.read_chapter_count, 0);
    assert.equal(b.last_opened_at, null);
    console.log('  PASS');

    console.log('T3: resume target is the latest touched chapter, whatever its stored format');
    const rt = await (await fetch(`${base}/api/books/${started}/resume-target`)).json();
    assert.equal(rt.smartChapterId, `${started}-sc3`);
    assert.equal(rt.sequence, 3);
    console.log('  PASS');
  } finally {
    for (const id of bookIds) {
      db.prepare('DELETE FROM smart_chapters WHERE book_id = ?').run(id);
      db.prepare('DELETE FROM books WHERE id = ?').run(id);
    }
    await new Promise((r) => server.close(r));
  }
}

run().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
