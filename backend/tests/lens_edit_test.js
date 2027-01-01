'use strict';
/**
 * Editing the Lens Reading (chunk 4a; schema v5 smart_chapter_versions;
 * PUT /api/smart-chapters/:id/blocks, POST .../quote, GET .../versions, POST .../versions/:vid/restore).
 *
 * T1 blocks written before ids existed read back with positional ids
 * T2 save: unchanged AI paragraphs keep their provenance (re-indexed), edited ones keep their
 *    sources without sentence segments, your own get none; origins are set; content and word
 *    count follow; a stale baseVersion is refused (409); bad bodies 400; unknown chapter 404
 * T3 pasting original text verbatim makes it 'quoted' with its source and an exact provenance row
 * T4 the quote endpoint inserts after the paragraph that cites that passage; refuses text not in it
 * T5 history: every save keeps the previous state; restore puts it back (and can be undone)
 * T6 re-synthesis of an edited chapter is refused without confirmReplaceEdits (chapter and book)
 * T7 the bundle snapshot carries the edited blocks with their origins
 * T8 a fresh database migrates to v5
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
const bookId = `test-lensedit-${stamp}`;
const sc = `${bookId}-sc`;
const ch = `${bookId}-ch`;

const SOURCE_1 = 'The fog lay thick over the river that morning, and the boatmen waited on the steps for it to lift.';
const SOURCE_2 = 'By noon the bridge was clear, and the **whole city** seemed to move at once across it toward the market square.';

function seed() {
  const db = getDatabase();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO books (id, title, author, description, cover_path, content_type, status, created_at, updated_at, original_filename)
     VALUES (?, 'Edit Test', 'A. Writer', '', NULL, 'novel', 'active', ?, ?, 'x.md')`,
  ).run(bookId, now, now);
  const sourceBlocks = [
    { id: 'blk-s1', type: 'paragraph', text: SOURCE_1 },
    { id: 'blk-s2', type: 'paragraph', text: SOURCE_2 },
  ];
  db.prepare(
    `INSERT INTO chapters (id, book_id, number, title, content, word_count, created_at, updated_at)
     VALUES (?, ?, 1, 'One', ?, 40, ?, ?)`,
  ).run(ch, bookId, `${SOURCE_1}\n\n${SOURCE_2}`, now, now);
  db.prepare('UPDATE chapters SET canonical_content = ? WHERE id = ?').run(JSON.stringify(sourceBlocks), ch);
  sourceBlocks.forEach((b, i) => {
    db.prepare(
      `INSERT INTO semantic_chunks (id, book_id, chapter_id, sequence, text_content, canonical_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(`${bookId}-chk${i + 1}`, bookId, ch, i, b.text, JSON.stringify(b), now, now);
  });
  // A Lens chapter as synthesis wrote it before chunk 4a: no block ids.
  const lensBlocks = [
    { type: 'heading', level: 3, text: 'Morning' },
    { type: 'paragraph', text: 'Fog held the boats. The men waited.' },
    { type: 'paragraph', text: 'At noon the city crossed the bridge.' },
  ];
  db.prepare(
    `INSERT INTO smart_chapters (id, book_id, sequence, title, status, planned_source_section_ids, content, metadata_json, created_at, updated_at)
     VALUES (?, ?, 1, 'One', 'generated', '[]', ?, ?, ?, ?)`,
  ).run(sc, bookId, 'Fog held the boats. The men waited.\n\nAt noon the city crossed the bridge.',
    JSON.stringify({ canonicalBlocks: lensBlocks }), now, now);
  const attr = (i, chunk) => ({
    id: `attr-${sc}-${i}`, smart_chapter_id: sc, paragraph_index: i,
    segments: [{ sentence_start: 0, sentence_end: 1, chunk_ids: [chunk], chunk_id: chunk }],
    source_chunk_ids: [chunk], weights: { sentence_splitter_version: 2 }, method: 'consensus',
    confidence: 'high', grounded: true,
  });
  require('../repositories/attributionRepository').createBatch([attr(0, `${bookId}-chk1`), attr(1, `${bookId}-chk2`)]);
}

async function run() {
  console.log('=== lens_edit_test.js ===');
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
  const load = async () => (await call('GET', `/api/smart-chapters/${sc}`)).json.smartChapter;
  const prov = async () => (await call('GET', `/api/smart-chapters/${sc}/provenance`)).json.paragraphs;

  try {
    seed();

    console.log('T1: positional ids for old blocks');
    let chapter = await load();
    assert.deepEqual(chapter.metadata.canonicalBlocks.map((b) => b.id), ['lp-i0', 'lp-i1', 'lp-i2']);
    console.log('  PASS');

    console.log('T2: save, provenance re-index, origins, stale and bad saves');
    const [head, p1, p2] = chapter.metadata.canonicalBlocks;
    let r = await call('PUT', `/api/smart-chapters/${sc}/blocks`, {
      baseVersion: chapter.updated_at,
      blocks: [
        head,
        { type: 'paragraph', text: 'My own thought about the fog.' }, // new: yours
        { ...p1, text: 'Fog held the boats all morning. The men waited.' }, // edited
        p2, // unchanged AI
      ],
    });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    chapter = r.json.smartChapter;
    const blocks = chapter.metadata.canonicalBlocks;
    assert.equal(blocks.length, 4);
    assert.deepEqual(blocks.map((b) => b.origin ?? 'ai'), ['ai', 'yours', 'edited', 'ai']);
    assert.equal(blocks[2].id, 'lp-i1', 'ids are kept');
    assert.match(blocks[1].id, /^lp-[0-9a-f]{8}$/);
    assert.match(chapter.content, /My own thought/);
    assert.ok(chapter.content.startsWith('### Morning'));
    let rows = await prov();
    const byIndex = Object.fromEntries(rows.map((x) => [x.paragraph_index, x]));
    assert.equal(byIndex[0], undefined, 'your words carry no provenance');
    assert.deepEqual(byIndex[1].source_chunk_ids, [`${bookId}-chk1`], 'edited keeps its sources');
    assert.deepEqual(byIndex[1].segments, [], 'but not the sentence segments');
    assert.deepEqual(byIndex[2].source_chunk_ids, [`${bookId}-chk2`], 'unchanged AI moved from index 1 to 2');
    assert.equal(byIndex[2].segments.length, 1);

    r = await call('PUT', `/api/smart-chapters/${sc}/blocks`, { baseVersion: '2000-01-01T00:00:00.000Z', blocks });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'stale');
    assert.equal((await call('PUT', `/api/smart-chapters/${sc}/blocks`, { blocks: 'x' })).status, 400);
    assert.equal((await call('PUT', `/api/smart-chapters/${sc}/blocks`, { blocks: [{ type: 'script', text: 'x' }] })).status, 400);
    assert.equal((await call('PUT', `/api/smart-chapters/${sc}/blocks`, { blocks: [{ id: 'bad id!', type: 'paragraph', text: 'x' }] })).status, 400);
    assert.equal((await call('PUT', '/api/smart-chapters/nope/blocks', { blocks: [] })).status, 404);
    console.log('  PASS');

    console.log('T3: pasted original text becomes quoted');
    chapter = await load();
    r = await call('PUT', `/api/smart-chapters/${sc}/blocks`, {
      baseVersion: chapter.updated_at,
      blocks: [...chapter.metadata.canonicalBlocks, { type: 'paragraph', text: `  ${SOURCE_2.replace(/ /g, '  ')} ` }],
    });
    assert.equal(r.status, 200);
    const pasted = r.json.smartChapter.metadata.canonicalBlocks.at(-1);
    assert.equal(pasted.origin, 'quoted');
    assert.deepEqual(pasted.source, { chapterId: ch, blockId: 'blk-s2' });
    rows = await prov();
    const quotedRow = rows.find((x) => x.paragraph_index === 3);
    assert.equal(quotedRow.method, 'quoted');
    assert.deepEqual(quotedRow.source_chunk_ids, [`${bookId}-chk2`]);
    console.log('  PASS');

    console.log('T4: quote endpoint');
    r = await call('POST', `/api/smart-chapters/${sc}/quote`, { sourceChapterId: ch, blockId: 'blk-s1', text: 'the boatmen waited on the steps' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    let after = r.json.smartChapter.metadata.canonicalBlocks;
    const qi = after.findIndex((b) => b.id === r.json.blockId);
    assert.equal(after[qi].text, 'the boatmen waited on the steps');
    assert.equal(after[qi].origin, 'quoted');
    assert.equal(after[qi - 1].id, 'lp-i1', 'placed after the paragraph citing that passage');
    assert.equal((await call('POST', `/api/smart-chapters/${sc}/quote`, { sourceChapterId: ch, blockId: 'blk-s1', text: 'not in it at all' })).status, 400);
    // A selection across formatting is the text as the page shows it.
    r = await call('POST', `/api/smart-chapters/${sc}/quote`, { sourceChapterId: ch, blockId: 'blk-s2', text: 'the whole city seemed' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.smartChapter.metadata.canonicalBlocks.find((b) => b.id === r.json.blockId).origin, 'quoted');
    assert.equal((await call('POST', `/api/smart-chapters/${sc}/quote`, { sourceChapterId: ch, blockId: 'blk-none' })).status, 404);
    // From the book: the Lens chapter is found from the passage's chunk.
    const db2 = getDatabase();
    db2.prepare('UPDATE smart_chapters SET planned_source_section_ids = ? WHERE id = ?').run(JSON.stringify([`${bookId}-chk2`]), sc);
    r = await call('POST', `/api/books/${bookId}/quote-into-lens`, { sourceChapterId: ch, blockId: 'blk-s2', text: 'the whole city seemed to move' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.smartChapterId, sc);
    db2.prepare("UPDATE smart_chapters SET planned_source_section_ids = '[]' WHERE id = ?").run(sc);
    r = await call('POST', `/api/books/${bookId}/quote-into-lens`, { sourceChapterId: ch, blockId: 'blk-s2' });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'no_lens_chapter');
    console.log('  PASS');

    console.log('T5: history and restore');
    let versions = (await call('GET', `/api/smart-chapters/${sc}/versions`)).json.versions;
    assert.equal(versions.length, 5, 'one per save');
    const original = versions.at(-1);
    assert.equal(original.kind, 'ai');
    r = await call('POST', `/api/smart-chapters/${sc}/versions/${original.id}/restore`);
    assert.equal(r.status, 200);
    chapter = r.json.smartChapter;
    assert.equal(chapter.metadata.canonicalBlocks.length, 3);
    assert.ok(chapter.metadata.canonicalBlocks.every((b) => !b.origin));
    rows = await prov();
    assert.deepEqual(rows.map((x) => x.paragraph_index), [0, 1], 'provenance restored too');
    versions = (await call('GET', `/api/smart-chapters/${sc}/versions`)).json.versions;
    assert.equal(versions.length, 6);
    assert.equal(versions[0].reason, 'restore');
    r = await call('POST', `/api/smart-chapters/${sc}/versions/${versions[0].id}/restore`);
    assert.equal(r.json.smartChapter.metadata.canonicalBlocks.length, 8, 'the restore can be undone');
    assert.equal((await call('POST', `/api/smart-chapters/${sc}/versions/scv-nope/restore`)).status, 404);
    console.log('  PASS');

    console.log('T6: re-synthesis guard');
    r = await call('POST', `/api/smart-chapters/${sc}/resynthesize`, { force: true });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'has_edits');
    r = await call('POST', `/api/books/${bookId}/resynthesize`, {});
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'has_edits');
    assert.equal(r.json.editedChapters, 1);
    assert.equal((await load()).status, 'generated', 'nothing was reset');
    console.log('  PASS');

    console.log('T7: the bundle carries the edits');
    const res = await fetch(`${base}/api/books/${bookId}/export`, { method: 'POST', headers: { Origin: 'tauri://localhost' } });
    assert.equal(res.status, 200);
    const buf = Buffer.from(await res.arrayBuffer());
    const manifest = verifyBundle(buf);
    const zip = new AdmZip(buf);
    const doc = JSON.parse(zip.getEntry(manifest.paths[`/api/smart-chapters/${sc}`]).getData().toString('utf8'));
    after = doc.smartChapter.metadata.canonicalBlocks;
    assert.ok(after.some((b) => b.origin === 'yours'));
    assert.ok(after.some((b) => b.origin === 'quoted' && b.source && b.source.blockId === 'blk-s2'));
    console.log('  PASS');

    console.log('T8: a fresh database migrates to v5');
    const tmp = path.join(require('node:os').tmpdir(), `dl-lensedit-${stamp}.db`);
    const { execFileSync } = require('node:child_process');
    execFileSync(process.execPath, ['-e', "require('./backend/db/database').getDatabase()"], {
      cwd: path.join(__dirname, '..', '..'),
      env: { ...process.env, DB_PATH: tmp },
      stdio: 'ignore',
    });
    const fresh = new Database(tmp, { readonly: true });
    try {
      assert.ok(fresh.pragma('user_version', { simple: true }) >= 5);
      const tables = fresh.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => t.name);
      assert.ok(tables.includes('smart_chapter_versions'));
    } finally {
      fresh.close();
      for (const f of [tmp, `${tmp}-wal`, `${tmp}-shm`]) require('node:fs').rmSync(f, { force: true });
    }
    console.log('  PASS');
  } finally {
    db.prepare('DELETE FROM paragraph_attributions WHERE smart_chapter_id = ?').run(sc);
    db.prepare('DELETE FROM smart_chapter_versions WHERE book_id = ?').run(bookId);
    db.prepare('DELETE FROM smart_chapters WHERE book_id = ?').run(bookId);
    db.prepare('DELETE FROM semantic_chunks WHERE book_id = ?').run(bookId);
    db.prepare('DELETE FROM chapters WHERE book_id = ?').run(bookId);
    db.prepare('DELETE FROM books WHERE id = ?').run(bookId);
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
