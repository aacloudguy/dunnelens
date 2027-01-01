'use strict';
/**
 * The two copies of the annotation plain text agree, and the Reader's range logic is right
 * (chunk 4b): frontend/src/lib/{inlineLeaves,annotationRanges}.ts, loaded through Node's type
 * stripping, against backend/services/annotations/anchor.js.
 *
 * T1 plainOf: the Reader's copy and the backend's agree on markup, links, figures, mathematics,
 *    escaped dollars, emphasis around mathematics
 * T2 a paragraph unit: sentences joined by one space; sentence starts; mathematics as atoms
 * T3 snapping: exact, words, sentence, paragraph; never cutting mathematics; trimming
 * T4 cutting leaves at highlight edges; mathematics whole; nested highlights in draw order
 * T5 resolving a range locally: at its offsets, else the nearest occurrence, else none
 */

const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const anchor = require('../services/annotations/anchor');

const lib = (name) => pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'src', 'lib', name)).href;

async function run() {
  console.log('=== annotation_ranges_test.js ===');
  const leaves = await import(lib('inlineLeaves.ts'));
  const ranges = await import(lib('annotationRanges.ts'));

  console.log('T1: the two plain texts agree');
  const samples = [
    'Plain words only.',
    'A **bold** and *em* and ***both*** `code` ~~gone~~.',
    'Nested *outer **inner** outer* text.',
    'See [the site](https://example.com) and [a file](chapter2.xhtml) and ![a cat](cat.png).',
    'Mail [me](mailto:someone@example.com) or [](https://example.com/x).',
    'It costs \\$5 and $x^2$ is **$y$** maths, and $5 and $10 stay text.',
    'Display $$\\int_0^1 f$$ and \\(a+b\\) inline.',
    'A [link with $m$ maths](https://example.com/m) here.',
    'Odd ** markers * left alone.',
    '',
  ];
  for (const t of samples) assert.equal(leaves.plainOf(t), anchor.plainOf(t), JSON.stringify(t));
  console.log('  PASS');

  console.log('T2: paragraph units');
  const unit = ranges.unitModel('p', ['First $x$ one.', 'Second **two**.']);
  assert.equal(unit.plain, 'First $x$ one. Second two.');
  assert.deepEqual(unit.sentenceStarts, [0, 15]);
  assert.deepEqual(unit.atoms, [[6, 9]]);
  const [backendUnit] = anchor.unitsOf([{ id: 'p', type: 'paragraph', text: 'x', sentences: [{ text: 'First $x$ one.' }, { text: 'Second **two**.' }] }]);
  assert.equal(backendUnit.text, unit.plain);
  console.log('  PASS');

  console.log('T3: snapping');
  const u = ranges.unitModel('p', ['The quick brown fox.', 'It jumped over $a+b$ twice.']);
  const at = (s) => u.plain.indexOf(s);
  const show = (r) => (r ? u.plain.slice(r[0], r[1]) : null);
  assert.equal(show(ranges.snapRange(u, at('uick'), at('uick') + 6, 'exact')), 'uick b');
  assert.equal(show(ranges.snapRange(u, at('uick'), at('uick') + 6, 'words')), 'quick brown');
  assert.equal(show(ranges.snapRange(u, at('quick'), at('quick') + 2, 'sentence')), 'The quick brown fox.');
  assert.equal(show(ranges.snapRange(u, at('jumped'), at('jumped') + 2, 'sentence')), 'It jumped over $a+b$ twice.');
  assert.equal(show(ranges.snapRange(u, at('fox'), at('jumped') + 1, 'sentence')), u.plain);
  assert.equal(show(ranges.snapRange(u, 5, 6, 'paragraph')), u.plain);
  assert.equal(show(ranges.snapRange(u, at('a+b'), at('a+b') + 1, 'exact')), '$a+b$');
  assert.equal(show(ranges.snapRange(u, at('over') + 3, at('b$') + 1, 'exact')), 'r $a+b$');
  assert.equal(show(ranges.snapRange(u, at(' brown'), at(' brown') + 7, 'exact')), 'brown');
  assert.equal(ranges.snapRange(u, at(' brown'), at(' brown') + 1, 'exact'), null);
  console.log('  PASS');

  console.log('T4: cutting leaves');
  const hl = (annId, start, end, order) => ({ annId, start, end, colour: 'yellow', font: 'reading', hasNote: false, order });
  const text = 'Go **far** and $y$ back.';
  const lv = leaves.inlineLeaves(text);
  let out = ranges.splitLeaves(lv, 10, [hl('a', 13, 16, 0)]); // 'far'
  assert.equal(out.end, 10 + leaves.plainOf(text).length);
  assert.deepEqual(out.pieces.map((p) => [p.text, p.hls.map((h) => h.annId).join()]), [
    ['Go ', ''], ['far', 'a'], [' and ', ''], ['y', ''], [' back.', ''],
  ]);
  out = ranges.splitLeaves(lv, 0, [hl('m', 12, 13, 0)]);
  assert.deepEqual(out.pieces.filter((p) => p.leaf.kind === 'math').map((p) => p.hls.length), [1], 'mathematics highlighted whole');
  out = ranges.splitLeaves(leaves.inlineLeaves('abcdef'), 0, [hl('late', 2, 4, 5), hl('early', 0, 6, 1)]);
  assert.deepEqual(out.pieces.map((p) => [p.text, p.hls.map((h) => h.annId).join()]), [
    ['ab', 'early'], ['cd', 'early,late'], ['ef', 'early'],
  ]);
  console.log('  PASS');

  console.log('T5: resolving locally');
  const r = (start, text) => ({ blockId: 'p', start, end: start + text.length, text });
  const v = ranges.unitModel('p', ['one two one two one.']);
  assert.deepEqual(ranges.resolveLocal(r(4, 'two'), v), [4, 7]);
  assert.deepEqual(ranges.resolveLocal(r(13, 'two'), v), [12, 15]);
  assert.equal(ranges.resolveLocal(r(0, 'three'), v), null);
  assert.equal(ranges.resolveLocal(r(0, 'one'), undefined), null);
  const map = ranges.highlightsByUnit(
    [
      { id: 'a1', smartChapterId: 'c1', ranges: [r(4, 'two')], colour: 'blue', font: 'sans', note: 'n', status: 'anchored' },
      { id: 'a2', smartChapterId: 'c1', ranges: [r(0, 'one')], colour: 'pink', font: 'mono', note: '', status: 'orphaned' },
      { id: 'a3', smartChapterId: 'c2', ranges: [r(0, 'one')], colour: 'pink', font: 'mono', note: '', status: 'anchored' },
    ],
    new Map([['p', v]]),
    'c1',
  );
  assert.deepEqual(map.get('p'), [{ annId: 'a1', start: 4, end: 7, colour: 'blue', font: 'sans', hasNote: true, order: 0 }]);
  console.log('  PASS');
  console.log('All annotation range tests passed.');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
