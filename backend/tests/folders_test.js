'use strict';
/**
 * Library folders (schema v4: folders, book_folders; /api/folders; POST /api/books/move-to-folder).
 *
 * T1 create, list A to Z with book counts; names trimmed; duplicate (any case) 409; empty or
 *    too long 400; rename, rename onto a taken name 409; unknown folder 404
 * T2 move books into a folder; a book is in one folder at a time; unfile with folderId null;
 *    ids that are not books are reported, not filed; unknown folder 404; bad bodies 400
 * T3 GET /api/books and GET /api/books/:id carry folder_id and folder_name
 * T4 the bundle's /api/books snapshot carries folder_name (the iPad/iPhone Library filter)
 * T5 deleting a folder unfiles its books and keeps them; batch-delete drops a book's link
 * T6 a fresh database migrates to v4 with both tables
 */

const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const AdmZip = require('adm-zip');
const Database = require('better-sqlite3');
const { getDatabase } = require('../db/database');
const app = require('../server');
const { verifyBundle } = require('../services/export/bundleService');

const stamp = Date.now();
const bookIds = [];
const folderIds = [];

function seedBook(label) {
  const db = getDatabase();
  const now = new Date().toISOString();
  const id = `test-folders-${label}-${stamp}`;
  bookIds.push(id);
  db.prepare(
    `INSERT INTO books (id, title, author, description, cover_path, content_type, status, created_at, updated_at, original_filename)
     VALUES (?, ?, 'A. Writer', '', NULL, 'novel', 'active', ?, ?, 'x.md')`,
  ).run(id, `Folder Test ${label}`, now, now);
  db.prepare(
    `INSERT INTO smart_chapters (id, book_id, sequence, title, status, planned_source_section_ids, content, created_at, updated_at)
     VALUES (?, ?, 1, 'One', 'completed', '[]', 'Text.', ?, ?)`,
  ).run(`${id}-sc`, id, now, now);
  return id;
}

