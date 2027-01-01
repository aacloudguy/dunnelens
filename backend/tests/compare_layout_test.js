'use strict';
/**
 * The Reader's Compare pane: frontend/src/lib/compareLayout.ts, compareSources.ts and the saved
 * settings in useLayoutStore.ts, loaded through Node's type stripping.
 *
 * C1 Automatic: side by side in wide windows and short ones, stacked in tall and narrow ones, and
 *    it follows the text size
 * C2 a chosen arrangement is kept, except side by side where two columns cannot fit
 * C3 pane size: the share, within limits that leave both texts room; halves when nothing fits
 * C4 saved settings: defaults for older layouts and bad values; each share on its own
 * C5 the passages for a Lens block: its own, else the paragraph before, else the next one linked
 * C6 unlinked passages: which blocks are marked, where the words go, and what Next unlinked visits
 * C7 Follow: ends pinned, never backwards, links lead in between; nothing without the passages
 * C10 Follow: past the part of the original a Lens chapter was made from
 * C9 Follow, both ways: the two scroll positions rise together and undo each other
 * C11 Follow: neighbouring chapters of the original scroll as one stretch, others do not
 * C12 the continuous original: every block in one piece, and the pieces near the view
 * C13 Follow by sentences: links in and out of order, level on the reading line, waiting, both ways
 * C14 with the distilled version: three columns, two, or it takes the Lens Reading's place
 * C8 Follow: chapters sharing a passage, a paragraph split over passages, and the scroll position
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

const src = (...p) => pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'src', ...p)).href;

async function run() {
  console.log('=== compare_layout_test.js ===');
  const saved = new Map();
  globalThis.window = {};
  globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) };
  const { pickArrangement, paneSize, clampShare, pickColumns } = await import(src('lib', 'compareLayout.ts'));
  const { chunksForLensBlock, unlinkedStops, marksIn, nextStop } = await import(src('lib', 'compareSources.ts'));
  const { parseLayout, useLayoutStore, LAYOUT_STORAGE_KEY } = await import(src('store', 'useLayoutStore.ts'));
  const area = (width, height, rem = 16) => ({ width, height, rem });

  assert.equal(pickArrangement(area(1200, 848), 'auto'), 'beside');
  assert.equal(pickArrangement(area(860, 1148), 'auto'), 'stacked');
  assert.equal(pickArrangement(area(1000, 1300), 'auto'), 'stacked', 'wide enough, but taller than wide');
  assert.equal(pickArrangement(area(390, 790), 'auto'), 'stacked');
  assert.equal(pickArrangement(area(844, 338), 'auto'), 'beside', 'a phone on its side is too short to stack');
  assert.equal(pickArrangement(area(960, 700, 16), 'auto'), 'beside');
  assert.equal(pickArrangement(area(960, 780, 20.8), 'auto'), 'stacked', 'Larger text needs more room');
  console.log('  PASS C1 automatic');

  assert.equal(pickArrangement(area(1600, 900), 'stacked'), 'stacked');
  assert.equal(pickArrangement(area(700, 1100), 'beside'), 'beside');
  assert.equal(pickArrangement(area(600, 1100), 'beside'), 'stacked');
  assert.equal(pickArrangement(area(0, 0), 'beside'), 'stacked');
  console.log('  PASS C2 chosen');

  assert.equal(paneSize(area(1200, 800), 'beside', 0.5), 600);
  assert.equal(paneSize(area(1000, 800), 'beside', 0.2), 288);
  assert.equal(paneSize(area(1000, 800), 'beside', 0.8), 712);
  assert.equal(paneSize(area(1000, 300), 'stacked', 0.8), 150);
  assert.equal(paneSize(area(1200, 800), 'stacked', 0.6), 480);
  assert.deepEqual([clampShare(9), clampShare(-1), clampShare(NaN), clampShare('0.4')], [0.8, 0.2, 0.5, 0.5]);
  console.log('  PASS C3 sizes');

  const columns = (a, choice, open = true) => {
    const c = pickColumns(a, choice, open);
    return [c.distilled, c.distilledWidth, c.arrangement, c.rest.width];
  };
  assert.deepEqual(columns(area(1200, 848), 'auto', false), ['none', 0, 'beside', 1200], 'closed: as without it');
  assert.deepEqual(columns(area(1600, 900), 'auto'), ['column', 384, 'beside', 1216], 'three columns');
  assert.deepEqual(columns(area(1000, 848), 'auto'), ['column', 280, 'beside', 720], 'the original stays beside');
  assert.deepEqual(columns(area(800, 1000), 'auto'), ['column', 256, 'stacked', 544]);
  assert.deepEqual(columns(area(900, 848), 'beside'), ['column', 256, 'beside', 644]);
  assert.deepEqual(columns(area(735, 848), 'auto'), ['instead', 0, 'stacked', 735], 'narrow: in place of the Lens Reading');
  assert.deepEqual(columns(area(960, 848, 20.8), 'auto')[0], 'column');
  assert.deepEqual(columns(area(900, 848, 20.8), 'auto')[0], 'instead', 'Larger text needs more room');
  assert.deepEqual(columns(area(0, 0), 'auto')[0], 'instead');
  console.log('  PASS C14 with the distilled version');

  const old = parseLayout(JSON.stringify({ sidebarWidth: 300 }));
  assert.deepEqual([old.readOnClick, parseLayout('{"readOnClick":false}').readOnClick, parseLayout('{"readOnClick":"no"}').readOnClick], [true, false, true], 'a click reads aloud unless turned off');
  assert.deepEqual([old.compareLayout, old.compareShareBeside, old.compareShareStacked, old.compareFollow, old.compareMarks], ['auto', 0.5, 0.5, true, true]);
  const odd = parseLayout(JSON.stringify({ compareLayout: 'diagonal', compareShareBeside: '1', compareShareStacked: 7, compareFollow: 'no', compareMarks: false }));
  assert.deepEqual([odd.compareLayout, odd.compareShareBeside, odd.compareShareStacked, odd.compareFollow, odd.compareMarks], ['auto', 0.5, 0.8, true, false]);
  const now = () => parseLayout(saved.get(LAYOUT_STORAGE_KEY));
  useLayoutStore.getState().setSidebarWidth(280);
  useLayoutStore.getState().setCompareShare('beside', 0.35);
  useLayoutStore.getState().setCompareLayout('stacked');
  assert.deepEqual([now().compareLayout, now().compareShareBeside, now().compareShareStacked, now().sidebarWidth], ['stacked', 0.35, 0.5, 280]);
  console.log('  PASS C4 saved settings');

  const blocks = [{ type: 'heading' }, { type: 'paragraph' }, { type: 'list' }, { type: 'paragraph' }, { type: 'paragraph' }];
  const rows = [
    { paragraph_index: 0, source_chunk_ids: ['a'] },
    { paragraph_index: 1, source_chunk_ids: [] },
    { paragraph_index: 2, source_chunk_ids: ['b', 'c'] },
  ];
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => chunksForLensBlock(blocks, i, rows).join()), ['a', 'a', 'a', 'b,c', 'b,c']); // the list has a row of its own, without links
  assert.deepEqual(chunksForLensBlock(blocks, 3, []), []);
  assert.deepEqual(chunksForLensBlock([], 0, rows), []);
  assert.deepEqual(chunksForLensBlock(blocks, 99, rows), ['b', 'c']);
  console.log('  PASS C5 passages for a block');

  const one = (id, linked, chapter, ...blockIds) => ({ id, planned: true, linked, chapters: [{ id: chapter, blockIds }] });
  const coverage = {
    available: true,
    checked: true,
    passages: [
      one('p1', true, 'c1', 'b1', 'b2'),
      one('p2', false, 'c1', 'b2', 'b3', 'b4'), // b2 is also in a linked passage
      one('p3', false, 'c1', 'b1'), // nothing left to mark
      { id: 'p4', planned: true, linked: false, chapters: [{ id: 'c1', blockIds: ['b9'] }, { id: 'c2', blockIds: ['b1'] }] },
      one('p5', false, 'c3', 'b5'),
    ],
  };
  const stops = unlinkedStops(coverage);
  assert.deepEqual(stops, [
    { chapterId: 'c1', blockIds: ['b3', 'b4'] },
    { chapterId: 'c1', blockIds: ['b9'] },
    { chapterId: 'c2', blockIds: ['b1'] }, // the same short id in another chapter is another block
    { chapterId: 'c3', blockIds: ['b5'] },
  ]);
  assert.deepEqual([unlinkedStops(null), unlinkedStops({ ...coverage, checked: false }), unlinkedStops({ ...coverage, available: false })], [[], [], []]);
  assert.deepEqual([...marksIn(stops, 'c1')], [['b3', true], ['b4', false], ['b9', true]]);
  assert.equal(marksIn(stops, null).size, 0);
  const order = ['c0', 'c1', 'c2', 'c3', 'c4'];
  const next = (chapter, ...seen) => nextStop(stops, order, chapter, (b) => seen.includes(b));
  assert.deepEqual([next('c0'), next('c1'), next('c1', 'b3'), next('c1', 'b3', 'b9'), next('c2', 'b1'), next('c3', 'b5'), next('c4'), next(null)], [0, 0, 1, 2, 3, 0, 0, 0]);
  assert.equal(nextStop([], order, 'c1', () => false), -1);
  assert.ok(!unlinkedStops({ available: true, checked: true, passages: [{ id: 'p', planned: true, linked: false, chapters: [{ id: 'c1', blockIds: ['q', 'r'] }] }] }, new Set(['c1\nr'])).length, 'a sentence link is a link');
  console.log('  PASS C6 unlinked passages');

  const { hasChapterBeyond, buildFollowPath, followPlace, followChapter, followScroller, buildFollowTrack, originalTopFor, lensTopFor, lensTopOfChapterBeyond } = await import(src('lib', 'compareFollow.ts'));
  const passage = (n, chapters = [{ id: 'c1', blockIds: [`b${n}`] }]) => ({ id: `p${n}`, planned: true, linked: true, chapters });
  const cover = (passages) => ({ available: true, checked: true, passages });
  const lens = ['heading', 'paragraph', 'paragraph', 'paragraph'].map((type) => ({ type, text: 'x'.repeat(type === 'heading' ? 20 : 400) }));
  const row = (paragraph_index, ...ids) => ({ paragraph_index, segments: ids.map((id, k) => ({ sentence_start: k, sentence_end: k, chunk_ids: [id] })) });
  const ten = cover(Array.from({ length: 10 }, (_, n) => passage(n)));
  // The last paragraph draws on the opening, as closing paragraphs often do.
  const links = [row(0, 'p0', 'p1'), row(1, 'p6', 'p7'), row(2, 'p0')];
  const path10 = buildFollowPath(ten, lens, links);
  assert.equal(followPlace(path10, 0, 0), 0);
  assert.equal(followPlace(path10, 3, 1), 10);
  assert.equal(followPlace(path10, 99, 1), 10, 'past the last block');
  const walk = [];
  for (let b = 0; b < 4; b += 1) for (let f = 0; f <= 1; f += 0.05) walk.push(followPlace(path10, b, f));
  walk.forEach((v, k) => assert.ok(k === 0 || v >= walk[k - 1], `goes back at ${k}`));
  const middle = followPlace(path10, 2, 0.5);
  assert.ok(middle > 5.5 && middle < 7.5, `the middle paragraph is near its passages: ${middle}`);
  const choice = buildFollowPath(ten, lens, [row(0, 'p0'), { paragraph_index: 1, segments: [{ sentence_start: 0, sentence_end: 0, chunk_ids: ['p0', 'p5', 'p9'] }] }]);
  assert.ok(Math.abs(followPlace(choice, 2, 0.5) - 5.5) < 0.6, 'of several passages, the one nearest the even pace leads');
  assert.equal(followPlace(buildFollowPath(ten, [{ type: 'paragraph', text: 'x'.repeat(100) }], []), 0, 0.5), 5, 'no links: an even pace');
  assert.equal(buildFollowPath(null, lens, links), null);
  assert.equal(buildFollowPath({ available: false, checked: false, passages: [] }, lens, links), null);
  assert.equal(buildFollowPath(cover([{ ...passage(0), planned: false }]), lens, links), null);
  console.log('  PASS C7 follow path');

  const poems = buildFollowPath(cover([passage(0, [{ id: 'c1', blockIds: ['a'] }, { id: 'c2', blockIds: ['b', 'c', 'd'] }]), passage(1, [{ id: 'c3', blockIds: ['e'] }])]), lens, []);
  assert.deepEqual([0, 0.24, 0.25, 0.99, 1, 2].map((v) => followChapter(poems, v)), ['c1', 'c1', 'c2', 'c2', 'c3', 'c3']);
  const boxes = { b0: { top: 100, bottom: 500 }, b1: { top: 500, bottom: 900 }, b2: { top: 1000, bottom: 1400 } };
  const three = buildFollowPath(cover([passage(0), passage(1), passage(2)]), lens, []);
  const at = (path, place, line, room = 300) => followScroller(path, 'c1', room, (id) => boxes[id] ?? null)(place, line);
  assert.equal(at(three, 0, 0), 60, 'the first passage at the top, with room for its label');
  assert.equal(at(three, 3, 1), 1100, 'the end of the last passage at the bottom');
  assert.equal(at(three, 1.5, 0.5), 600);
  assert.equal(at(three, 3, 0.2), 1100, 'never past the end');
  assert.equal(at(three, 0, 0, 5000), 60, 'everything fits: stay at the start');
  const split = buildFollowPath(cover([passage(0, [{ id: 'c1', blockIds: ['b0'] }]), passage(1, [{ id: 'c1', blockIds: ['b0'] }])]), lens, []);
  assert.equal(at(split, 1, 0, 100), 300, 'the second passage starts halfway down the shared block');
  assert.equal(followScroller(three, 'c1', 300, () => null), null, 'not on the page yet');
  console.log('  PASS C8 follow scroll');

  // The first third of the page is a heading: the original must not stand still there.
  const placeAt = (y) => 3 * Math.max(0, (y - 300) / 600);
  const track = buildFollowTrack(three, 'c1', 900, placeAt, followScroller(three, 'c1', 300, (id) => boxes[id] ?? null));
  track.forEach(([x, y], k) => assert.ok(k === 0 || (x > track[k - 1][0] && y > track[k - 1][1]), `stands still at ${k}`));
  assert.deepEqual([originalTopFor(track, 0), originalTopFor(track, 900)], [60, 1100], 'the ends stay pinned');
  assert.deepEqual([lensTopFor(track, 60), lensTopFor(track, 1100)], [0, 900]);
  assert.deepEqual([lensTopFor(track, 0), lensTopFor(track, 9999)], [0, 900], 'outside the passages: the nearer end');
  for (const y of [10, 200, 450, 700, 899]) assert.ok(Math.abs(lensTopFor(track, originalTopFor(track, y)) - y) < 0.01, `there and back at ${y}`);
  assert.deepEqual(buildFollowTrack(three, 'c9', 900, placeAt, () => 0), []);
  const still = buildFollowTrack(three, 'c1', 900, placeAt, () => 60);
  assert.deepEqual([originalTopFor(still, 500), lensTopFor(still, 80), originalTopFor([], 5)], [60, null, null], 'all in view: nothing to lead');
  const past = (chapter, direction) => lensTopOfChapterBeyond(poems, chapter, 960, (y) => y / 480, direction);
  assert.deepEqual([past('c1', 1), past('c2', 1), past('c2', -1), past('c3', -1), past('c3', 1), past('c1', -1), past('c9', 1)], [120, 480, 0, 120, null, null, null], 'on to the next chapter, or nowhere');
  console.log('  PASS C9 follow both ways');
  assert.deepEqual([['c1', 1], ['c2', 1], ['c3', 1], ['c1', -1], ['c2', -1], ['c9', 1], ['c9', -1]].map(([c, d]) => hasChapterBeyond(poems, c, d)), [true, true, false, false, true, false, false]);
  console.log('  PASS C10 Previous and Next in the original');

  const { followPart, partOfChapter } = await import(src('lib', 'compareFollow.ts'));
  const inChapter = (n, chapter) => passage(n, [{ id: chapter, blockIds: ['b0'] }]); // the same short id in each
  const spread = buildFollowPath(cover([inChapter(0, 'c1'), inChapter(1, 'c2'), inChapter(2, 'c5')]), lens, [], ['c0', 'c1', 'c2', 'c3', 'c4', 'c5']);
  assert.deepEqual([0, 1, 2].map((v) => followPart(spread, v)), ['c1', 'c1', 'c5']);
  assert.deepEqual(['c2', 'c5', 'c3', null].map((c) => partOfChapter(spread, c)), ['c1', 'c5', null, null]);
  const place = { c1: 100, c2: 900, c5: 9000 };
  const joined = followScroller(spread, 'c1', 100, (id, c) => ({ top: place[c], bottom: place[c] + 400 }));
  assert.deepEqual([joined(0, 0), joined(1, 0), joined(2, 1)], [60, 900, 1200], 'from one chapter on into the next');
  assert.equal(partOfChapter(buildFollowPath(cover([inChapter(0, 'c1'), inChapter(1, 'c2')]), lens, []), 'c2'), 'c2', 'order not known: each on its own');
  const { stretchesOf } = await import(src('lib', 'compareFollow.ts'));
  assert.deepEqual(stretchesOf(['c0', 'c1', 'c2', 'c3', 'c4', 'c5'], new Set(['c5', 'c2', 'c1', 'c9'])), [['c1', 'c2'], ['c5']]);
  assert.deepEqual(stretchesOf([], new Set(['c1'])), []);
  console.log('  PASS C11 neighbouring chapters');

  const { sentenceLinks, lacksAnchors, buildSentenceTrack, lineShare, linesAt, lensTopWithLineAt, boxAt } = await import(src('lib', 'compareSentences.ts'));
  const anchor = (n, block_id, start = 0, unit = block_id) => ({ sentence_start: n, sentence_end: n, chapter_id: 'c1', block_id, unit, start, end: start + 9, score: 0.8 });
  const sBlocks = [{ type: 'heading' }, { type: 'paragraph' }, { type: 'paragraph' }];
  const sChapters = [{ id: 'c0', blocks: [{ id: 'x' }] }, { id: 'c1', blocks: ['a', 'b', 'c', 'd'].map((id) => ({ id })) }];
  const sRows = [
    { paragraph_index: 0, segments: [1], anchors: [anchor(0, 'a'), anchor(1, 'd'), anchor(2, 'b', 40), anchor(3, 'b', 90)] },
    { paragraph_index: 1, segments: [1], anchors: [anchor(0, 'c', 0, 'c/2'), anchor(1, 'c', 0, 'c/10'), anchor(2, 'a'), anchor(3, 'gone')] },
  ];
  const found = sentenceLinks(sBlocks, sRows, sChapters);
  assert.deepEqual(found.map((l) => [l.block, l.first, l.unit, l.way]), [
    [1, 0, 'a', 'level'], [1, 1, 'd', 'later'], [1, 2, 'b', 'level'], [1, 3, 'b', 'level'], [2, 0, 'c/2', 'level'], [2, 1, 'c/10', 'level'], [2, 2, 'a', 'earlier'],
  ]);
  assert.deepEqual([lacksAnchors(sRows), lacksAnchors([{ paragraph_index: 0, segments: [1], anchors: null }]), lacksAnchors([{ paragraph_index: 0, segments: [], anchors: null }])], [false, true, false]);
  assert.deepEqual(sentenceLinks(sBlocks, [{ paragraph_index: 0, segments: [1], anchors: null }], sChapters), []);

  // Ten Lens sentences of 60 px from 200 px down; sources every 420 px, and one far away.
  const lensBox = (n) => ({ top: 200 + n * 60, bottom: 260 + n * 60 });
  const sourceTop = (n) => 5000 + n * 420 + (n > 5 ? 9000 : 0);
  const pairs = Array.from({ length: 30 }, (_, n) => ({ lens: lensBox(n), source: { top: sourceTop(n), bottom: sourceTop(n) + 60 } }));
  const g = { pairs, lens: { top: 100, bottom: 2100 }, original: { top: 4900, bottom: sourceTop(29) + 200 }, view: { top: 100, bottom: 800 }, pane: { top: 10, bottom: 710 }, lensRoom: 1400, paneRoom: 1e6 };
  assert.deepEqual([0, 175, 350, 700, 1050, 1400].map((y) => lineShare(y, 1400, 700)), [0, 0.25, 0.5, 0.5, 0.5, 1]);
  assert.equal(lineShare(0, 0, 700), 0.5, 'nothing to scroll');
  const st = buildSentenceTrack(g);
  st.forEach(([x, y], k) => assert.ok(k === 0 || (x >= st[k - 1][0] && y >= st[k - 1][1]), `goes back at ${k}`));
  assert.deepEqual([st[0][0], st[st.length - 1][0]], [0, 1400], 'the whole page');
  let checked = 0;
  pairs.forEach((p, n) => {
    const y = lensTopWithLineAt(g, (p.lens.top + p.lens.bottom) / 2);
    if (y <= 0.1 || y >= 1399.9) return;
    checked += 1;
    const line = linesAt(g, y);
    const level = originalTopFor(st, y) + line.pane;
    assert.ok(Math.abs(level - (p.source.top + 30)) < 1, `sentence ${n} is off by ${level - p.source.top - 30}`);
    assert.ok(Math.abs(lensTopFor(st, originalTopFor(st, y)) - y) < 1, `sentence ${n}: there and back`);
  });
  assert.ok(checked >= 25, `${checked} sentences reach the line`);
  // The stretch without links (between sentences 5 and 6): the Lens Reading waits.
  const mid = (n) => sourceTop(n) + 30 - linesAt(g, lensTopWithLineAt(g, 230 + n * 60)).pane;
  assert.ok(Math.abs(lensTopFor(st, mid(5) + 2500) - lensTopFor(st, mid(5) + 7000)) < 0.01, 'waits over a long stretch');
  // One source for three sentences, and two on one line: never backwards, and either can lead.
  const same = { top: 6000, bottom: 6060 };
  const shared = buildSentenceTrack({ ...g, pairs: [0, 1, 2, 3].map((n) => ({ lens: lensBox(n + 8), source: same })), original: { top: 5000, bottom: 9000 } });
  shared.forEach(([x, y], k) => assert.ok(k === 0 || (x >= shared[k - 1][0] && y >= shared[k - 1][1]), `shared source goes back at ${k}`));
  // A first source right at the start of its passage: the original still moves from the first pixel.
  const near = buildSentenceTrack({ ...g, pairs: [0, 1, 2].map((n) => ({ lens: lensBox(n + 3), source: { top: 5010 + n * 20, bottom: 5030 + n * 20 } })), original: { top: 5000, bottom: 9000 } });
  for (let y = 20; y <= 1400; y += 20) assert.ok(originalTopFor(near, y) - originalTopFor(near, y - 20) >= 4.9, `stands still at ${y}`);
  assert.equal(lensTopFor(near, 0), 0, 'before the passages: the start');
  assert.ok(buildSentenceTrack({ ...g, lensRoom: 0 }).every(([x]) => x === 0), 'a page that does not scroll');
  assert.deepEqual([boxAt([{ top: 0, bottom: 10 }, null, { top: 20, bottom: 30 }], 13, 5), boxAt([{ top: 0, bottom: 10 }], 30, 5), boxAt([{ top: 0, bottom: 10 }], 5)], [0, -1, 0]);
  console.log('  PASS C13 sentence by sentence');

  const { cutPieces, guessHeight, topsOf, pieceAt, rangeFor } = await import(src('lib', 'originalPieces.ts'));
  const para = (n) => ({ type: 'paragraph', text: 'x'.repeat(n) });
  const book = [
    { id: 'a', blocks: Array.from({ length: 70 }, () => para(10)) },
    { id: 'empty', blocks: [] },
    { id: 'b', blocks: [para(20000), para(100), para(5950)] },
  ];
  const cut = cutPieces(book);
  assert.deepEqual(cut.map((p) => [p.chapterId, p.from, p.to]), [['a', 0, 30], ['a', 30, 60], ['a', 60, 70], ['empty', 0, 0], ['b', 0, 1], ['b', 1, 2], ['b', 2, 3]]);
  assert.equal(new Set(cut.map((p) => p.key)).size, cut.length);
  assert.deepEqual(cutPieces([]), []);
  const guess = (i, width) => guessHeight(book[cut[i].chapter].blocks, cut[i], width, 17);
  assert.ok(guess(4, 400) > 1.8 * guess(4, 800), 'half the width, about twice as high');
  assert.ok(guess(3, 600) > 0, 'an empty chapter has its title');
  const tops = topsOf([100, 200, 300]);
  assert.deepEqual(tops, [0, 100, 300, 600]);
  assert.deepEqual([-5, 0, 99, 100, 299, 300, 9999].map((y) => pieceAt(tops, y)), [0, 0, 0, 1, 1, 2, 2]);
  const many = topsOf(Array(100).fill(100));
  const start = rangeFor(many, 0, 200, null);
  assert.deepEqual(start, { first: 0, last: 7 });
  assert.equal(rangeFor(many, 100, 200, start), start, 'enough is there: nothing changes');
  const on = rangeFor(many, 5000, 200, start);
  assert.deepEqual(on, { first: 45, last: 57 });
  assert.equal(rangeFor(many, 5000, 200, on), on);
  assert.notEqual(rangeFor(many, 5000, 200, { first: 0, last: 99 }).last, 99, 'too much is let go');
  console.log('  PASS C12 pieces of the continuous original');
  console.log('ALL 14 compare layout checks PASS');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
