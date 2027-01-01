'use strict';
/**
 * Seeing and undoing edits of what DunneLens wrote (lensEditService: `ai` on edited blocks,
 * withAiOriginals, revertEdit; POST /api/smart-chapters/:id/blocks/:blockId/revert).
 *
 * U1 an edited paragraph keeps what DunneLens wrote and its provenance row; GET returns it
 * U2 a second edit keeps the first original, not the previous edit
 * U3 Undo my edit puts the words and the sentence-level provenance back; history keeps 'undo-edit'
 * U4 an edit saved before `ai` existed gets it from history (GET and revert)
 * U5 typing the original words back makes the paragraph DunneLens's again, with its sources
 * U6 refused: not edited (409), unknown block (404), original unknown (409); `ai` from the client ignored
 */
const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const { getDatabase } = require('../db/database');
const app = require('../server');

const stamp = Date.now();
const bookId = `test-undoedit-${stamp}`;
const sc = `${bookId}-sc`;
const A = 'Cats can synthesize taurine. It comes from their own cells.';
const B = 'Dogs are omnivores and digest starch well.';

function seed() {
  const db = getDatabase();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO books (id, title, author, description, cover_path, content_type, status, created_at, updated_at, original_filename)
     VALUES (?, 'Undo Test', 'A. Writer', '', NULL, 'novel', 'active', ?, ?, 'x.md')`,
  ).run(bookId, now, now);
  const blocks = [
    { id: 'lp-h', type: 'heading', level: 2, text: 'Diet' },
    { id: 'lp-a', type: 'paragraph', text: A },
    { id: 'lp-b', type: 'paragraph', text: B },
  ];
  db.prepare(
    `INSERT INTO smart_chapters (id, book_id, sequence, title, status, planned_source_section_ids, content, metadata_json, created_at, updated_at)
     VALUES (?, ?, 1, 'One', 'generated', '[]', ?, ?, ?, ?)`,
  ).run(sc, bookId, `${A}\n\n${B}`, JSON.stringify({ canonicalBlocks: blocks }), now, now);
  const attr = (i, chunk, n) => ({
    id: `attr-${sc}-${i}`, smart_chapter_id: sc, paragraph_index: i,
    segments: [{ sentence_start: 0, sentence_end: n - 1, chunk_ids: [chunk], chunk_id: chunk }],
    source_chunk_ids: [chunk], weights: { sentence_splitter_version: 3 }, method: 'consensus', confidence: 'high', grounded: true,
  });
  require('../repositories/attributionRepository').createBatch([attr(0, 'chk-a', 2), attr(1, 'chk-b', 1)]);
}

async function run() {
  console.log('=== lens_undo_edit_test.js ===');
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
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const load = async () => (await call('GET', `/api/smart-chapters/${sc}`)).json.smartChapter;
  const put = async (blocks) => {
    const ch = await load();
    return call('PUT', `/api/smart-chapters/${sc}/blocks`, { baseVersion: ch.updated_at, blocks });
  };
  const rowOf = async (i) => (await call('GET', `/api/smart-chapters/${sc}/provenance`)).json.paragraphs.find((p) => p.paragraph_index === i);
  const block = (ch, id) => ch.metadata.canonicalBlocks.find((b) => b.id === id);
  const strip = (b) => { const { ai: _a, ...rest } = b; return rest; };

  try {
    seed();

    let ch = await load();
    let r = await put(ch.metadata.canonicalBlocks.map((b) => (b.id === 'lp-a' ? { ...b, text: 'Cats can never synthesize taurine. It comes from their own cells.' } : b)));
    assert.equal(r.status, 200, JSON.stringify(r.json));
    ch = await load();
    let a = block(ch, 'lp-a');
    assert.equal(a.origin, 'edited');
    assert.equal(a.ai.block.text, A);
    assert.deepEqual(a.ai.row.source_chunk_ids, ['chk-a']);
    assert.equal(a.ai.row.segments.length, 1);
    assert.deepEqual((await rowOf(0)).segments, [], 'the edit itself has no sentence segments');
    console.log('  PASS U1 an edit keeps the original');

    r = await put(ch.metadata.canonicalBlocks.map((b) => (b.id === 'lp-a' ? { ...strip(b), text: 'Cats can never make taurine. It comes from their own cells.' } : b)));
    assert.equal(r.status, 200);
    a = block(await load(), 'lp-a');
    assert.equal(a.ai.block.text, A, 'still the first original');
    console.log('  PASS U2 a second edit keeps the first original');

    r = await call('POST', `/api/smart-chapters/${sc}/blocks/lp-a/revert`, {});
    assert.equal(r.status, 200, JSON.stringify(r.json));
    a = block(r.json.smartChapter, 'lp-a');
    assert.equal(a.text, A);
    assert.equal(a.origin, undefined);
    assert.equal(a.ai, undefined);
    const row = await rowOf(0);
    assert.deepEqual(row.source_chunk_ids, ['chk-a']);
    assert.equal(row.segments.length, 1, 'sentence-level sources are back');
    assert.deepEqual((await rowOf(1)).source_chunk_ids, ['chk-b'], 'the other paragraph is untouched');
    const reasons = db.prepare('SELECT reason FROM smart_chapter_versions WHERE smart_chapter_id = ? ORDER BY created_at DESC, rowid DESC').all(sc).map((x) => x.reason);
    assert.equal(reasons[0], 'undo-edit');
    console.log('  PASS U3 Undo my edit');

    // An edit saved before `ai` existed: strip it from the stored block.
    await put((await load()).metadata.canonicalBlocks.map((b) => (b.id === 'lp-b' ? { ...b, text: 'Dogs are carnivores.' } : b)));
    const stored = JSON.parse(db.prepare('SELECT metadata_json FROM smart_chapters WHERE id = ?').get(sc).metadata_json);
    stored.canonicalBlocks = stored.canonicalBlocks.map(strip);
    db.prepare('UPDATE smart_chapters SET metadata_json = ? WHERE id = ?').run(JSON.stringify(stored), sc);
    const legacy = block(await load(), 'lp-b');
    assert.equal(legacy.origin, 'edited');
    assert.equal(legacy.ai.block.text, B, 'found in history');
    r = await call('POST', `/api/smart-chapters/${sc}/blocks/lp-b/revert`, {});
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(block(r.json.smartChapter, 'lp-b').text, B);
    assert.deepEqual((await rowOf(1)).source_chunk_ids, ['chk-b']);
    console.log('  PASS U4 an older edit gets its original from history');

    await put((await load()).metadata.canonicalBlocks.map((b) => (b.id === 'lp-a' ? { ...b, text: 'Cats never synthesize taurine.' } : b)));
    r = await put((await load()).metadata.canonicalBlocks.map((b) => (b.id === 'lp-a' ? { ...strip(b), text: A } : b)));
    assert.equal(r.status, 200);
    a = block(await load(), 'lp-a');
    assert.equal(a.origin, undefined, 'the original words make it DunneLens\'s again');
    assert.equal((await rowOf(0)).segments.length, 1);
    console.log('  PASS U5 typing the original back');

    assert.equal((await call('POST', `/api/smart-chapters/${sc}/blocks/lp-a/revert`, {})).json.code, 'not_edited');
    assert.equal((await call('POST', `/api/smart-chapters/${sc}/blocks/lp-zz/revert`, {})).status, 404);
    // An edited block whose original is nowhere (history cleared, no ai).
    await put((await load()).metadata.canonicalBlocks.map((b) => (b.id === 'lp-a' ? { ...b, text: 'Cats are odd.' } : b)));
    const st2 = JSON.parse(db.prepare('SELECT metadata_json FROM smart_chapters WHERE id = ?').get(sc).metadata_json);
    st2.canonicalBlocks = st2.canonicalBlocks.map(strip);
    db.prepare('UPDATE smart_chapters SET metadata_json = ? WHERE id = ?').run(JSON.stringify(st2), sc);
    db.prepare('DELETE FROM smart_chapter_versions WHERE smart_chapter_id = ?').run(sc);
    r = await call('POST', `/api/smart-chapters/${sc}/blocks/lp-a/revert`, {});
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'no_original');
    // The client cannot claim an original.
    ch = await load();
    r = await put(ch.metadata.canonicalBlocks.map((b) => (b.id === 'lp-a' ? { ...b, text: 'Cats are very odd.', ai: { block: { type: 'paragraph', text: 'forged' }, row: null } } : b)));
    assert.equal(r.status, 200);
    assert.equal(block(await load(), 'lp-a').ai, undefined);
    console.log('  PASS U6 refusals');
  } finally {
    db.prepare('DELETE FROM paragraph_attributions WHERE smart_chapter_id = ?').run(sc);
    db.prepare('DELETE FROM smart_chapter_versions WHERE book_id = ?').run(bookId);
    db.prepare('DELETE FROM smart_chapters WHERE book_id = ?').run(bookId);
    db.prepare('DELETE FROM books WHERE id = ?').run(bookId);
    server.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
