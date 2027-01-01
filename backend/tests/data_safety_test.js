'use strict';
/**
 * Data safety (session 45, review chunk 2).
 *
 * T1 deleting from the Library after the Research copy is gone archives the book: it is
 *    listed under Deleted books and no longer blocks its own re-import
 * T2 schema v8 repairs a book already left in neither list
 * T2b schema v9 names a poem without a title (a "Chapter N" of verse, no heading) by its first line
 * T3 the model folder cannot be moved while a model download runs
 * T4 no download starts while a move holds downloads; a move that does not start
 *    (here: no shell) releases the hold
 *
 * The keychain half of this chunk is T11 in p2_keychain_test.js; the model-folder copy and the
 * bundle import race are Rust tests (model_folder.rs, bundle_store.rs).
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
const resourceManager = require('../services/resourceManager');

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

(async () => {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body) =>
    fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const made = [];

  try {
    console.log('T1: Library delete after Research delete archives the book');
    {
      const hash = `hash-ds-${stamp}`;
      const book = bookRepository.create({ title: `Data Safety ${stamp}`, author: 'A. Writer', content_type: 'novel', metadata_json: { file_hash: hash } });
      made.push(book.id);
      bookService.deleteBook(book.id, 'C'); // Research copy deleted first
      assert.equal(bookLifecycleRepository.getByBookId(book.id).lifecycle_state, 'library_only');
      bookService.deleteBook(book.id, 'A'); // then the Library copy
      const lc = bookLifecycleRepository.getByBookId(book.id);
      assert.equal(lc.in_library, 0);
      assert.equal(lc.in_research, 0);
      assert.equal(lc.lifecycle_state, 'archived', 'in neither list means archived');
      assert.equal(lc.source_preserved, 0);
      assert.ok(bookRepository.getArchived().some((b) => b.id === book.id), 'listed under Deleted books');
      assert.equal(bookRepository.findDuplicateByFileHash(hash), null, 'no longer blocks its re-import');
      console.log('  PASS');
    }

    console.log('T2: schema v8 repairs a book left in neither list');
    {
      const tmp = path.join(os.tmpdir(), `dl-datasafety-${stamp}.db`);
      const open = () =>
        require('node:child_process').execFileSync(process.execPath, ['-e', "require('./backend/db/database').getDatabase()"], {
          cwd: path.join(__dirname, '..', '..'),
          env: { ...process.env, DB_PATH: tmp },
          stdio: 'ignore',
        });
      try {
        open();
        let db = new Database(tmp);
        const id = `book-ds-${stamp}`;
        db.prepare("INSERT INTO books (id, title, author, content_type, created_at, updated_at) VALUES (?, 'Stuck', 'A. Writer', 'novel', datetime('now'), datetime('now'))").run(id);
        db.prepare(`INSERT INTO book_lifecycle (id, book_id, in_library, in_research, source_preserved, lifecycle_state, created_at, updated_at)
                    VALUES (?, ?, 0, 0, 1, 'research_only', datetime('now'), datetime('now'))`).run(`lc-${id}`, id);
        db.pragma('user_version = 7');
        db.close();
        open();
        db = new Database(tmp, { readonly: true });
        assert.ok(db.pragma('user_version', { simple: true }) >= 8);
        const row = db.prepare('SELECT lifecycle_state, source_preserved FROM book_lifecycle WHERE book_id = ?').get(id);
        db.close();
        assert.equal(row.lifecycle_state, 'archived');
        assert.equal(row.source_preserved, 0);
      } finally {
        for (const f of [tmp, `${tmp}-wal`, `${tmp}-shm`]) fs.rmSync(f, { force: true });
      }
      console.log('  PASS');
    }

    console.log('T2b: schema v9 names a poem without a title by its first line');
    {
      const tmp = path.join(os.tmpdir(), `dl-datasafety-v9-${stamp}.db`);
      const open = () =>
        require('node:child_process').execFileSync(process.execPath, ['-e', "require('./backend/db/database').getDatabase()"], {
          cwd: path.join(__dirname, '..', '..'),
          env: { ...process.env, DB_PATH: tmp },
          stdio: 'ignore',
        });
      try {
        open();
        let db = new Database(tmp);
        const id = `book-v9-${stamp}`;
        db.prepare("INSERT INTO books (id, title, author, content_type, created_at, updated_at) VALUES (?, 'Poems', 'A. Poet', 'novel', datetime('now'), datetime('now'))").run(id);
        const verse = { type: 'paragraph', text: 'For him I sing,\nI raise the present on the past,', verse: true };
        const prose = { type: 'paragraph', text: 'It rained all morning. Nobody came.' };
        const heading = { type: 'heading', level: 2, text: 'Chapter 3' };
        const add = (n, title, blocks) => db.prepare(`INSERT INTO chapters (id, book_id, number, title, content, canonical_content, created_at, updated_at)
          VALUES (?, ?, ?, ?, '', ?, datetime('now'), datetime('now'))`).run(`${id}-${n}`, id, n, title, JSON.stringify(blocks));
        add(1, 'Chapter 1', [verse]);
        add(2, 'Chapter 2', [prose]);
        add(3, 'Chapter 3', [heading, verse]);
        add(4, 'Chapter 4: Songs', [verse]);
        db.pragma('user_version = 8');
        db.close();
        open();
        db = new Database(tmp, { readonly: true });
        assert.ok(db.pragma('user_version', { simple: true }) >= 9);
        const titles = db.prepare('SELECT title FROM chapters WHERE book_id = ? ORDER BY number').all(id).map((r) => r.title);
        db.close();
        assert.deepEqual(titles, ['For him I sing,', 'Chapter 2', 'Chapter 3', 'Chapter 4: Songs']);
      } finally {
        for (const f of [tmp, `${tmp}-wal`, `${tmp}-shm`]) fs.rmSync(f, { force: true });
      }
      console.log('  PASS');
    }

    console.log('T3: no model-folder move while a download runs');
    {
      resourceManager.isDownloadingAll = true;
      try {
        const res = await post('/api/settings/model-folder', { action: 'choose' });
        assert.equal(res.status, 409);
        const body = await res.json();
        assert.equal(body.code, 'DOWNLOADING');
        assert.match(body.error, /download is running/);
        assert.equal(resourceManager.downloadsHeld, false, 'a refused move holds nothing');
      } finally {
        resourceManager.isDownloadingAll = false;
      }
      console.log('  PASS');
    }

    console.log('T4: downloads wait while the models move');
    {
      resourceManager.holdDownloads();
      try {
        const res = await post('/api/resources/download', {});
        assert.equal(res.status, 409);
        assert.equal((await res.json()).code, 'MODELS_MOVING');
      } finally {
        resourceManager.releaseDownloads();
      }
      // Without the shell the move cannot start, so the hold it took is released.
      const res = await post('/api/settings/model-folder', { action: 'default' });
      assert.ok(res.status >= 400, `no shell: ${res.status}`);
      assert.equal(resourceManager.downloadsHeld, false);
      console.log('  PASS');
    }

    console.log('All data safety tests passed.');
  } catch (err) {
    console.error('✗ data safety test failed:', err);
    process.exitCode = 1;
  } finally {
    const db = getDatabase();
    for (const id of made) {
      db.prepare('DELETE FROM book_lifecycle WHERE book_id = ?').run(id);
      db.prepare('DELETE FROM books WHERE id = ?').run(id);
    }
    server.close();
    process.exit(process.exitCode || 0);
  }
})();
