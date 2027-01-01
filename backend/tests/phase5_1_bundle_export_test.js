'use strict';
/**
 * Phase 5.1: .dunnelens bundle export (docs/BUNDLE_FORMAT.md).
 *
 * T1 an unknown book gives 404 and no zip
 * T2 a seeded book exports a zip whose manifest verifies (format, hashes, path map)
 * T3 the snapshots are the API's own JSON (book, chapters, smart chapters, provenance with its
 *    sentence links, which the companion cannot make itself); an edited
 *    passage keeps what DunneLens wrote (`ai`), so the companion Reader underlines the changes
 * T4 no local path fields and no home directory anywhere in the bundle
 * T5 a tampered file fails verification
 * T6 scrubValue/collectChunkIds unit behaviour
 */

const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const os = require('node:os');
const AdmZip = require('adm-zip');
const { getDatabase } = require('../db/database');
const app = require('../server');
const { SENTENCE_SPLITTER_VERSION } = require('../services/semantic/provenanceResolver');
const { ANCHOR_VERSION } = require('../services/semantic/sentenceAnchors');
const { verifyBundle, collectSnapshots, scrubValue, collectChunkIds } = require('../services/export/bundleService');

async function run() {
  console.log('=== phase5_1_bundle_export_test.js ===');
  const db = getDatabase();
  const stamp = Date.now();
  const bookId = `test-bundle-book-${stamp}`;
  const chapterId = `test-bundle-ch-${stamp}`;
  const smartId = `test-bundle-sc-${stamp}`;
  const chunkId = `test-bundle-chunk-${stamp}`;
  const now = new Date().toISOString();
  const home = os.homedir();

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    db.prepare(
      `INSERT INTO books (id, title, author, description, cover_path, content_type, status, created_at, updated_at, original_filename)
       VALUES (?, ?, ?, ?, ?, 'novel', 'active', ?, ?, ?)`,
    ).run(bookId, 'Bundle Test Book', 'A. Writer', `Imported from ${home}/Books/test.epub`, `${home}/covers/x.png`, now, now, 'test.epub');
    db.prepare(
      `INSERT INTO chapters (id, book_id, number, title, content, word_count, created_at, updated_at)
       VALUES (?, ?, 1, 'One', 'The fog lay thick upon the street.', 7, ?, ?)`,
    ).run(chapterId, bookId, now, now);
    db.prepare(
      `INSERT INTO semantic_chunks (id, book_id, chapter_id, sequence, text_content, token_count, created_at, updated_at)
       VALUES (?, ?, ?, 0, 'The fog lay thick upon the street, and he ran.', 12, ?, ?)`,
    ).run(chunkId, bookId, chapterId, now, now);
    db.prepare(
      `INSERT INTO smart_chapters (id, book_id, sequence, title, status, planned_source_section_ids, content, metadata_json, created_at, updated_at)
       VALUES (?, ?, 1, 'Lens One', 'completed', ?, 'Fog. He ran.', ?, ?, ?)`,
    ).run(smartId, bookId, JSON.stringify([chunkId]), JSON.stringify({ canonicalBlocks: [
      { id: 'lp-1', type: 'paragraph', text: 'Fog. He never ran.', origin: 'edited',
        ai: { block: { type: 'paragraph', text: 'Fog. He ran.' }, row: null } },
    ] }), now, now);

    // Two short poems that share one passage, filed under the first (chunkChapters.js).
    const poem = (n) => `test-bundle-poem${n}-${stamp}`;
    const poemBlock = (n) => ({ id: `pb${n}-${stamp}`, type: 'paragraph', text: n === 1 ? 'First poem.' : '42\nSecond poem.' });
    for (const n of [1, 2]) {
      db.prepare(
        `INSERT INTO chapters (id, book_id, number, title, content, canonical_content, word_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'x', ?, 2, ?, ?)`,
      ).run(poem(n), bookId, n + 1, n === 1 ? 'A Poem' : 'Chapter 3', JSON.stringify([poemBlock(n)]), now, now);
    }
    const sharedId = `test-bundle-shared-${stamp}`;
    db.prepare(
      `INSERT INTO semantic_chunks (id, book_id, chapter_id, sequence, text_content, canonical_json, token_count, created_at, updated_at)
       VALUES (?, ?, ?, 1, 'First poem. Second poem.', ?, 6, ?, ?)`,
    ).run(sharedId, bookId, poem(1), JSON.stringify({ type: 'composite', blocks: [poemBlock(1), poemBlock(2)] }), now, now);
    const anchor = { sentence_start: 1, sentence_end: 1, chapter_id: poem(1), block_id: poemBlock(1).id, unit: poemBlock(1).id, start: 0, end: 11, score: 0.8 };
    db.prepare(
      `INSERT INTO paragraph_attributions (id, smart_chapter_id, paragraph_index, segments_json, source_chunk_ids, weights_json, method, confidence, grounded, verified_at, anchors_json)
       VALUES (?, ?, 0, ?, ?, ?, 'a_verified', 'high', 1, ?, ?)`,
    ).run(`test-bundle-attr-${stamp}`, smartId, JSON.stringify([{ sentence_start: 0, sentence_end: 1, chunk_id: chunkId, chunk_ids: [chunkId], confidence: 0.9 }]),
      JSON.stringify([chunkId, sharedId]), JSON.stringify({ sentence_splitter_version: SENTENCE_SPLITTER_VERSION }), now, JSON.stringify({ version: ANCHOR_VERSION, items: [anchor] }));

    console.log('T1: unknown book gives 404');
    const r1 = await fetch(`${base}/api/books/no-such-book-${stamp}/export`, { method: 'POST' });
    assert.equal(r1.status, 404);
    assert.match(r1.headers.get('content-type') || '', /json/);
    console.log('  PASS');

    console.log('T2: export verifies');
    const r2 = await fetch(`${base}/api/books/${bookId}/export`, {
      method: 'POST',
      headers: { Origin: 'tauri://localhost' },
    });
    assert.equal(r2.status, 200, `export status ${r2.status}`);
    assert.equal(r2.headers.get('content-type'), 'application/zip');
    assert.match(r2.headers.get('content-disposition') || '', /Bundle%20Test%20Book\.dunnelens/);
    // The desktop page is cross-origin: it sees the file name only if CORS exposes the header.
    const exposed = (r2.headers.get('access-control-expose-headers') || '').toLowerCase();
    assert.ok(exposed.includes('content-disposition'), `Content-Disposition not exposed: "${exposed}"`);
    const buf = Buffer.from(await r2.arrayBuffer());
    const manifest = verifyBundle(buf);
    assert.equal(manifest.format, 'dunnelens-bundle');
    assert.equal(manifest.book.id, bookId);
    console.log(`  PASS (${manifest.files.length} files)`);

    console.log('T3: snapshots are the API JSON');
    const zip = new AdmZip(buf);
    const doc = (p) => {
      const name = manifest.paths[p];
      assert.ok(name, `bundle has no snapshot for ${p}`);
      return JSON.parse(zip.getEntry(name).getData().toString('utf8'));
    };
    assert.equal(doc(`/api/books/${bookId}`).book.title, 'Bundle Test Book');
    assert.equal(doc('/api/books').books[0].id, bookId);
    assert.ok(Array.isArray(doc(`/api/books/${bookId}/chapters`).chapters));
    assert.ok(manifest.paths[`/api/chapters/${chapterId}`], 'chapter snapshot');
    assert.ok(manifest.paths[`/api/smart-chapters/book/${bookId}`], 'smart chapter list');
    assert.ok(manifest.paths[`/api/smart-chapters/${smartId}`], 'smart chapter');
    const edited = doc(`/api/smart-chapters/${smartId}`).smartChapter.metadata.canonicalBlocks[0];
    assert.equal(edited.origin, 'edited');
    assert.deepEqual(edited.ai?.block, { type: 'paragraph', text: 'Fog. He ran.' }, 'the bundle keeps what DunneLens wrote');
    assert.ok(manifest.paths[`/api/smart-chapters/${smartId}/provenance?expand=chunks`], 'provenance');
    assert.equal(doc(`/api/books/${bookId}/glossary`).available, true);
    assert.equal(doc(`/api/books/${bookId}/names`).available, true);
    assert.equal(doc(`/api/books/${bookId}/references`).available, true);
    // What Compare marks as not linked, as the API says it.
    const coverage = doc(`/api/smart-chapters/${smartId}/source-coverage`);
    assert.deepEqual(coverage, await (await fetch(`${base}/api/smart-chapters/${smartId}/source-coverage`)).json());
    assert.equal(coverage.available, true);
    // The distilled version, as the API says it, but for a run going on here.
    const distilled = doc(`/api/smart-chapters/${smartId}/distilled`);
    assert.deepEqual(distilled, await (await fetch(`${base}/api/smart-chapters/${smartId}/distilled`)).json());
    const facts = `/api/smart-chapters/${smartId}/distilled`;
    const busy = async (p) => {
      const res = await fetch(`${base}${p}`);
      const body = await res.json();
      return { status: res.status, body: p === facts ? { ...body, running: true, error: 'No answer' } : body };
    };
    const taken = await collectSnapshots({ bookId, get: busy });
    assert.deepEqual([taken.snapshots.get(facts).running, taken.snapshots.get(facts).error], [false, null], 'the device does not wait for this computer');
    assert.ok(!(await collectSnapshots({ bookId, get: busy, chunks: false })).snapshots.has(facts), 'the DunneNote export does not ask for it');
    const keyItems = doc(`/api/smart-chapters/${smartId}/key-items`);
    assert.equal(keyItems.available, true);
    for (const item of [...keyItems.terms, ...keyItems.figures]) assert.ok(manifest.paths[`/api/chunks/${item.chunkId}`], 'its passage is carried');
    // A shared passage names each chapter in both places the reader looks; any other is as before.
    const expected = [ // a generated title ("Chapter 3") is not shown as one
      { id: poem(1), title: 'A Poem', firstLine: 'First poem.', blockIds: [poemBlock(1).id] },
      { id: poem(2), title: null, firstLine: 'Second poem.', blockIds: [poemBlock(2).id] },
    ];
    const provenance = doc(`/api/smart-chapters/${smartId}/provenance?expand=chunks`);
    assert.deepEqual(provenance.paragraphs[0].anchors, [anchor], 'Compare follows sentence by sentence on the device');
    const prov = provenance.chunks;
    assert.deepEqual(prov[sharedId].chapters, expected);
    assert.deepEqual(doc(`/api/chunks/${sharedId}`).chapters, expected);
    assert.ok(!('chapters' in prov[chunkId]) && !('chapters' in doc(`/api/chunks/${chunkId}`)));
    // The bundled book document matches the live one, apart from the scrubbed fields.
    const live = await (await fetch(`${base}/api/books/${bookId}`)).json();
    assert.equal(doc(`/api/books/${bookId}`).book.description, live.book.description.split(home).join('~'));
    console.log('  PASS');

    console.log('T4: no local paths or home directory');
    for (const f of manifest.files) {
      const text = zip.getEntry(f.name).getData().toString('utf8');
      assert.ok(!text.includes(home), `${f.name} contains the home directory`);
      assert.ok(!/"cover_path"|"coverPath"/.test(text), `${f.name} contains a cover path field`);
    }
    assert.ok(!zip.getEntry('manifest.json').getData().toString('utf8').includes(home));
    console.log('  PASS');

    console.log('T5: tampering fails verification');
    const bad = new AdmZip(buf);
    const first = manifest.files[0].name;
    bad.updateFile(first, Buffer.from('{"tampered":true}'));
    assert.throws(() => verifyBundle(bad.toBuffer()), /does not match its hash/);
    console.log('  PASS');

    console.log('T6: helpers');
    assert.deepEqual(scrubValue({ a: `${home}/x`, filePath: '/x', nested: [{ cover_path: '/y', b: 1 }] }), { a: '~/x', nested: [{ b: 1 }] });
    assert.deepEqual([...collectChunkIds({ x: [{ chunkId: 'c1' }, { chunk_ids: ['c2', 'c3'] }] })].sort(), ['c1', 'c2', 'c3']);
    console.log('  PASS');

    console.log('phase5_1_bundle_export_test: all passed');
  } finally {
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
