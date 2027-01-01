/**
 * backend/tests/md_structure_blocks_test.js
 *
 * Markdown imports keep their block structure. documentStructureEngine.blocksFromText used to
 * split Markdown on blank lines only, so every list, table, quote and code fence became one
 * run-on paragraph with its line breaks joined by spaces (raw "1. **X:** ... 2. **Y:**" and
 * "| a | b |" in the Research view). It now reads blocks with markdownParser (keepInline):
 * - M1: lists, with wrapped and indented continuation lines, nested runs (depth), loose lists
 *       and the parent list continuing at its next number (start, continues)
 * - M2: tables, with | inside $math$ and `code` kept in its cell
 * - M3: quotes and callouts, code fences holding blank lines, rules, image lines
 * - M4: inline Markdown stays verbatim (the Research view never changes the source)
 * - M5: ids stay blk-1..N; a one-line plain heading is still found, a wrapped paragraph is not
 * - M6: the parser without keepInline still cleans inline markup (fallback path unchanged)
 * - M7: ingest() gives chapters with list and table blocks; plain text numbers from start
 * - M8: the DunneNote export carries an ordered list's start
 *
 * Nothing of the source is lost (the Research view shows it verbatim):
 * - M9: introduction, appendix and glossary become chapters with a front/back-matter role
 *       (they used to be dropped before chapter detection); the role keeps them out of the
 *       Lens Reading (sectionFilter), as F32 intends; a real table of contents is still dropped
 * - M10: Pandoc heading attributes ("{.unnumbered}") are not part of a title
 * - M11: repeated authored headings ("2.C Chapter 2 Exercises", "3.C ...") are not running
 *        headers in Markdown, which has no pages
 * - M12: prose with an ellipsis before a number ("0.20 km ... 0.15 km") is not a contents line
 */

'use strict';

const assert = require('assert');

const documentStructureEngine = require('../services/structure/documentStructureEngine');
const markdownParser = require('../services/ingestion/parsers/markdownParser');
const { CanonicalDocument } = require('../services/ingestion/models/canonicalContent');
const ingestionService = require('../services/ingestion/ingestionService');
const { sourceBlocks } = require('../services/export/notebookExportService');
const sectionClassifier = require('../services/ai/sectionClassifier');
const sectionFilter = require('../services/synthesis/sectionFilter');

const BOOK = `# Introduction: Why This Matters {.unnumbered}

The introduction sets out the argument of the book in plain words, over several sentences.

# Contents

Chapter 1 The First Part ........ 3
Chapter 2 The Second Part ........ 9

# Chapter 1: The First Part

Body text of the first chapter. The depth counter rolled down through \`0.20 km ... 0.15 km ... 0.10 km\`, and the crew held their breath for a long, quiet minute.

## 1.C Chapter 1 Exercises and Worked Solutions

Exercise text one.

# Chapter 2: The Second Part

Body text of the second chapter, long enough to be a real paragraph of prose here.

## 2.C Chapter 2 Exercises and Worked Solutions

Exercise text two.

# Chapter 3: The Third Part

Body text of the third chapter, long enough to be a real paragraph of prose here.

## 3.C Chapter 3 Exercises and Worked Solutions

Exercise text three.

# Appendix A: Tables of Values

| Name | Value |
|:--|--:|
| alpha | 1 |

# Glossary

**Term:** a definition of the term.
`;

const MD = `# Chapter One

Intro with **bold**, a [link](https://example.org/a) and $|x|$.

1. **Select** three passages:
   * **Passage A:** narrative.
   * **Passage B:** technical,
     wrapped onto an indented line.
2. **Time** yourself and
continue on a wrapped line.

3. A loose third item.

| Level | Value $|y|$ | Code |
|:--|--:|:-:|
| **one** | 1 | \`a|b\` |
| two | 2 | 3 |

> **Note:** keep [this](https://example.org/b) verbatim.

> A plain quote.

\`\`\`js
a = 1;

b = 2;
\`\`\`

![Figure 1: a chart](assets/f.png)

---

CHAPTER TWO

A short line
that wraps.
`;

let passed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed++; console.log(`  ✓ ${name}`); })
    .catch((e) => { console.error(`  ✗ ${name}\n${e.stack}`); process.exitCode = 1; });
}

