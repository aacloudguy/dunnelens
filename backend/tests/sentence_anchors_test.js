'use strict';
/**
 * The source sentence of each Lens sentence (services/semantic/sentenceAnchors.js).
 *
 * T1 fragments the splitter leaves ("Thomas F." / "Gilman") are joined; a line of a contents
 *    list is no source sentence; offsets give back the sentence's words
 * T2 the closest sentence wins, one in the linked passages before an equal one outside them; a
 *    weak match gives no anchor; shared names and numbers settle a close call
 * T3 a chapter's anchors are saved and served with its provenance, and not made twice
 * T4 text changed while matching: nothing is saved
 * T5 an edited paragraph loses its anchors, a moved one keeps them, and undoing brings them back
 * T6 the route: starts the work, says how it stands, and tries again after a failure
 * T7 the check of a new chapter makes them; when that fails the links are still saved
 * T8 a version 9 database gets the column and keeps its rows
 *
 * Embeddings are stubbed: no sidecar, model or network is needed.
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');
process.env.PYTHON_SIDECAR_URL = 'http://127.0.0.1:9';

const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { getDatabase } = require('../db/database');
const attributionRepository = require('../repositories/attributionRepository');
const smartChapterRepository = require('../repositories/smartChapterRepository');
const embeddingService = require('../services/semantic/embeddingService');
const provenanceResolver = require('../services/semantic/provenanceResolver');
const lensEditService = require('../services/lens/lensEditService');
const anchors = require('../services/semantic/sentenceAnchors');

const DIM = embeddingService.getDimension();
const KEYS = ['heron', 'lantern', 'orchard', 'harbour'];
let calls = 0;
let failing = false;
let duringEmbed = null;
/** A text points at the keywords it holds; one without any points elsewhere, by its length. */
embeddingService.embedTexts = async (texts) => {
  calls += 1;
  if (failing) throw new Error('the model is not there');
  if (duringEmbed) duringEmbed();
  return texts.map((t) => {
    const v = new Array(DIM).fill(0);
    KEYS.forEach((k, i) => { if (t.toLowerCase().includes(k)) v[i] = 1; });
    if (v.every((x) => x === 0)) v[100 + t.length] = 1;
    return v;
  });
};

const db = getDatabase();
const BOOK = 'book-anchors-test';
const now = new Date().toISOString();
const SOURCE = [
  { id: 'blk-a', type: 'paragraph', text: 'The **heron** stood still. The lantern was lit by Thomas F. Gilman at dusk.' },
  { id: 'blk-b', type: 'paragraph', text: 'An orchard grew behind the wall. Nothing else happened that day.' },
];
const LENS = ['A heron waited. Gilman lit the lantern.', 'Behind the wall was an orchard. Taxes rose sharply everywhere.'];