async function run() {
  console.log('=== folders_test.js ===');
  const db = getDatabase();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body) => {
    const res = await fetch(`${base}${url}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
    return { status: res.status, json };
  };
  const name = (n) => `${n} ${stamp}`;

  try {
    const [b1, b2, b3] = [seedBook('one'), seedBook('two'), seedBook('three')];

    console.log('T1: create, list, rename, name rules');
    const zeta = await call('POST', '/api/folders', { name: `  ${name('Zeta')}  ` });
    assert.equal(zeta.status, 201);
    assert.equal(zeta.json.folder.name, name('Zeta'), 'name is trimmed');
    folderIds.push(zeta.json.folder.id);
    const alpha = await call('POST', '/api/folders', { name: name('alpha') });
    assert.equal(alpha.status, 201);
    folderIds.push(alpha.json.folder.id);
    assert.equal((await call('POST', '/api/folders', { name: name('ALPHA') })).status, 409, 'duplicate in another case');
    assert.equal((await call('POST', '/api/folders', { name: '   ' })).status, 400);
    assert.equal((await call('POST', '/api/folders', {})).status, 400);
    assert.equal((await call('POST', '/api/folders', { name: 'x'.repeat(81) })).status, 400);
    const list = (await call('GET', '/api/folders')).json.folders.filter((f) => folderIds.includes(f.id));
    assert.deepEqual(list.map((f) => f.name), [name('alpha'), name('Zeta')], 'A to Z, ignoring case');
    assert.equal(list[0].book_count, 0);
    const renamed = await call('PATCH', `/api/folders/${alpha.json.folder.id}`, { name: name('Alpha Shelf') });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.json.folder.name, name('Alpha Shelf'));
    assert.equal((await call('PATCH', `/api/folders/${alpha.json.folder.id}`, { name: name('zeta') })).status, 409);
    assert.equal((await call('PATCH', `/api/folders/no-such-${stamp}`, { name: 'x' })).status, 404);
    assert.equal((await call('DELETE', `/api/folders/no-such-${stamp}`)).status, 404);
    console.log('  PASS');

    const A = alpha.json.folder.id;
    const Z = zeta.json.folder.id;

    console.log('T2: move, one folder per book, unfile');
    const m1 = await call('POST', '/api/books/move-to-folder', { bookIds: [b1, b2, `no-such-${stamp}`], folderId: A });
    assert.equal(m1.status, 200);
    assert.deepEqual(m1.json.movedIds, [b1, b2]);
    assert.deepEqual(m1.json.missingIds, [`no-such-${stamp}`]);
    const m2 = await call('POST', '/api/books/move-to-folder', { bookIds: [b2], folderId: Z });
    assert.equal(m2.status, 200);
    const links = db.prepare(`SELECT folder_id FROM book_folders WHERE book_id = ?`).all(b2);
    assert.deepEqual(links.map((l) => l.folder_id), [Z], 'b2 left A for Z');
    const counts = Object.fromEntries((await call('GET', '/api/folders')).json.folders.map((f) => [f.id, f.book_count]));
    assert.equal(counts[A], 1);
    assert.equal(counts[Z], 1);
    assert.equal((await call('POST', '/api/books/move-to-folder', { bookIds: [b3], folderId: Z })).status, 200);
    const un = await call('POST', '/api/books/move-to-folder', { bookIds: [b3], folderId: null });
    assert.equal(un.status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) as n FROM book_folders WHERE book_id = ?').get(b3).n, 0);
    assert.equal((await call('POST', '/api/books/move-to-folder', { bookIds: [b1], folderId: `no-such-${stamp}` })).status, 404);
    assert.equal((await call('POST', '/api/books/move-to-folder', { bookIds: [], folderId: A })).status, 400);
    assert.equal((await call('POST', '/api/books/move-to-folder', { bookIds: [b1] })).status, 400, 'folderId missing');
    console.log('  PASS');

    console.log('T3: book rows carry the folder');
    const books = (await call('GET', '/api/books')).json;
    const rows = (Array.isArray(books) ? books : books.books).filter((b) => bookIds.includes(b.id));
    const byId = Object.fromEntries(rows.map((b) => [b.id, b]));
    assert.equal(byId[b1].folder_id, A);
    assert.equal(byId[b1].folder_name, name('Alpha Shelf'));
    assert.equal(byId[b2].folder_name, name('Zeta'));
    assert.equal(byId[b3].folder_id, null);
    assert.equal(byId[b3].folder_name, null);
    const one = (await call('GET', `/api/books/${b1}`)).json;
    assert.equal((one.book ?? one).folder_name, name('Alpha Shelf'));
    console.log('  PASS');

    console.log('T4: the bundle carries the folder name');
    const r = await fetch(`${base}/api/books/${b1}/export`, { method: 'POST', headers: { Origin: 'tauri://localhost' } });
    assert.equal(r.status, 200);
    const buf = Buffer.from(await r.arrayBuffer());
    const manifest = verifyBundle(buf);
    const zip = new AdmZip(buf);
    const listDoc = JSON.parse(zip.getEntry(manifest.paths['/api/books']).getData().toString('utf8'));
    assert.equal(listDoc.books[0].folder_name, name('Alpha Shelf'));
    console.log('  PASS');

    console.log('T5: deleting a folder unfiles; deleting a book drops its link');
    const del = await call('DELETE', `/api/folders/${A}`);
    assert.equal(del.status, 200);
    assert.equal(del.json.unfiledCount, 1);
    assert.ok(db.prepare('SELECT 1 FROM books WHERE id = ?').get(b1), 'the book stays');
    assert.equal(db.prepare('SELECT COUNT(*) as n FROM book_folders WHERE book_id = ?').get(b1).n, 0);
    const bd = await call('POST', '/api/books/batch-delete', { bookIds: [b2] });
    assert.equal(bd.status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) as n FROM book_folders WHERE book_id = ?').get(b2).n, 0);
    console.log('  PASS');

    console.log('T6: a fresh database migrates to v4');
    const tmp = path.join(require('node:os').tmpdir(), `dl-folders-${stamp}.db`);
    const { execFileSync } = require('node:child_process');
    execFileSync(process.execPath, ['-e', "require('./backend/db/database').getDatabase()"], {
      cwd: path.join(__dirname, '..', '..'),
      env: { ...process.env, DB_PATH: tmp },
      stdio: 'ignore',
    });
    const fresh = new Database(tmp, { readonly: true });
    try {
      assert.ok(fresh.pragma('user_version', { simple: true }) >= 4);
      const tables = fresh.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => t.name);
      assert.ok(tables.includes('folders') && tables.includes('book_folders') && tables.includes('books'));
    } finally {
      fresh.close();
      for (const f of [tmp, `${tmp}-wal`, `${tmp}-shm`]) require('node:fs').rmSync(f, { force: true });
    }
    console.log('  PASS');
  } finally {
    for (const id of bookIds) {
      db.prepare('DELETE FROM smart_chapters WHERE book_id = ?').run(id);
      db.prepare('DELETE FROM book_folders WHERE book_id = ?').run(id);
      db.prepare('DELETE FROM books WHERE id = ?').run(id);
    }
    for (const id of folderIds) db.prepare('DELETE FROM folders WHERE id = ?').run(id);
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
