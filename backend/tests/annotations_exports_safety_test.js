'use strict';
/**
 * Annotations and exports keep to what the Reader shows (session 44 review, chunk 6).
 *
 * T1 the two copies of the sentence mend (frontend/src/lib/sentenceMend.ts, backend/utils/sentenceMend.js) agree
 * T2 a paragraph whose link or emphasis the splitter cut: the annotation unit and the export
 *    sentences are the Reader's mended text, so a highlight on it stays anchored
 * T3 a highlight whose words are gone does not jump into another word ("art" in "start"); one
 *    made inside a word may still be found inside a word
 * T4 changing words with a bad colour saves nothing (no half-save)
 * T5 exports show \$ as $ in text; mathematics and code keep it
 * T6 the file exports do not fetch each source chunk; a bundle still does
 * T7 a bundle's file name never starts with a dot
 */

const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { getDatabase } = require('../db/database');
const mend = require('../utils/sentenceMend');
const { unitsOf, resolveAnnotations } = require('../services/annotations/anchor');
const annotationService = require('../services/annotations/annotationService');
const annotationRepository = require('../repositories/annotationRepository');
const { inlineSpans, lensSentences } = require('../services/export/lensModel');
const { collectSnapshots, buildBundle } = require('../services/export/bundleService');

const stamp = Date.now();
const bookId = `test-ann-exp-${stamp}`;
const scId = `${bookId}-sc1`;

const SPLIT = [
  'See [Rayner et al.',
  '(2016)](https://example.com/r) identify it.',
  '**Keith Rayner, Elizabeth R.',
  'Schotter** wrote this.',
  'A ![figure.',
  'Two](fig.png) here and `code` stays.',
];

