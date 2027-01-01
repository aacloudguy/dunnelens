'use strict';
/**
 * GET /api/smart-chapters/:id/source-coverage (services/lens/sourceCoverage.js): the passages a Lens
 * chapter was made from and which of them it links to. Needs no sidecar and no model.
 *
 * S1 planned passages in reading order, linked or not, with their chapter and blocks; a link given
 *    only on a sentence counts; a linked passage outside the plan is listed, one that is gone is not
 * S2 a passage two short chapters share names both, each with its own blocks
 * S3 checked: false with no rows and with a paragraph missing; the reader's own words need no row
 * S4 404 for an unknown chapter
 */
const assert = require('node:assert/strict');
const http = require('node:http');

if (!process.env.DB_PATH) {
  console.error('Set DB_PATH to a test database.');
  process.exit(1);
}
const { getDatabase } = require('../db/database');
const bookRepository = require('../repositories/bookRepository');
const app = require('../server');

async function run() {
  console.log('=== source_coverage_test.js ===');
  const db = getDatabase();
  const now = new Date().toISOString();
  const run = `cov-${Date.now()}`;
  const bookId = `book-${run}`;
  const id = (name) => `${run}-${name}`;
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const get = (chapter) => fetch(`http://127.0.0.1:${server.address().port}/api/smart-chapters/${chapter}/source-coverage`);

  const insert = (table, row) => db.prepare(
    `INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map((k) => `@${k}`).join(', ')})`,
  ).run(row);
  const para = (block) => ({ id: block, type: 'paragraph', text: `Text of ${block}.` });
  const chapter = (name, number, blocks) => insert('chapters', {
    id: id(name), book_id: bookId, number, title: name, content: 'Text.', canonical_content: JSON.stringify(blocks.map(para)), created_at: now, updated_at: now,
  });
  const chunk = (name, chapterName, sequence, blocks) => insert('semantic_chunks', {
    id: id(name), book_id: bookId, chapter_id: id(chapterName), sequence, content_type: 'paragraph', text_content: 'Text.',
    canonical_json: JSON.stringify(blocks.length === 1 ? para(blocks[0]) : { type: 'composite', blocks: blocks.map(para) }), created_at: now, updated_at: now,
  });
  let sequence = 0;
  const lens = (name, planned, blocks) => insert('smart_chapters', {
    id: id(name), book_id: bookId, sequence: ++sequence, title: name, status: 'generated', content: 'Derived.',
    planned_source_section_ids: JSON.stringify(planned.map(id)), metadata_json: JSON.stringify({ canonicalBlocks: blocks }), created_at: now, updated_at: now,
  });
  const row = (name, paragraph, chunkIds, segments = []) => insert('paragraph_attributions', {
    id: id(`${name}-${paragraph}`), smart_chapter_id: id(name), paragraph_index: paragraph, segments_json: JSON.stringify(segments),
    source_chunk_ids: JSON.stringify(chunkIds.map(id)), weights_json: '{}', method: 'embedding', confidence: 'high', grounded: 1, verified_at: now,
  });
  const P = { type: 'paragraph', text: 'Derived.' };

  try {
    insert('books', { id: bookId, title: 'Coverage', author: 'Tester', description: '', content_type: 'novel', status: 'ready', created_at: now, updated_at: now });
    chapter('one', 1, ['blk-a', 'blk-b', 'blk-c']);
    chapter('two', 2, ['blk-d']);
    chapter('three', 3, ['blk-e', 'blk-f']);
    chunk('k1', 'one', 1, ['blk-a']);
    chunk('k2', 'one', 2, ['blk-b', 'blk-c']);
    chunk('k3', 'two', 3, ['blk-d', 'blk-e']); // shared by chapters two and three
    chunk('k4', 'three', 4, ['blk-f']);

    lens('main', ['k3', 'k1', 'k2', 'gone'], [{ type: 'heading', text: 'H' }, P, { ...P, origin: 'yours' }, P]);
    row('main', 0, ['k4']);
    row('main', 2, [], [{ sentence_start: 0, sentence_end: 0, chunk_id: id('k1'), confidence: 0.9 }]);
    const body = await (await get(id('main'))).json();
    assert.deepEqual(body.passages.map((p) => [p.id.slice(run.length + 1), p.planned, p.linked]), [
      ['k1', true, true], ['k2', true, false], ['k3', true, false], ['k4', false, true],
    ]);
    assert.deepEqual(body.passages[1].chapters, [{ id: id('one'), blockIds: ['blk-b', 'blk-c'] }]);
    assert.equal(body.available, true);
    console.log('  PASS S1 linked and unlinked passages');

    assert.deepEqual(body.passages[2].chapters, [{ id: id('two'), blockIds: ['blk-d'] }, { id: id('three'), blockIds: ['blk-e'] }]);
    console.log('  PASS S2 shared passage');

    assert.equal(body.checked, true);
    lens('unchecked', ['k1'], [P]);
    lens('partly', ['k1'], [P, P]);
    row('partly', 0, ['k1']);
    assert.equal((await (await get(id('unchecked'))).json()).checked, false);
    assert.equal((await (await get(id('partly'))).json()).checked, false);
    console.log('  PASS S3 unchecked chapters');

    assert.equal((await get(id('nothing'))).status, 404);
    console.log('  PASS S4 unknown chapter');
    console.log('ALL 4 source coverage checks PASS');
  } finally {
    server.close();
    db.prepare('DELETE FROM books WHERE id = ?').run(bookId);
  }
}

run().then(() => process.exit(0), (err) => {
  console.error(err);
  process.exit(1);
});