function insert(table, row) {
  const cols = new Set(db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((c) => c.name));
  const keys = Object.keys(row).filter((k) => cols.has(k));
  db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map((k) => `@${k}`).join(',')})`).run(row);
}
const clear = () => {
  db.prepare('DELETE FROM paragraph_attributions WHERE smart_chapter_id LIKE ?').run('sc-anchors-%');
  db.prepare('DELETE FROM smart_chapter_versions WHERE book_id = ?').run(BOOK);
  for (const t of ['smart_chapters', 'semantic_chunks', 'chapters']) db.prepare(`DELETE FROM ${t} WHERE book_id = ?`).run(BOOK);
  db.prepare('DELETE FROM books WHERE id = ?').run(BOOK);
};
function seed() {
  clear();
  insert('books', { id: BOOK, title: 'Anchors', author: 'Test', created_at: now, updated_at: now, status: 'ready' });
  insert('chapters', {
    id: 'ch-anchors', book_id: BOOK, number: 1, title: 'One', content: SOURCE.map((b) => b.text).join('\n\n'),
    canonical_content: JSON.stringify(SOURCE), created_at: now, updated_at: now,
  });
  SOURCE.forEach((b, i) => insert('semantic_chunks', {
    id: `chunk-anchors-${i}`, book_id: BOOK, chapter_id: 'ch-anchors', sequence: i, text_content: b.text,
    canonical_json: JSON.stringify(b), content_hash: `anchors-${i}`, created_at: now, updated_at: now,
  }));
}
function seedLens(id, { linked = true } = {}) {
  insert('smart_chapters', {
    id, book_id: BOOK, title: id, sequence: 1, status: 'generated', content: LENS.join('\n\n'),
    planned_source_section_ids: JSON.stringify(['chunk-anchors-0', 'chunk-anchors-1']),
    metadata_json: JSON.stringify({ canonicalBlocks: LENS.map((text, i) => ({ id: `lb-${i}`, type: 'paragraph', text })) }),
    created_at: now, updated_at: now,
  });
  if (!linked) return;
  attributionRepository.createBatch(LENS.map((_, i) => ({
    id: `attr-${id}-${i}`, smart_chapter_id: id, paragraph_index: i, method: 'c_primary', confidence: 'high', grounded: true,
    segments: [{ sentence_start: 0, sentence_end: 1, chunk_id: `chunk-anchors-${i}`, chunk_ids: [`chunk-anchors-${i}`], confidence: 0.9 }],
    source_chunk_ids: [`chunk-anchors-${i}`], weights_json: { sentence_splitter_version: provenanceResolver.SENTENCE_SPLITTER_VERSION },
  })));
}
const served = (id) => provenanceResolver.getProvenance(id).paragraphs.map((p) => p.anchors);
const source = (id, text, passages = ['p']) => ({ id: passages[0], sentences: [{ chapterId: 'c', blockId: id, unit: id, start: 0, end: text.length, text }] });

async function main() {
  // T1
  assert.deepEqual(anchors.sentenceRuns(['It was Thomas F.', 'Gilman who came to the door.', 'He left again soon after.']), [[0, 1], [2, 2]]);
  assert.deepEqual(anchors.sentenceRuns(['It was a long and quiet day.', 'Yes.']), [[0, 1]]);
  const plain = 'The heron stood still. The lantern was lit by Thomas F. Gilman at dusk.';
  const found = anchors.sourceSentences(SOURCE[0], 'ch-anchors');
  assert.deepEqual(found.map((s) => plain.slice(s.start, s.end)), ['The heron stood still.', 'The lantern was lit by Thomas F. Gilman at dusk.']);
  assert.deepEqual(anchors.sourceSentences({ id: 'x', type: 'paragraph', text: '22 Algorithm for the heron . . . . . . . . 14' }, 'c'), []);
  assert.deepEqual(anchors.sourceSentences({ id: 'x', type: 'table', rows: [] }, 'c'), []);
  const list = anchors.sourceSentences({ id: 'l', type: 'list', items: ['A first long item here.', 'A second long item here.'] }, 'c');
  assert.deepEqual(list.map((s) => s.unit), ['l/0', 'l/1']);

  // T2
  const ask = async (text, passages, linked) => (await anchors.matchSentences([{ sentences: [text], passagesOf: () => linked }], passages))[0][0];
  const twins = [source('out', 'A heron is a bird.', ['p1']), source('in', 'A heron is a bird.', ['p2'])];
  assert.equal((await ask('The heron is a bird.', twins, ['p2'])).block_id, 'in');
  assert.equal((await ask('The orchard bloomed early.', [source('no', 'A heron is a bird.', ['p1']), source('yes', 'The orchard was in bloom.', ['p2'])], ['p1'])).block_id, 'yes', 'a far better sentence outside the links wins');
  assert.equal(await ask('Taxes rose sharply everywhere.', [source('no', 'A heron is a bird.')], ['p']), undefined);
  const close = [source('a', 'The harbour had 14 boats.', ['p']), source('b', 'The harbour had 96 boats.', ['p'])];
  assert.equal((await ask('The harbour held 96 of them.', close, ['p'])).block_id, 'b');
  assert.deepEqual(await anchors.matchSentences([{ sentences: ['A heron.'], passagesOf: () => [] }], twins), [[]], 'no links, no anchors');

  // T3
  seed();
  seedLens('sc-anchors-1');
  assert.deepEqual(served('sc-anchors-1'), [null, null], 'not looked for yet');
  assert.equal(await anchors.anchorChapter('sc-anchors-1'), 2);
  const [first, second] = served('sc-anchors-1');
  assert.deepEqual(first.map((a) => [a.sentence_start, a.block_id, plain.slice(a.start, a.end)]), [
    [0, 'blk-a', 'The heron stood still.'], [1, 'blk-a', 'The lantern was lit by Thomas F. Gilman at dusk.'],
  ]);
  assert.deepEqual(second.map((a) => [a.sentence_start, a.block_id]), [[0, 'blk-b']], 'the unmatched sentence has none');
  const before = calls;
  assert.equal(await anchors.anchorChapter('sc-anchors-1'), 0);
  assert.equal(calls, before);

  // T4
  seedLens('sc-anchors-2');
  duringEmbed = () => db.prepare('UPDATE smart_chapters SET content = ? WHERE id = ?').run('Other words.', 'sc-anchors-2');
  assert.equal(await anchors.anchorChapter('sc-anchors-2'), 0);
  duringEmbed = null;
  assert.deepEqual(served('sc-anchors-2'), [null, null]);

  // T5
  const blocks = smartChapterRepository.getById('sc-anchors-1').metadata.canonicalBlocks;
  lensEditService.saveBlocks('sc-anchors-1', { blocks: [blocks[1], { ...blocks[0], text: 'A heron waited for hours by the water.' }] });
  assert.deepEqual(served('sc-anchors-1'), [second, []]);
  const version = lensEditService.listVersions('sc-anchors-1')[0];
  lensEditService.restoreVersion('sc-anchors-1', version.id);
  assert.deepEqual(served('sc-anchors-1'), [first, second]);

  // T6
  const { app } = require('../server');
  const server = (app || require('../server')).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const post = async (id, body = {}) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/smart-chapters/${id}/sentence-links`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return [res.status, (await res.json()).state];
  };
  try {
    seedLens('sc-anchors-3');
    seedLens('sc-anchors-4', { linked: false });
    assert.deepEqual(await post('sc-anchors-1'), [200, 'ready']);
    assert.deepEqual(await post('sc-anchors-4'), [200, 'none']);
    assert.equal((await post('sc-anchors-gone'))[0], 404);
    failing = true;
    assert.deepEqual(await post('sc-anchors-3'), [202, 'running']);
    await anchors.whenSettled('sc-anchors-3');
    assert.deepEqual(await post('sc-anchors-3'), [200, 'failed']);
    failing = false;
    assert.deepEqual(await post('sc-anchors-3', { retry: true }), [202, 'running']);
    await anchors.whenSettled('sc-anchors-3');
    assert.deepEqual(await post('sc-anchors-3'), [200, 'ready']);
  } finally {
    server.close();
  }

  // T7
  const [made] = await anchors.anchorsForCheck([{ text: LENS[0], passagesOf: () => ['chunk-anchors-0'] }], ['chunk-anchors-0', 'chunk-anchors-1']);
  assert.deepEqual(made, { version: anchors.ANCHOR_VERSION, items: first });
  const check = async (id) => {
    seedLens(id, { linked: false });
    db.prepare('UPDATE smart_chapters SET content = ?, metadata_json = ? WHERE id = ?').run(LENS[0], '{}', id);
    await provenanceResolver.verifyRepresentation(id, { nlpClient: { rerankBatchMulti: async (inputs) => ({
      results: inputs.map((q) => ({ id: q.id, scores: q.candidates.map((c, i) => ({ id: c.id, score: i === 0 ? 0.9 : 0.1 })) })),
    }) } });
    return attributionRepository.getBySmartChapterId(id);
  };
  const chunkVector = embeddingService.embedChunk;
  embeddingService.embedChunk = async (c) => (await embeddingService.embedTexts([c.textContent]))[0];
  try {
    const [row] = await check('sc-anchors-5');
    assert.ok(row.segments.length > 0);
    assert.deepEqual(row.anchors.items.map((a) => a.block_id), ['blk-a', 'blk-a']);
    // The last embedding request of a check is the anchors': failing there costs nothing else.
    const texts = embeddingService.embedTexts;
    embeddingService.embedTexts = async (list) => {
      if (list.some((t) => t === 'The heron stood still.')) throw new Error('the model went away');
      return texts(list);
    };
    const [kept] = await check('sc-anchors-6');
    embeddingService.embedTexts = texts;
    assert.ok(kept.segments.length > 0, 'the links are saved');
    assert.equal(kept.anchors, null);
    assert.equal(anchors.anchorState('sc-anchors-6'), 'pending');
  } finally {
    embeddingService.embedChunk = chunkVector;
  }
  clear();

  // T8
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-anchors-'));
  try {
    const file = path.join(dir, 'old.db');
    await db.backup(file);
    const old = new Database(file);
    old.pragma('foreign_keys = OFF');
    old.exec('ALTER TABLE paragraph_attributions DROP COLUMN anchors_json');
    old.prepare(`INSERT INTO paragraph_attributions (id, smart_chapter_id, paragraph_index, segments_json, source_chunk_ids, weights_json, method, confidence, grounded, verified_at)
      VALUES ('old-row', 'gone', 0, '[]', '[]', '{}', 'c_primary', 'high', 1, ?)`).run(now);
    old.pragma('user_version = 9');
    old.close();
    const out = require('node:child_process').execFileSync(process.execPath, ['-e', `
      const db = require(${JSON.stringify(path.join(__dirname, '..', 'db', 'database'))}).getDatabase();
      console.log('RESULT ' + JSON.stringify([db.pragma('user_version', { simple: true }), db.prepare("SELECT anchors_json FROM paragraph_attributions WHERE id = 'old-row'").get()]));
    `], { env: { ...process.env, DB_PATH: file }, encoding: 'utf8' });
    assert.deepEqual(JSON.parse(out.split('RESULT ')[1]), [13, { anchors_json: null }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('sentence_anchors_test: all passed');
}

main().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