async function run() {
  console.log('=== annotations_exports_safety_test.js ===');

  console.log('T1: the two sentence mends agree');
  const front = await import(pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'src', 'lib', 'sentenceMend.ts')).href);
  const cases = [
    SPLIT,
    ['Plain one.', 'Plain two.'],
    ['*Open here.', 'Still open.', 'Closed* now.'],
    ['Maths $a*b$ and *x.', 'y* done.'],
    ['A [link](https://example.com/ok) whole.', 'Next.'],
    ['~~struck.', 'out~~ here.'],
    [],
  ];
  for (const c of cases) {
    assert.deepEqual(mend.mendSplitMarkdownLinks(c), front.mendSplitMarkdownLinks(c), JSON.stringify(c));
    assert.deepEqual(mend.mendSplitEmphasis(c), front.mendSplitEmphasis(c), JSON.stringify(c));
    assert.deepEqual(mend.mendSentences(c), front.mendSplitEmphasis(front.mendSplitMarkdownLinks(c)), JSON.stringify(c));
  }
  console.log('  PASS');

  console.log('T2: split links and emphasis read as the Reader shows them');
  const block = { id: 'p1', type: 'paragraph', text: SPLIT.join(' '), sentences: SPLIT.map((text) => ({ text })) };
  const [unit] = unitsOf([block]);
  const readerText = 'See Rayner et al. (2016) identify it. Keith Rayner, Elizabeth R. Schotter wrote this. A  here and code stays.';
  assert.equal(unit.text, readerText);
  const sentences = lensSentences(block);
  assert.equal(sentences.length, SPLIT.length, 'the sentence count never changes');
  assert.equal(sentences[1], '[(2016)](https://example.com/r) identify it.');
  assert.equal(sentences[3], '**Schotter** wrote this.');
  const words = 'Rayner et al. (2016) identify';
  const at = readerText.indexOf(words);
  const chapter = { id: 'c1', metadata: { canonicalBlocks: [block] } };
  const [made] = resolveAnnotations(
    [{ id: 'a', smartChapterId: 'c1', ranges: [{ blockId: 'p1', start: at, end: at + words.length, text: words }], prefix: 'See ', suffix: ' it.' }],
    () => chapter,
    [chapter],
  );
  assert.equal(made.status, 'anchored');
  console.log('  PASS');

  console.log('T3: words are not found inside other words');
  const ch = (text) => ({ id: 'c1', metadata: { canonicalBlocks: [{ id: 'p1', type: 'paragraph', text, sentences: [{ text }] }] } });
  const ann = { id: 'b', smartChapterId: 'c1', ranges: [{ blockId: 'p1', start: 4, end: 7, text: 'art' }], prefix: 'The ', suffix: ' of war.' };
  let now = ch('We start now and part ways.');
  let [r] = resolveAnnotations([ann], () => now, [now]);
  assert.equal(r.status, 'orphaned', `inside a word: ${JSON.stringify(r.ranges)}`);
  now = ch('We start now; the art remains.');
  [r] = resolveAnnotations([ann], () => now, [now]);
  assert.equal(r.status, 'moved');
  assert.equal(now.metadata.canonicalBlocks[0].text.slice(r.ranges[0].start, r.ranges[0].end), 'art');
  assert.equal(r.ranges[0].start, 'We start now; the '.length);
  // Made inside a word ("Snap: exact"): its context says so, and it may be found inside one again.
  const inside = { id: 'c', smartChapterId: 'c1', ranges: [{ blockId: 'p1', start: 6, end: 9, text: 'art' }], prefix: 'We st', suffix: ' now' };
  now = ch('Now we start now.');
  [r] = resolveAnnotations([inside], () => now, [now]);
  assert.equal(r.status, 'moved');
  assert.equal(r.ranges[0].start, 'Now we st'.length);
  // Unspaced scripts have no word edges to keep.
  const cjk = { id: 'd', smartChapterId: 'c1', ranges: [{ blockId: 'p1', start: 0, end: 2, text: '東京' }], prefix: '', suffix: '' };
  now = ch('私は東京に行く。');
  [r] = resolveAnnotations([cjk], () => now, [now]);
  assert.equal(r.status, 'moved');
  console.log('  PASS');

  console.log('T4: a bad colour saves no new words');
  const db = getDatabase();
  const t = new Date().toISOString();
  db.prepare(
    `INSERT INTO books (id, title, author, description, cover_path, content_type, status, created_at, updated_at, original_filename)
     VALUES (?, 'Ann Exp Test', 'A. Writer', '', NULL, 'novel', 'active', ?, ?, 'x.md')`,
  ).run(bookId, t, t);
  const P = 'Fog held the boats. The men waited on the steps.';
  db.prepare(
    `INSERT INTO smart_chapters (id, book_id, sequence, title, status, planned_source_section_ids, content, metadata_json, created_at, updated_at)
     VALUES (?, ?, 1, 'One', 'generated', '[]', ?, ?, ?, ?)`,
  ).run(scId, bookId, P, JSON.stringify({ canonicalBlocks: [{ id: 'lp-a', type: 'paragraph', text: P }] }), t, t);
  try {
    const rg = (text) => ({ blockId: 'lp-a', start: P.indexOf(text), end: P.indexOf(text) + text.length, text });
    const a = annotationService.create({ bookId, smartChapterId: scId, ranges: [rg('Fog held')], colour: 'green' });
    assert.throws(
      () => annotationService.update(a.id, { ranges: [rg('The men waited')], colour: 'tartan' }),
      (e) => e.status === 400,
    );
    const after = annotationRepository.getById(a.id);
    assert.equal(after.ranges[0].text, 'Fog held', 'the words are unchanged');
    assert.equal(after.colour, 'green');
    const ok = annotationService.update(a.id, { ranges: [rg('The men waited')], colour: 'blue' });
    assert.equal(ok.ranges[0].text, 'The men waited');
    assert.equal(ok.colour, 'blue');
  } finally {
    db.prepare('DELETE FROM annotations WHERE book_id = ?').run(bookId);
    db.prepare('DELETE FROM smart_chapters WHERE book_id = ?').run(bookId);
    db.prepare('DELETE FROM book_lifecycle WHERE book_id = ?').run(bookId);
    db.prepare('DELETE FROM books WHERE id = ?').run(bookId);
  }
  console.log('  PASS');

  console.log('T5: escaped dollars in exports');
  const spans = inlineSpans('It costs \\$5, `a\\$b`, $x$ and **\\$9**.');
  assert.deepEqual(spans.map((s) => s.text), ['It costs $5, ', 'a\\$b', ', ', '$x$', ' and ', '$9', '.']);
  console.log('  PASS');

  console.log('T6: file exports leave out the per-chunk snapshots');
  const api = {
    '/api/books/bk': { book: { id: 'bk', title: '.hidden' } },
    '/api/smart-chapters/book/bk': { smartChapters: [{ id: 's1' }] },
    '/api/smart-chapters/s1': { smartChapter: { id: 's1' } },
    '/api/smart-chapters/s1/provenance?expand=chunks': { paragraphs: [{ chunk_id: 'k1', segments: [{ chunk_ids: ['k2'] }] }] },
    '/api/chunks/k1': { id: 'k1' },
    '/api/chunks/k2': { id: 'k2' },
  };
  const asked = [];
  const get = async (p) => {
    asked.push(p);
    return api[p] ? { status: 200, body: api[p] } : { status: 404, body: null };
  };
  await collectSnapshots({ bookId: 'bk', get, chunks: false });
  assert.ok(!asked.some((p) => p.startsWith('/api/chunks/')), asked.join());
  asked.length = 0;
  await collectSnapshots({ bookId: 'bk', get });
  assert.deepEqual(asked.filter((p) => p.startsWith('/api/chunks/')).sort(), ['/api/chunks/k1', '/api/chunks/k2']);
  console.log('  PASS');

  console.log('T7: bundle names never start with a dot');
  const { fileName } = await buildBundle({ bookId: 'bk', get });
  assert.equal(fileName, 'hidden.dunnelens');
  api['/api/books/bk'].book.title = '..';
  assert.equal((await buildBundle({ bookId: 'bk', get })).fileName, 'Book.dunnelens');
  console.log('  PASS');

  console.log('All annotation and export safety tests passed.');
}

run().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