(async () => {
  console.log('md_structure_blocks_test');
  const blocks = documentStructureEngine.blocksFromText(MD, 'markdown');
  const lists = blocks.filter((b) => b.type === 'list');

  await test('M1 lists: continuation, nesting, loose items, start', () => {
    assert.strictEqual(lists.length, 3);
    const [top, nested, rest] = lists;
    assert.deepStrictEqual(top.items, ['**Select** three passages:']);
    assert.strictEqual(top.ordered, true);
    assert.strictEqual(top.depth, undefined);
    assert.strictEqual(top.start, undefined);
    assert.deepStrictEqual(nested.items, [
      '**Passage A:** narrative.',
      '**Passage B:** technical, wrapped onto an indented line.',
    ]);
    assert.strictEqual(nested.ordered, false);
    assert.strictEqual(nested.depth, 1);
    assert.strictEqual(nested.continues, true);
    assert.deepStrictEqual(rest.items, ['**Time** yourself and continue on a wrapped line.', 'A loose third item.']);
    assert.strictEqual(rest.start, 2);
    assert.strictEqual(rest.continues, true);
    assert.strictEqual(rest.depth, undefined);
    // Source lines kept as text, for offsets.
    assert.ok(top.text.startsWith('1. **Select**'));
  });

  await test('M2 tables keep | inside math and code', () => {
    const t = blocks.find((b) => b.type === 'table');
    assert.ok(t, 'table block');
    assert.deepStrictEqual(t.headers, ['Level', 'Value $|y|$', 'Code']);
    assert.deepStrictEqual(t.rows, [['**one**', '1', '`a|b`'], ['two', '2', '3']]);
    assert.deepStrictEqual(t.align, ['left', 'right', 'center']);
  });

  await test('M3 quotes, callouts, code with blank lines, rules, images', () => {
    const callout = blocks.find((b) => b.type === 'callout');
    assert.ok(callout && callout.title === 'Note');
    assert.strictEqual(callout.text, 'keep [this](https://example.org/b) verbatim.');
    assert.ok(blocks.find((b) => b.type === 'quote' && b.text === 'A plain quote.'));
    const code = blocks.find((b) => b.type === 'code');
    assert.strictEqual(code.language, 'js');
    assert.strictEqual(code.text, 'a = 1;\n\nb = 2;');
    assert.ok(blocks.some((b) => b.type === 'separator'));
    assert.ok(blocks.some((b) => b.type === 'paragraph' && b.text === '![Figure 1: a chart](assets/f.png)'));
    // Nothing raw left behind as a paragraph.
    for (const b of blocks.filter((x) => x.type === 'paragraph')) {
      assert.ok(!/^(\d+\.|[-*+]) /.test(b.text), `list text in a paragraph: ${b.text}`);
      assert.ok(!b.text.startsWith('|'), `table text in a paragraph: ${b.text}`);
      assert.ok(!b.text.startsWith('>') && !b.text.startsWith('```'), b.text);
    }
  });

  await test('M4 inline Markdown stays verbatim', () => {
    const intro = blocks.find((b) => b.type === 'paragraph' && b.text.startsWith('Intro'));
    assert.strictEqual(intro.text, 'Intro with **bold**, a [link](https://example.org/a) and $|x|$.');
  });

  await test('M5 ids blk-1..N; plain heading found, wrapped paragraph is not', () => {
    blocks.forEach((b, i) => assert.strictEqual(b.id, `blk-${i + 1}`));
    assert.deepStrictEqual(
      blocks.filter((b) => b.type === 'heading').map((b) => b.text),
      ['Chapter One', 'CHAPTER TWO']
    );
    assert.ok(blocks.some((b) => b.type === 'paragraph' && b.text === 'A short line that wraps.'));
  });

  await test('M6 parser without keepInline still cleans inline markup', () => {
    const legacy = markdownParser.parse(MD).toJSON();
    const firstList = legacy.find((b) => b.type === 'list');
    assert.deepStrictEqual(firstList.items, ['Select three passages:']);
    assert.strictEqual(firstList.text, undefined);
    assert.ok(legacy.some((b) => b.type === 'paragraph' && b.text === 'Intro with bold, a link and $|x|$.'));
  });

  await test('M7 ingest() keeps lists and tables; plain text numbers from start', async () => {
    const r = await ingestionService.ingest({
      fileBuffer: Buffer.from(MD, 'utf8'),
      originalFilename: 'structure.md',
      contentType: 'textbook',
    });
    assert.strictEqual(r.format, 'markdown');
    const all = r.chapters.flatMap((c) => c.canonicalBlocks);
    assert.strictEqual(all.filter((b) => b.type === 'list').length, 3);
    assert.strictEqual(all.filter((b) => b.type === 'table').length, 1);
    const text = new CanonicalDocument(lists).toPlainText();
    assert.ok(text.includes('2. **Time** yourself'), text);
    assert.ok(text.includes('  • **Passage A:**'), text);
  });

  await test('M8 DunneNote export carries the list start', () => {
    const [out] = sourceBlocks(lists[2]);
    assert.strictEqual(out.type, 'list');
    assert.strictEqual(out.ordered, true);
    assert.strictEqual(out.start, 2);
    const [first] = sourceBlocks(lists[0]);
    assert.strictEqual(first.start, undefined);
  });

  const book = await ingestionService.ingest({
    fileBuffer: Buffer.from(BOOK, 'utf8'),
    originalFilename: 'book.md',
    contentType: 'textbook',
  });
  const byTitle = (t) => book.chapters.find((c) => c.title.startsWith(t));
  const bookText = book.chapters.flatMap((c) => c.canonicalBlocks).map((b) => JSON.stringify(b)).join('\n');

  await test('M9 front and back matter kept with roles, out of the Lens; contents dropped', () => {
    const intro = byTitle('Introduction');
    const appendix = byTitle('Appendix A');
    const glossary = byTitle('Glossary');
    assert.ok(intro && appendix && glossary, book.chapters.map((c) => c.title).join(' | '));
    assert.strictEqual(intro.structuralRole, 'front_matter');
    assert.strictEqual(appendix.structuralRole, 'appendix');
    assert.strictEqual(glossary.structuralRole, 'back_matter');
    assert.ok(appendix.canonicalBlocks.some((b) => b.type === 'table'));
    assert.strictEqual(byTitle('Chapter 1').structuralRole, 'chapter');
    // The planner lets a long introduction through (front_essay_test.js); by role alone it is out.
    // A realistic length, so only the role decides (short test chapters are 'insufficient_content').
    const asSection = (ch) => ({ ...ch, type: 'chapter', wordCount: 2000 });
    for (const ch of [intro, appendix, glossary]) {
      assert.strictEqual(sectionFilter.evaluateSection(asSection(ch)).isCandidate, false, ch.title);
    }
    assert.strictEqual(sectionFilter.evaluateSection(asSection(byTitle('Chapter 1'))).isCandidate, true);
    assert.ok(!book.chapters.some((c) => /^Contents/.test(c.title)), 'contents is no chapter');
    assert.ok(!bookText.includes('The First Part ........ 3'), 'contents lines dropped');
  });

  await test('M10 Pandoc heading attributes are not part of a title', () => {
    assert.strictEqual(byTitle('Introduction').title, 'Introduction: Why This Matters');
    assert.ok(!bookText.includes('{.unnumbered}'));
  });

  await test('M11 repeated authored headings are kept', () => {
    for (const n of [1, 2, 3]) {
      assert.ok(bookText.includes(`${n}.C Chapter ${n} Exercises and Worked Solutions`), `exercises ${n}`);
      assert.ok(bookText.includes(`Exercise text ${['one', 'two', 'three'][n - 1]}.`), `exercise text ${n}`);
    }
  });

  await test('M12 prose with an ellipsis before a number is no contents line', () => {
    assert.ok(bookText.includes('0.20 km ... 0.15 km'), 'prose kept');
    const prose = { type: 'paragraph', text: 'The depth counter rolled down through 0.20 km ... 0.15 km ... 0.10 km, and the crew held their breath for a long, quiet minute while the hull groaned around them in the dark water.' };
    assert.strictEqual(sectionClassifier.classifyHeuristically(prose, { priorSection: 'BODY' }).section, 'BODY');
    const entry = { type: 'paragraph', text: 'Chapter 1 The First Part ........ 3' };
    assert.strictEqual(sectionClassifier.classifyHeuristically(entry, { priorSection: 'BODY' }).section, 'TOC');
  });

  console.log(`\n${passed} passed`);
  if (process.exitCode) console.error('md_structure_blocks_test FAILED');
})();
