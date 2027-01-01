'use strict';
/**
 * Where a passage copied from the original lands in the Lens Reading
 * (lensEditService.placeNearSource; setting placeQuotesNearSource; docs/LENS_EDITING_AND_ANNOTATIONS.md).
 *
 * Original: chapter 1 has six passages s1..s6, one chunk each (sequence 0..5).
 * Lens chapter: heading, P0 cites s2, P1 cites s4, heading "Later", P2 cites s5, and a closing
 * summary P3 citing s2..s5.
 *
 * Q1 a passage cited by P0 and the summary goes just below P0 (most specific), not at the end
 * Q2 a second quote of a later part of the same passage goes after the first; an earlier part before it
 * Q3 a passage nobody cites (s3) goes by its place: before P1
 * Q4 one before everything (s1) goes under the chapter's first heading
 * Q5 one that would open the "Later" section (between s4 and s5) goes before that heading
 * Q6 one after everything (s6) goes at the end
 * Q7 with the setting off it goes at the end; the setting is a boolean, on by default
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-quote-place-'));
process.env.SETTINGS_FILE_PATH = path.join(tmp, 'settings.json');

const { getDatabase } = require('../db/database');
const settingsService = require('../services/settings/settingsService');
const lensEditService = require('../services/lens/lensEditService');
const attributionRepository = require('../repositories/attributionRepository');

const stamp = Date.now();
const bookId = `test-quoteplace-${stamp}`;
const ch = `${bookId}-ch`;
const SRC = [
  'First the travellers gathered at the inn by the river and argued about the road ahead of them.',
  'The road north was flooded, so the guide proposed the long way round through the hill villages.',
  'In the hill villages the bread was black and the welcome was warm, whatever the weather did.',
  'On the fourth day the pass opened, and they could see the sea for the very first time at last.',
  'The port town was loud with gulls and carts, and the travellers lost one another in the crowd.',
  'Years later each of them told the story differently, and none of them told it quite truthfully.',
];

let sc = null;
let n = 0;

function seedChapter() {
  const db = getDatabase();
  const now = new Date().toISOString();
  n += 1;
  sc = `${bookId}-sc${n}`;
  const blocks = [
    { id: 'h0', type: 'heading', level: 2, text: 'The Road' },
    { id: 'p0', type: 'paragraph', text: 'They chose the long way round.' },
    { id: 'p1', type: 'paragraph', text: 'The pass opened on day four.' },
    { id: 'h1', type: 'heading', level: 3, text: 'Later' },
    { id: 'p2', type: 'paragraph', text: 'The port swallowed them.' },
    { id: 'p3', type: 'paragraph', text: 'In short, a long and divided journey.' },
  ];
  db.prepare(
    `INSERT INTO smart_chapters (id, book_id, sequence, title, status, planned_source_section_ids, content, metadata_json, created_at, updated_at)
     VALUES (?, ?, ?, 'One', 'generated', '[]', '', ?, ?, ?)`,
  ).run(sc, bookId, n, JSON.stringify({ canonicalBlocks: blocks }), now, now);
  const chk = (i) => `${bookId}-chk${i}`;
  const attr = (i, chunks) => ({
    id: `attr-${sc}-${i}`, smart_chapter_id: sc, paragraph_index: i,
    segments: [], source_chunk_ids: chunks, weights: {}, method: 'consensus', confidence: 'high', grounded: true,
  });
  attributionRepository.createBatch([
    attr(0, [chk(2)]), attr(1, [chk(4)]), attr(2, [chk(5)]), attr(3, [chk(2), chk(3), chk(4), chk(5)]),
  ]);
}

function seedBook() {
  const db = getDatabase();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO books (id, title, author, description, cover_path, content_type, status, created_at, updated_at, original_filename)
     VALUES (?, 'Placement Test', 'A. Writer', '', NULL, 'novel', 'active', ?, ?, 'x.md')`,
  ).run(bookId, now, now);
  const sourceBlocks = SRC.map((text, i) => ({ id: `blk-s${i + 1}`, type: 'paragraph', text }));
  db.prepare(
    `INSERT INTO chapters (id, book_id, number, title, content, word_count, created_at, updated_at)
     VALUES (?, ?, 1, 'One', ?, 100, ?, ?)`,
  ).run(ch, bookId, SRC.join('\n\n'), now, now);
  db.prepare('UPDATE chapters SET canonical_content = ? WHERE id = ?').run(JSON.stringify(sourceBlocks), ch);
  sourceBlocks.forEach((b, i) => {
    db.prepare(
      `INSERT INTO semantic_chunks (id, book_id, chapter_id, sequence, text_content, canonical_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(`${bookId}-chk${i + 1}`, bookId, ch, i, b.text, JSON.stringify(b), now, now);
  });
}

/** Quotes s<k> (or part of it) and returns the block ids in order, the new one as 'Q'. */
function quote(k, text) {
  const { smartChapter, blockId } = lensEditService.quoteFromSource(sc, { sourceChapterId: ch, blockId: `blk-s${k}`, text });
  return smartChapter.metadata.canonicalBlocks.map((b) => (b.id === blockId ? 'Q' : b.origin === 'quoted' ? `q${b.source.blockId.slice(-1)}` : b.id));
}

