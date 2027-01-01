'use strict';
/**
 * Lens block helpers shared by the Reader and the editor: frontend/src/lib/lensBlocks.ts, loaded
 * through Node's type stripping (like annotation_ranges_test.js).
 *
 * L1 groupCopiedText: quotes right after a paragraph go in its margin group; quotes after a
 *    heading or at the start stay on their own; every index once, in order
 * L2 moveToGap: up, down, to either end; no-op gaps and bad indices leave the list as it was
 * L3 wordDiff: an added "never" is one inserted range; a replaced word shows del and ins; the ops
 *    rebuild both texts; unchanged text has no ranges
 * L4 backend/utils/wordDiff.js (the exports' copy) gives the same result as the Reader's
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

const lib = pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'src', 'lib', 'lensBlocks.ts')).href;

async function run() {
  console.log('=== lens_blocks_layout_test.js ===');
  const { groupCopiedText, moveToGap, wordDiff } = await import(lib);

  const P = { type: 'paragraph' };
  const Q = { type: 'paragraph', origin: 'quoted' };
  const H = { type: 'heading' };
  const Y = { type: 'paragraph', origin: 'yours' };
  const groups = groupCopiedText([Q, H, Q, P, Q, Q, Y, Q, P, H]);
  assert.deepEqual(groups, [
    { main: 0, margin: [] }, // a quote at the start stays in the text column
    { main: 1, margin: [] }, // a heading has no margin
    { main: 2, margin: [] },
    { main: 3, margin: [4, 5] },
    { main: 6, margin: [7] }, // your own paragraph can carry quotes too
    { main: 8, margin: [] },
    { main: 9, margin: [] },
  ]);
  assert.deepEqual(groups.flatMap((g) => [g.main, ...g.margin]), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  console.log('  PASS L1 groupCopiedText');

  const L = ['a', 'b', 'c', 'd'];
  assert.deepEqual(moveToGap(L, 3, 0), ['d', 'a', 'b', 'c']);
  assert.deepEqual(moveToGap(L, 0, 4), ['b', 'c', 'd', 'a']);
  assert.deepEqual(moveToGap(L, 1, 3), ['a', 'c', 'b', 'd']);
  assert.deepEqual(moveToGap(L, 2, 1), ['a', 'c', 'b', 'd']);
  assert.deepEqual(moveToGap(L, 1, 1), L);
  assert.deepEqual(moveToGap(L, 1, 2), L);
  assert.deepEqual(moveToGap(L, 9, 0), L);
  assert.deepEqual(moveToGap(L, 0, 9), L);
  assert.deepEqual(L, ['a', 'b', 'c', 'd'], 'the input is not changed');
  console.log('  PASS L2 moveToGap');

  const before = 'Cats can synthesize taurine, so it comes from their food.';
  const after = 'Cats can never synthesize taurine, so it comes from their diet.';
  const d = wordDiff(before, after);
  assert.deepEqual(d.inserted.map(([s, e]) => after.slice(s, e)), ['never', 'diet.']);
  assert.equal(d.ops.filter((o) => o.type !== 'ins').map((o) => o.text).join(''), before);
  assert.equal(d.ops.filter((o) => o.type !== 'del').map((o) => o.text).join(''), after);
  assert.deepEqual(d.ops.filter((o) => o.type === 'del').map((o) => o.text.trim()), ['food.']);
  assert.deepEqual(wordDiff(before, before).inserted, []);
  assert.deepEqual(wordDiff('a  b', 'a b').inserted, [], 'spacing alone is not a change');
  assert.deepEqual(wordDiff('', 'All new.').inserted, [[0, 8]]);
  // A formula is one word: a change inside it marks the whole formula, never half.
  const fb = 'Area is $\\pi r^2$ exactly.';
  const fa = 'Area is $\\pi d^2 / 4$ exactly.';
  const span = (t, f) => [[t.indexOf(f), t.indexOf(f) + f.length]];
  const fd = wordDiff(fb, fa, { before: span(fb, '$\\pi r^2$'), after: span(fa, '$\\pi d^2 / 4$') });
  assert.deepEqual(fd.inserted.map(([s, e]) => fa.slice(s, e)), ['$\\pi d^2 / 4$']);
  assert.deepEqual(fd.ops.filter((o) => o.type === 'del').map((o) => o.text.trim()), ['$\\pi r^2$']);
  console.log('  PASS L3 wordDiff');

  const copy = require('../utils/wordDiff').wordDiff;
  const cases = [
    [before, after, {}],
    [before, before, {}],
    ['a  b', 'a b', {}],
    ['', 'All new.', {}],
    ['Old text.', '', {}],
    [fb, fa, { before: span(fb, '$\\pi r^2$'), after: span(fa, '$\\pi d^2 / 4$') }],
    ['one two three four five', 'five four three two one', {}],
    ['x '.repeat(1600), 'y '.repeat(10), {}], // past the size limit: one replacement
  ];
  for (const [b, a, atoms] of cases) assert.deepEqual(copy(b, a, atoms), wordDiff(b, a, atoms), `${b.slice(0, 20)} -> ${a.slice(0, 20)}`);
  console.log('  PASS L4 the backend copy agrees');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
