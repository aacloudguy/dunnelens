'use strict';
/**
 * Every piece of a source text reaches a semantic chunk, so the Lens Reading can be written
 * from it. A short piece of prose between two tables or lists (a heading, a lead-in, a
 * caption) used to be dropped: 42 pieces, about 1,300 words, over the four sample books.
 *
 * The chunk also says where each piece is from, because source links use it: short pieces stay
 * in their own chapter, and a joined chunk lists the source blocks of everything in it. (A
 * piece joined forward used to lose its block, and the last lines of a chapter could be filed
 * under the next one, so a link opened the wrong chapter or highlighted the wrong paragraph.)
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ingestionService = require('../services/ingestion/ingestionService');
const preprocessor = require('../services/semantic/preprocessor');
const semanticChunker = require('../services/semantic/semanticChunker');
const { getDatabase } = require('../db/database');
const bookRepository = require('../repositories/bookRepository');
const chapterRepository = require('../repositories/chapterRepository');
const semanticChunkRepository = require('../repositories/semanticChunkRepository');
const { chaptersOfChunk, firstLineOf } = require('../services/semantic/chunkChapters');
const { countWords } = require('../utils/wordCount');

if (!process.env.DB_PATH) {
  console.error('Set DB_PATH to a test database.');
  process.exit(1);
}

const SAMPLES = path.join(__dirname, '../../frontend/public/samples/md');
const words = (n, w) => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ');

let nextBlock = 1;
function unit(contentType, textContent, sectionHeading, chapterId = 'ch-1', structuralRole = 'chapter') {
  return {
    structuralRole,
    bookId: 'book-test', chapterId, sectionHeading, contentType, textContent,
    canonicalBlock: { id: `blk-${nextBlock++}`, type: contentType, text: textContent }, sourceReference: 'test',
  };
}
const blockIds = (c) => (c.canonicalBlock.blocks || [c.canonicalBlock]).map((b) => b.id);
const chunkOf = (chunks, text) => chunks.find((c) => c.textContent.includes(text));

(async () => {
  // T1: a short piece joins the table or list of its own section, in reading order.
  {
    const tableA = words(90, 'alpha');
    const listB = words(90, 'beta');
    const after = semanticChunker.chunkPreprocessedUnits([
      unit('table', tableA, 'A'), unit('paragraph', 'Caption of table A.', 'A'), unit('list', listB, 'B'),
    ]);
    assert.strictEqual(after.length, 2);
    assert.strictEqual(after[0].textContent, `${tableA}\n\nCaption of table A.`);
    assert.strictEqual(after[0].contentType, 'table');

    const before = semanticChunker.chunkPreprocessedUnits([
      unit('table', tableA, 'A'), unit('heading', 'B', 'B'), unit('paragraph', 'Lead-in to list B:', 'B'), unit('list', listB, 'B'),
    ]);
    assert.strictEqual(before.length, 2);
    assert.strictEqual(before[1].textContent, `[Section: B]\n\nLead-in to list B:\n\n${listB}`);
    console.log('  ✓ T1 a caption joins the table before it, a lead-in the list after it');
  }

  // T2: it stays in its own chapter.
  {
    const chunks = semanticChunker.chunkPreprocessedUnits([
      unit('list', words(90, 'one'), 'A', 'ch-1'), unit('paragraph', 'Last line of chapter one.', 'Z', 'ch-1'),
      unit('list', words(90, 'two'), 'B', 'ch-2'),
    ]);
    assert.strictEqual(chunkOf(chunks, 'Last line of chapter one.').chapterId, 'ch-1');
    console.log('  ✓ T2 a short last line stays in its chapter');
  }

  // T3: a neighbour that has no room is passed over.
  {
    const big = words(1135, 'big'); // just under the 8,000 character limit
    assert.ok(big.length < 8000 && big.length + 60 > 8000, `fixture is ${big.length} characters`);
    const line = 'This short line would push the big list over the limit, so not there.';
    const chunks = semanticChunker.chunkPreprocessedUnits([
      unit('list', big, 'A'), unit('paragraph', line, 'A'), unit('list', words(90, 'small'), 'B'),
    ]);
    assert.strictEqual(chunks.length, 2);
    assert.ok(chunks[1].textContent.startsWith(line));
    console.log('  ✓ T3 a full neighbour is passed over');
  }

  // T3b: prose at a chapter's end stays in its chapter, and the joined chunk lists all blocks.
  {
    const units = [
      unit('paragraph', words(90, 'body'), 'A', 'ch-1'), unit('paragraph', 'The last line of chapter one.', 'A2', 'ch-1'),
      unit('heading', 'Two', 'Two', 'ch-2'), unit('paragraph', words(90, 'next'), 'Two', 'ch-2'),
      unit('paragraph', 'A short aside.', 'Two-b', 'ch-2'), unit('paragraph', words(90, 'more'), 'Two-c', 'ch-2'),
    ];
    const ids = units.map((u) => u.canonicalBlock.id);
    const chunks = semanticChunker.chunkPreprocessedUnits(units);
    assert.strictEqual(chunkOf(chunks, 'The last line of chapter one.').chapterId, 'ch-1');
    assert.deepStrictEqual(chunks.map(blockIds), [ids.slice(0, 2), ids.slice(2, 4), ids.slice(4, 6)]);
    console.log('  ✓ T3b a chapter keeps its last line; a joined chunk lists the blocks of both');
  }

  // T3c: a chapter too short for a chunk of its own shares one, filed under the longer chapter,
  // and body text does not slide into an appendix, where it would not be compressed.
  {
    const chunks = semanticChunker.chunkPreprocessedUnits([
      unit('paragraph', words(60, 'long'), 'P1', 'ch-1'), unit('paragraph', words(20, 'brief'), 'P2', 'ch-2'),
      unit('paragraph', words(90, 'extra'), 'App', 'ch-3', 'appendix'),
    ]);
    assert.strictEqual(chunks.length, 2);
    assert.strictEqual(chunks[0].chapterId, 'ch-1');
    assert.ok(chunks[0].textContent.includes('brief19'));
    assert.strictEqual(blockIds(chunks[0]).length, 2);
    assert.ok(!chunks[1].textContent.includes('brief'));
    console.log('  ✓ T3c a very short chapter shares a chunk with body text, not with the appendix');
  }

  // T3d: the shared chunk is found from a block of either chapter (quoting the original text).
  {
    const db = getDatabase();
    const bookId = `book-chunk-test-${Date.now()}`;
    const chapterIds = [`${bookId}-1`, `${bookId}-2`];
    bookRepository.create({ id: bookId, title: 'Two short poems', author: 'Test' });
    chapterIds.forEach((id, i) => chapterRepository.create({ id, book_id: bookId, number: i + 1, title: `Poem ${i + 1}`, content: 'x' }));
    const units = [
      unit('paragraph', words(50, 'one'), 'P1', chapterIds[0]), unit('paragraph', words(40, 'two'), 'P2', chapterIds[1]),
    ].map((u) => ({ ...u, bookId }));
    semanticChunkRepository.insertBatch(semanticChunker.chunkPreprocessedUnits(units));
    const found = units.map((u) => semanticChunkRepository.findByBlockId(bookId, u.canonicalBlock.id));
    assert.ok(found[0] && found[1] && found[0].id === found[1].id);
    assert.strictEqual(semanticChunkRepository.findByBlockId(bookId, 'blk-none'), null);
    db.prepare('DELETE FROM books WHERE id = ?').run(bookId);
    console.log('  ✓ T3d a shared chunk is found from a block of either chapter');
  }

  // T3e: a shared chunk names every chapter it covers, so a source link can open the right poem.
  {
    const db = getDatabase();
    const bookId = `book-chunk-chapters-${Date.now()}`;
    const id = (n) => `${bookId}-${n}`;
    bookRepository.create({ id: bookId, title: 'Three short poems', author: 'Test' });
    const poems = [
      ['To You', [{ id: `${bookId}-b1`, type: 'heading', text: 'To You' }, { id: `${bookId}-b2`, type: 'paragraph', text: words(40, 'you') }]],
      ['Chapter 2', [{ id: `${bookId}-b3`, type: 'paragraph', text: `42\nA call in the midst of the crowd,\n${words(45, 'call')}` }]],
      ['Long One', [{ id: `${bookId}-b4`, type: 'heading', text: 'Long One' }, { id: `${bookId}-b5`, type: 'paragraph', text: words(120, 'long') }]],
    ];
    poems.forEach(([title, blocks], i) => chapterRepository.create({
      id: id(i + 1), book_id: bookId, number: i + 1, title, content: 'x', canonicalBlocks: blocks,
    }));
    const units = poems.flatMap(([title, blocks], i) => blocks.map((b) => ({
      ...unit(b.type, b.text, title, id(i + 1)), bookId, canonicalBlock: b,
    })));
    semanticChunkRepository.insertBatch(semanticChunker.chunkPreprocessedUnits(units));
    const stored = semanticChunkRepository.getByBookId(bookId);
    const shared = stored.find((c) => c.textContent.includes('you1 '));
    assert.ok(shared.textContent.includes('A call in the midst'), 'the two short poems share a chunk');
    assert.deepStrictEqual(chaptersOfChunk(shared), [
      { id: id(1), title: 'To You', firstLine: `${words(40, 'you').slice(0, 90).trimEnd()}…`, blockIds: [`${bookId}-b1`, `${bookId}-b2`] },
      { id: id(2), title: null, firstLine: 'A call in the midst of the crowd,', blockIds: [`${bookId}-b3`] },
    ], 'reading order, a title where there is one, and the first line without its number');
    // Named by its first line (an import since session 63, or schema v9): still "First line:".
    db.prepare('UPDATE chapters SET title = ? WHERE id = ?').run('A call in the midst of the crowd,', id(2));
    assert.deepStrictEqual(chaptersOfChunk(shared)[1], { id: id(2), title: null, firstLine: 'A call in the midst of the crowd,', blockIds: [`${bookId}-b3`] });
    assert.strictEqual(chaptersOfChunk(stored.find((c) => c.textContent.includes('long1 '))), null, 'a chunk of one chapter lists none');
    // A block the chapters no longer have is passed over; without block ids there is nothing to list.
    assert.strictEqual(chaptersOfChunk({ ...shared, canonicalBlock: { blocks: [{ id: `${bookId}-b1` }, { id: 'gone' }] } }), null);
    assert.strictEqual(chaptersOfChunk({ ...shared, canonicalBlock: null }), null);
    assert.strictEqual(firstLineOf([{ type: 'paragraph', text: 'XIV.' }, { type: 'list', items: [{ text: 'An item' }] }]), 'An item');
    db.prepare('DELETE FROM books WHERE id = ?').run(bookId);
    console.log('  ✓ T3e a shared chunk names each of its chapters, by title or first line');
  }

  // T4: a divider line never reaches the model as JSON.
  {
    const units = preprocessor.preprocessBlocks([
      { type: 'paragraph', text: 'Before.' }, { id: 'blk-2', type: 'separator' }, { type: 'paragraph', text: 'After.' },
    ], { bookId: 'book-test', chapterId: 'ch-1' });
    assert.deepStrictEqual(units.map((u) => u.textContent), ['Before.', 'After.']);
    console.log('  ✓ T4 divider lines are skipped');
  }

  // T5: the sample books, whole: nothing lost, and no chunk too short to synthesize from.
  for (const file of fs.readdirSync(SAMPLES).filter((f) => f.endsWith('.md'))) {
    const res = await ingestionService.ingest({
      originalFilename: file, fileBuffer: fs.readFileSync(path.join(SAMPLES, file)), title: file,
    });
    const units = res.chapters.flatMap((ch, i) => preprocessor.preprocessChapter(
      { ...ch, id: `ch-${i + 1}`, canonical_content: ch.canonicalBlocks }, { id: 'book-test', title: file }
    ));
    const chunks = semanticChunker.chunkPreprocessedUnits(units);
    const flat = (t) => t.replace(/\s+/g, ' ');
    // Every block is listed by a chunk of its own chapter.
    const chapterOfBlock = new Map();
    for (const c of chunks) for (const id of blockIds(c)) chapterOfBlock.set(id, c.chapterId);
    const misfiled = units.filter((u) => chapterOfBlock.get(u.canonicalBlock.id) !== u.chapterId);
    assert.deepStrictEqual(misfiled.map((u) => u.textContent.slice(0, 80)), [], `${file}: block missing or under another chapter`);
    const all = flat(chunks.map((c) => c.textContent).join('\n\n'));
    const lost = units.filter((u) => !all.includes(flat(u.textContent)));
    assert.deepStrictEqual(lost.map((u) => u.textContent.slice(0, 80)), [], `${file}: text lost in chunking`);
    assert.deepStrictEqual(chunks.filter((c) => countWords(c.textContent) < 75).map((c) => c.textContent), [], `${file}: chunk under 75 words`);
    assert.ok(!all.includes('"type":"separator"'), `${file}: block JSON in a chunk`);
    console.log(`  ✓ T5 ${file}: ${units.length} blocks, all in ${chunks.length} chunks`);
  }
  console.log('chunk_no_lost_text_test passed');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