function cleanup() {
  const db = getDatabase();
  db.prepare('DELETE FROM paragraph_attributions WHERE smart_chapter_id LIKE ?').run(`${bookId}-%`);
  db.prepare('DELETE FROM smart_chapter_versions WHERE book_id = ?').run(bookId);
  db.prepare('DELETE FROM smart_chapters WHERE book_id = ?').run(bookId);
  db.prepare('DELETE FROM semantic_chunks WHERE book_id = ?').run(bookId);
  db.prepare('DELETE FROM chapters WHERE book_id = ?').run(bookId);
  db.prepare('DELETE FROM books WHERE id = ?').run(bookId);
  fs.rmSync(tmp, { recursive: true, force: true });
}

let passed = 0;
function t(name, fn) {
  fn();
  passed += 1;
  console.log(`  PASS ${name}`);
}

async function run() {
  console.log('=== quote_placement_test.js ===');
  settingsService.init();
  try {
    seedBook();

    seedChapter();
    t('Q1 most specific paragraph, not the closing summary', () => {
      assert.deepEqual(quote(2), ['h0', 'p0', 'Q', 'p1', 'h1', 'p2', 'p3']);
    });
    t('Q2 quotes below one paragraph keep source order', () => {
      // Same block: a part quoted later still sorts by block, so it goes after the first quote.
      assert.deepEqual(quote(2, 'the guide proposed the long way round'), ['h0', 'p0', 'q2', 'Q', 'p1', 'h1', 'p2', 'p3']);
    });

    seedChapter();
    t('Q3 an uncited passage goes by its place in the original', () => {
      assert.deepEqual(quote(3), ['h0', 'p0', 'Q', 'p1', 'h1', 'p2', 'p3']);
    });
    t('Q4 before everything: under the first heading', () => {
      assert.deepEqual(quote(1), ['h0', 'Q', 'p0', 'q3', 'p1', 'h1', 'p2', 'p3']);
    });
    t('Q6 after everything: at the end', () => {
      const out = quote(6);
      assert.equal(out[out.length - 1], 'Q');
    });

    seedChapter();
    t('Q5 before the heading of the section it precedes', () => {
      // Drop P1's citation so s4 is uncited: it then sorts between s3 (P0's range) and s5 ("Later").
      const db = getDatabase();
      db.prepare('UPDATE paragraph_attributions SET source_chunk_ids = ? WHERE smart_chapter_id = ? AND paragraph_index = 1')
        .run(JSON.stringify([]), sc);
      db.prepare('UPDATE paragraph_attributions SET source_chunk_ids = ? WHERE smart_chapter_id = ? AND paragraph_index = 3')
        .run(JSON.stringify([`${bookId}-chk5`]), sc);
      assert.deepEqual(quote(4), ['h0', 'p0', 'p1', 'Q', 'h1', 'p2', 'p3']);
    });

    seedChapter();
    t('Q7 setting off: at the end; boolean only; on by default', () => {
      assert.equal(settingsService.get().placeQuotesNearSource, true);
      assert.throws(() => settingsService.update({ placeQuotesNearSource: 'yes' }), /placeQuotesNearSource must be a boolean/);
      settingsService.update({ placeQuotesNearSource: false });
      const out = quote(2);
      assert.equal(out[out.length - 1], 'Q');
      settingsService.update({ placeQuotesNearSource: true });
    });

    console.log(`quote_placement_test: ${passed} passed`);
  } finally {
    await settingsService.writePromise;
    cleanup();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
