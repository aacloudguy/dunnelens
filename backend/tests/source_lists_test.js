'use strict';

/**
 * Lists of the source in a Lens chapter: found (sourceLists.js), asked for when an item is
 * missing (completeness.js), stored as one block, and linked item by item (linkedBlocks.js).
 *
 *   node backend/tests/source_lists_test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const { sourceLists, listsForPrompt, missingItems, itemsAsLines, markLists, separateLists } = require('../services/synthesis/sourceLists');
const { addMissing } = require('../services/synthesis/completeness');
const { locateSentences } = require('../services/synthesis/figureCheck');
const { carriesLinks, listItems } = require('../utils/linkedBlocks');
const aiNormalizer = require('../services/ai/aiNormalizer');

const chunk = (id, textContent) => ({ id, textContent });
const labels = (l) => l.items.map((x) => x.label);
const cited = (t) => [...t.matchAll(/\[Source (\d+)\]/g)].map((m) => Number(m[1]));

test('L1 bulleted lines, with the sentence that introduces them', () => {
  const [l, ...rest] = sourceLists([chunk('a', 'Three things matter. The office should:\n\n• **Audit costs:** every year.\n• Close idle sites\n  and sell them.\n• Report to Congress.\n\nThen it ends.')]);
  assert.equal(rest.length, 0);
  assert.equal(l.kind, 'bullet');
  assert.equal(l.lead, 'The office should:');
  assert.deepEqual(labels(l), ['Audit costs', 'Close idle sites and sell them', 'Report to Congress']);
});

test('L2 a numbered list goes on in the next passage; a new one starts at 1', () => {
  const lists = sourceLists([
    chunk('a', 'The steps are:\n\n1. Collect the records.\n2. Remove the duplicates.'),
    chunk('b', '3. Split by date.\n\nAnd for the model:\n\n1. Fit the scaler.\n2. Fit the trees.'),
  ]);
  assert.deepEqual(lists.map((l) => l.items.length), [3, 2]);
  assert.deepEqual(lists[0].items.map((x) => x.source), [1, 1, 2]);
});

test('L3 lists inside a sentence', () => {
  const run = sourceLists([chunk('a', 'The three inputs are: 1) the raw signal; 2) the filter; and 3) the gain. More text.')]);
  assert.deepEqual(labels(run[0]), ['the raw signal', 'the filter', 'the gain']);
  const counted = sourceLists([chunk('a', 'Cats have three kinds of hair: guard hairs, awn hairs and down hairs. They shed.')]);
  assert.deepEqual(labels(counted[0]), ['guard hairs', 'awn hairs', 'down hairs']);
  const steps = sourceLists([chunk('a', 'It works like this. First, the bill is drafted. Second, it is debated. Third, it is signed.')]);
  assert.equal(steps[0].items.length, 3);
});

test('L4 not lists: a count that does not agree, notes, contents, exercises, one lone item', () => {
  for (const text of [
    'There were three reasons for the delay: rain and fog.',
    '[Section: ENDNOTES]\n\n1. Smith, Book.\n2. Jones, Other Book.',
    '[Section: Table of Contents]\n\n1. One\n2. Two',
    '1. A. Smith, Press, 1999, p. 4.\n2. B. Jones, https://example.org.',
    '• **Exercise 1.1:** compute it.\n• **Exercise 1.2:** compute it again.',
    'One thing:\n\n• only this',
  ]) assert.deepEqual(sourceLists([chunk('a', text)]), [], text);
});

test('L5 the prompt names every item with its passage', () => {
  const text = listsForPrompt(sourceLists([chunk('a', 'Do:\n\n1. Alpha testing.\n2. Beta testing.')]));
  assert.match(text, /List 1 \(numbered\), introduced by "Do:", 2 items:\n {2}- Alpha testing \[Source 1\]\n {2}- Beta testing \[Source 1\]/);
  assert.equal(listsForPrompt([]), '');
});

test('L6 an item counts as kept in other words of its own, not when it is absent', () => {
  const lists = sourceLists([chunk('a', 'Do:\n\n• Eliminate wasteful pass-through funding.\n• Expand the submarine production line.\n• Restore readiness.')]);
  const left = missingItems('- Eliminate pass-through funding\n- Restore readiness', lists);
  assert.deepEqual(left.map((x) => x.label), ['Expand the submarine production line']);
});

test('L7 a missing item is asked for and becomes a line of its list', async () => {
  const chunks = [chunk('a', 'The office should:\n\n• Audit the annual costs.\n• Close idle depots.\n• Report findings to Congress.')];
  const text = 'The office has duties: [Source 1]\n\n- Audit the annual costs. [Source 1]\n- Close idle depots. [Source 1]\n\nThe end is near.';
  let asked = '';
  const out = await addMissing(text, chunks, { terms: [], figures: [], lists: sourceLists(chunks) },
    async (prompt) => { asked = prompt; return 'Report the findings to Congress.'; }, { citedSourceNumbers: cited });
  assert.match(asked, /Report findings to Congress \(an item of a list/);
  assert.match(out.text, /Close idle depots\. \[Source 1\]\n- Report the findings to Congress\. \[Source 1\]\n\nThe end/);
  assert.deepEqual(out.report, { asked: 1, added: 1, incomplete: false });
});

test('L8 every list is one paragraph and one block, so links by position hold', () => {
  const text = separateLists('It lists: [Source 1]\n- a one\n\n- b two\nNext para.\n\n1) x\n\n2) y\n\n1. new');
  const paras = text.split(/\n\s*\n/);
  const blocks = aiNormalizer.normalize(text);
  assert.equal(paras.length, 5);
  assert.equal(blocks.length, 5);
  assert.deepEqual(blocks.map((b) => b.type), ['paragraph', 'list', 'paragraph', 'list', 'list']);
  paras.forEach((p, i) => { if (blocks[i].type === 'list') assert.deepEqual(listItems(p), blocks[i].items); });
  assert.equal(separateLists('One.\n\nTwo\nlines.'), 'One.\n\nTwo\nlines.');
  assert.equal(separateLists('Cats eat meat. The result is a set of needs. [Source 1]\n\nThe result is a set of needs: [Source 1]\n\n- a\n- b'),
    'Cats eat meat. The result is a set of needs. [Source 1]\n\n- a\n- b'); // the model wrote the opening sentence twice
});

test('L9 items written as paragraphs become the list they are', () => {
  const lists = sourceLists([chunk('a', 'Needs:\n\n• **Arginine:** for urea.\n• **Taurine:** for the eyes.')]);
  assert.equal(itemsAsLines('Needs follow:\n\nArginine: used for urea.\n\n**Taurine:** used by eyes.\n\nNote: this stays.', lists),
    'Needs follow:\n\n- Arginine: used for urea.\n\n- **Taurine:** used by eyes.\n\nNote: this stays.');
  assert.equal(itemsAsLines('Arginine: alone here.\n\nOther text.', lists), 'Arginine: alone here.\n\nOther text.');
});

test('L10 which blocks carry links, the same in the page and the server', async () => {
  const page = await import(pathToFileURL(path.join(__dirname, '../../frontend/src/lib/linkedBlocks.ts')).href);
  for (const [b, want] of [
    [{ type: 'paragraph' }, true], [{ type: 'paragraph', origin: 'yours' }, true], [{ type: 'heading' }, false],
    [{ type: 'list' }, true], [{ type: 'list', origin: 'edited' }, true], [{ type: 'list', origin: 'yours' }, false],
  ]) {
    assert.equal(carriesLinks(b), want, JSON.stringify(b));
    assert.equal(page.carriesLinks(b), want, JSON.stringify(b));
  }
  assert.equal(listItems('- a\nplain'), null);
  assert.equal(listItems('A paragraph.'), null);
});

test('L11 the figure check sees items one by one, without their marks', () => {
  const text = 'Lead: [Source 1]\n\n- 5 kg of feed [Source 1]\n- 6 m of rope. Cut it. [Source 2]\n\nThe end\ncomes. [Source 2]';
  const found = locateSentences(text);
  assert.deepEqual(found.map((s) => s.text), ['Lead:', '5 kg of feed', '6 m of rope.', 'Cut it.', 'The end\ncomes.']);
  for (const s of found) assert.equal(text.slice(s.start, s.end), s.text);
});

test('L12 Compare: the paragraph after a list keeps its own links', async () => {
  const { chunksForLensBlock } = await import(pathToFileURL(path.join(__dirname, '../../frontend/src/lib/compareSources.ts')).href);
  const blocks = [{ type: 'paragraph' }, { type: 'list' }, { type: 'paragraph' }];
  const rows = ['a', 'b', 'c'].map((id, i) => ({ paragraph_index: i, source_chunk_ids: [id] }));
  assert.deepEqual([0, 1, 2].map((i) => chunksForLensBlock(blocks, i, rows)), [['a'], ['b'], ['c']]);
});

test('L13 a list written without marks becomes a list, not one run-together paragraph', () => {
  const tidy = (t) => separateLists(markLists(t));
  const hex = tidy('The hexadecimal characters are: [Source 1]\n0: 0000 [Source 1]\n1: 0001 [Source 1]\na: 1010 [Source 1]\n\nNext.');
  assert.deepEqual(aiNormalizer.normalize(hex.replace(/\s*\[Source 1\]/g, '')).map((b) => b.items || b.text),
    ['The hexadecimal characters are:', ['0: 0000', '1: 0001', 'a: 1010'], 'Next.']);
  assert.equal(tidy('Limit spending.\nRepeal the sugar program.\nStop paying farmers twice.'),
    '- Limit spending.\n- Repeal the sugar program.\n- Stop paying farmers twice.');
  assert.equal(tidy('Congress should:\nReport on spending\nLimit the time\nThe Chairman should:\nMerge offices\nCut staff'),
    'Congress should:\n\n- Report on spending\n- Limit the time\n\nThe Chairman should:\n\n- Merge offices\n- Cut staff');
  assert.equal(tidy('The right child has 5 observations.\n$I_G = 0$\n$I_E = 0$'), 'The right child has 5 observations.\n\n- $I_G = 0$\n- $I_E = 0$');
});

test('L14 lines that are no list stay as they are', () => {
  for (const t of [
    'A sentence that was broken\ninto two lines by the model.',
    'The formula is:\n$$x = 1$$\nIt holds always.',
    'The formula is:\n\\[\nx = 1\n\\]',
    'Prologue\nThe ship left the harbour at dawn.',
    `${'word '.repeat(40)}end.\n${'more '.repeat(40)}end.`,
    'The bias is $a$.\nThe variance is $b$.\nTheir sum is $c$.',
    '| a | b |\n| --- | --- |\n| 1 | 2 |',
    'It is read as follows:\n$x = 1$\nFor example, one is one.',
    'The product is:\n$x = 1$\nThe sum is:\n$y = 2$',
    'One line.',
  ]) assert.equal(markLists(t), t);
  const done = separateLists(markLists('Kinds:\nred\nblue'));
  assert.equal(separateLists(markLists(done)), done);
});

test('L15 a "<" and a later ">" are no HTML tag: the text between them stays', () => {
  const text = 'If $a$ is small and `x <= 3`, stop.\n\nA whole paragraph.\n\nWith `scikit-learn >= 1.5`, go on; `Vec<T>` too.';
  const blocks = aiNormalizer.normalize(text);
  assert.equal(blocks.length, 3);
  assert.equal(blocks.map((b) => b.text).join('\n\n'), text);
  assert.equal(aiNormalizer.normalize('<div class="x"><p>One <strong>two</strong> <a href="u">three</a>.</p></div>')[0].text, 'One **two** three.');
});

test('L16 a table and a heading are not counted among the paragraphs with links', () => {
  const text = 'One.\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n### Head\n\n- x\n- y\n\nTwo.';
  assert.deepEqual(aiNormalizer.linkedParagraphs(text), ['One.', '- x\n- y', 'Two.']);
  assert.equal(aiNormalizer.normalize(text).filter(carriesLinks).length, 3);
  assert.deepEqual(aiNormalizer.linkedParagraphs(''), []);
});
