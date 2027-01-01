'use strict';
/**
 * From a PDF's lines to a book's text (parsers/pdfLayout.js, docs/PDF_IMPORT.md).
 *
 * L1 running heads and page numbers go by coming back, never by height; each is in the report
 * L2 paragraphs: whole across lines and pages, apart by indent, gap or an early line end
 * L3 hyphens: soft ones go, others as the book writes the word
 * L4 two columns are read one after the other, below what spans them
 * L5 large first letters, note numbers, bullets, numbered items
 * L6 headings by size and weight, the chapter's title page, empty title pages
 * L7 nothing is lost unsaid: every character is in a block or in the report
 * L8 the imported file and the figures' pictures are kept, and go with the original text
 * L9 figures: their words leave the text; frames, tables and backgrounds are not figures
 *
 * No DB, no sidecar, no model.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-pdf-layout-'));
process.env.STORAGE_DIR = tmp;

const { layoutPages, joinLines } = require('../services/ingestion/parsers/pdfLayout');
const { describeLosses } = require('../services/ingestion/parsers/pdfjsParser');
const engine = require('../services/structure/documentStructureEngine');
const bookFiles = require('../services/bookFiles');

let passed = 0;
function t(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok - ${name}`);
}

const CHAR = 5; // points a letter, at size 10
const line = (text, y, { x = 72, size = 10, style = 0, spans } = {}) => ({
  x0: x, x1: x + (text.length * CHAR * size) / 10, top: y - size, bottom: y + size / 4, y, o: [x, 792 - y],
  spans: spans || [[text, size, style]],
});
const page = (num, lines) => ({ num, width: 612, height: 792, lines });
/** A line that fills the width of the text (400 points), so that nothing more would fit. */
const full = (text) => text.padEnd(80, ' x');
const texts = (blocks) => blocks.map((b) => b.text ?? b.items);
const run = (...pages) => layoutPages(pages);

console.log('=== PDF LAYOUT ===');

t('L1 running heads go by coming back, not by height', () => {
  const pages = [1, 2, 3, 4, 5, 6].map((n) => page(n, [
    line(n % 2 ? 'The Book' : 'The Chapter', 40, { size: 9 }),
    line(`Only on page ${'abcdef'[n - 1]}.`, 60, { size: 9 }),
    line(`Body text number ${'abcdef'[n - 1]}.`, 300),
    line(`— ${n + 13} —`, 760, { size: 9 }),
  ]));
  pages[4].lines.push(line('Small print at the foot of one page.', 740, { size: 8 }));
  const { blocks, report } = run(...pages);
  const all = texts(blocks).join('|');
  assert.ok(!/The Book|The Chapter|— 1/.test(all), all);
  for (const c of 'abcdef') assert.ok(all.includes(`Only on page ${c}.`));
  assert.ok(all.includes('Small print at the foot of one page.'));
  const removed = Object.fromEntries(report.running.map((r) => [r.text, r.count]));
  assert.deepEqual(removed, { 'page numbers': 6, 'The Book': 3, 'The Chapter': 3 });
});

t('L2 paragraphs are whole and apart', () => {
  const { blocks } = run(
    page(1, [
      line(full('The first paragraph'), 100), line(full('goes on'), 112), line('and ends.', 124),
      line(full('The second').slice(0, 77), 136, { x: 84 }), line(full('runs to the end of the page and'), 148),
    ]),
    page(2, [line(full('over it'), 100), line('to here.', 112), line('After a gap.', 150)]),
  );
  assert.equal(blocks.length, 3);
  assert.match(blocks[0].text, /^The first paragraph.* goes on.* and ends\.$/);
  assert.match(blocks[1].text, /^The second.*page and.* over it.* to here\.$/);
  assert.deepEqual([blocks[1].sourcePage, blocks[1].sourcePageEnd], [1, 2]);
  // Without indents: a short line ends a paragraph, though the next is no further away.
  const flat = run(page(1, [line(full('One'), 100), line('ends here.', 112), line(full('Two'), 124), line('ends too.', 136)])).blocks;
  assert.equal(flat.length, 2);
});

t('L2 a note at the foot does not cut the paragraph above it', () => {
  const { blocks } = run(
    page(1, [line(full('The text'), 100), line(full('goes over'), 112), line('1 A note, in small print.', 700, { size: 8 })]),
    page(2, [line(full('the page'), 100), line('and ends.', 112)]),
  );
  assert.equal(blocks.length, 2);
  assert.match(blocks[0].text, /^The text.*goes over.*the page.*and ends\.$/);
  assert.equal(blocks[1].text, '1 A note, in small print.');
});

t('L3 hyphens', () => {
  const words = new Map([['information', 4], ['self-government', 2], ['well', 9], ['known', 9]]);
  assert.equal(joinLines('the infor\u00AD', 'mation', words), 'the information');
  assert.equal(joinLines('the infor-', 'mation', words), 'the information');
  assert.equal(joinLines('of self-', 'government', words), 'of self-government');
  assert.equal(joinLines('a well-', 'known man', words), 'a well-known man');
  assert.equal(joinLines('the Anglo-', 'Saxon', words), 'the Anglo-Saxon');
  assert.equal(joinLines('text', 'goes on', words), 'text goes on');
  assert.equal(joinLines('吾輩は', '猫である', words), '吾輩は猫である');
});

t('L4 two columns', () => {
  const column = (x, name) => Array.from({ length: 8 }, (_, i) => line(`${name}${i} `.padEnd(40, 'word '), 140 + 12 * i, { x }));
  const lines = [line('A title over both columns of the page, set wide enough', 100, { size: 16, x: 80 })];
  column(72, 'L').forEach((l, i) => lines.push(l, column(310, 'R')[i]));
  const all = texts(run(page(1, lines)).blocks).join(' ');
  const order = [...all.matchAll(/[LR]\d/g)].map((m) => m[0]);
  assert.deepEqual(order, [...'01234567'].map((i) => `L${i}`).concat([...'01234567'].map((i) => `R${i}`)));
  assert.ok(all.startsWith('A title over both'));
});

t('L5 first letters, notes, bullets and items', () => {
  const { blocks } = run(page(1, [
    line('F', 124, { size: 40 }),
    line(full('orty-four years ago').slice(0, 74), 100, { x: 102 }), line(full('the').slice(0, 74), 112, { x: 102 }), line(full('nation').slice(0, 74), 124, { x: 102 }),
    line('was here.', 136, { spans: [['was here.', 10, 0], ['12', 6, 4], [' It is.', 10, 0]] }),
    line('• One thing;', 160), line('• another', 172), line('thing.', 184, { x: 80 }),
    line('1. A note.', 220), line('2. The next.', 232),
  ]));
  assert.match(blocks[0].text, /^Forty-four years ago.* the.* nation.* was here\.¹² It is\.$/);
  assert.deepEqual(blocks[1].items, ['One thing;', 'another thing.']);
  assert.equal(blocks[1].type, 'list');
  assert.deepEqual(texts(blocks.slice(2)), ['1. A note.', '2. The next.']);
});

t('L6 headings and chapters', () => {
  const chapter = (n, title, from) => [
    page(from, [line(String(n), 100, { size: 30, style: 1 }), line(title, 160, { size: 16, style: 1 }), line(full('It begins'), 300), line('here.', 312)]),
    page(from + 1, [line(`PART ${'ABC'[n - 1]} OF IT`, 100, { style: 1 }), line(full('With text'), 124), line('below.', 136)]),
  ];
  const cover = page(1, [line('THE BOOK', 300, { size: 30, style: 1 })]);
  const { blocks } = layoutPages([cover, ...chapter(1, 'WHERE IT STARTS', 2), ...chapter(2, 'WHERE IT GOES', 4), ...chapter(3, 'WHERE IT ENDS', 6)]);
  const heads = blocks.filter((b) => b.type === 'heading');
  assert.deepEqual(heads.slice(0, 4).map((b) => [b.level, b.text]), [[1, 'THE BOOK'], [1, '1'], [2, 'WHERE IT STARTS'], [3, 'PART A OF IT']]);
  const tree = engine.buildStructureTree({ format: 'pdf', blocks, pages: [], metadata: {}, laidOut: true });
  assert.deepEqual(tree.chapters.map((c) => c.title), ['Chapter 1: WHERE IT STARTS', 'Chapter 2: WHERE IT GOES', 'Chapter 3: WHERE IT ENDS']);
  assert.equal(tree.chapters[0].canonicalBlocks[0].text, 'THE BOOK'); // the title page is not lost
});

t('L6 a contents list whose only level 1 entry is the document', () => {
  const blocks = [1, 2, 3].flatMap((p) => [
    { type: 'paragraph', text: `The end of the part before ${p}.`, sourcePage: p },
    { type: 'heading', level: 2, text: `${p} Part ${'abc'[p - 1]}`, sourcePage: p },
    { type: 'paragraph', text: 'Text.', sourcePage: p },
  ]);
  const toc = [{ level: 1, page: 1, title: 'The Standard' }, ...[1, 2, 3].map((p) => ({ level: 2, page: p, title: `${p} Part ${'abc'[p - 1]}` }))];
  const chapters = engine.buildChaptersFromToc(toc, blocks);
  const last = chapters[chapters.length - 1];
  assert.equal(last.title, '3 Part c');
  assert.equal(last.blocks[0].text, '3 Part c'); // not the end of the part before, on the same page
  assert.equal(chapters.flatMap((c) => c.blocks).length, blocks.length);
});

t('L7 the count', () => {
  const pages = [page(1, [line('All of it.', 100)]), { ...page(2, []), scan: true }, { ...page(3, []), failed: true }];
  const { report } = layoutPages(pages);
  assert.deepEqual([report.missing, report.picturePages, report.failedPages], [0, [2], [3]]);
  // Drawn twice to look bold: said once.
  assert.deepEqual(texts(run(page(1, [line('Bold.', 100), line('Bold.', 100.4, { x: 72.3 })])).blocks), ['Bold.']);
});

t('L9 figures', () => {
  const at = (graphics, lines) => ({ ...page(1, lines), graphics });
  const prose = Array.from({ length: 6 }, (_, i) => line(full(`Prose ${'abcdef'[i]}`), 500 + 12 * i));
  const figures = (p) => layoutPages([p]).blocks.filter((b) => b.type === 'figure');
  const axis = [line('Year', 310, { x: 200, size: 8 }), line('100', 150, { x: 82, size: 8 })];
  const p = at([[100, 100, 250, 295, 'drawing'], [280, 100, 420, 295, 'drawing']], [line('The text ends.', 60), ...axis, line('Figure 1. Two charts.', 335), ...prose]);
  const { blocks, report } = layoutPages([p]);
  assert.deepEqual(blocks.map((b) => b.type), ['paragraph', 'figure', 'paragraph', 'paragraph']);
  assert.equal(blocks[1].sourceText, '100\nYear'); // the words of the chart leave the text and are kept
  assert.ok(blocks[1].box[0] < 82 && blocks[1].box[2] > 420 && blocks[1].box[3] <= 325);
  assert.equal(blocks[2].text, 'Figure 1. Two charts.');
  assert.equal(report.missing, 0);
  // A sentence goes on after the figure and its caption.
  const across = at([[100, 100, 250, 295, 'image']], [line(full('The sentence has also'), 60), line('Figure 1. A chart.', 315), line('gone on here.', 345), ...prose]);
  assert.match(texts(layoutPages([across]).blocks)[0], /^The sentence has also.* gone on here\.$/);
  // So it does after a chart with a title above it; a new sentence, or text right below a heading, does not.
  const cut = (next, chart = [line('SOURCE: A report.', 130, { size: 8 }), line('A example.org', 150, { size: 8 })]) => run(
    page(1, [...prose, line(full('The sentence has also'), 760)]),
    page(2, [line('Exports by Country', 90, { size: 14, style: 1 }), ...chart, line(next, 200), ...prose]),
  ).blocks.map((b) => b.text);
  assert.ok(cut('gone on here.').some((x) => /^The sentence has also.* gone on here\.$/.test(x)), 'whole across a titled chart');
  assert.ok(cut('gone on here.').includes('Exports by Country'), 'the title stays a heading');
  assert.ok(cut('Another one.').includes('Another one.') || !cut('Another one.').some((x) => /has also.*Another one/.test(x)));
  assert.ok(!cut('gone on here.', []).some((x) => /has also.*gone on here/.test(x)), 'a real heading ends the paragraph');
  // A frame around text, a table's lines and a coloured page are no figures; nor is a sentence a caption.
  assert.equal(figures(at([[70, 480, 480, 570, 'drawing']], prose)).length, 0);
  assert.equal(figures(at([[100, 100, 400, 295, 'drawing']], [line('Table 2. Prices', 310), ...prose])).length, 0);
  assert.equal(figures(at([[0, 0, 612, 792, 'image']], prose.concat(prose.map((l) => ({ ...l, y: l.y - 200 }))))).length, 0);
  assert.equal(figures(at([[70, 480, 480, 570, 'drawing']], [line('Figure 3 shows a thing', 470), ...prose])).length, 0);
  // A photograph needs no caption.
  assert.equal(figures(at([[100, 100, 400, 295, 'image']], prose)).length, 1);
});

t('L7 characters that cannot be read are said, with their pages', () => {
  const { blocks, report } = run(
    page(1, [line('Communist China -\x1f\x1e\x1d and more words here.', 100)]),
    page(2, [line('All of this can be read.', 100)]),
  );
  assert.deepEqual(report.unreadable, { count: 3, pages: [1] });
  assert.equal(report.missing, 0);
  assert.ok(blocks[0].text.includes('-⟨?⟩⟨?⟩⟨?⟩ and more'), blocks[0].text);
  const said = describeLosses({ picturePages: [], failedPages: [], missing: 0, unreadable: report.unreadable });
  assert.equal(said, '3 characters could not be read and show as ⟨?⟩ (page 1).');
});

t('L8 the kept file', () => {
  const id = 'book-1';
  assert.equal(bookFiles.keepSource(id, Buffer.from('%PDF-'), 'My Book.PDF'), 'source.pdf');
  assert.equal(fs.readFileSync(bookFiles.sourcePath(id), 'utf8'), '%PDF-');
  const picture = { name: `${'a1'.repeat(12)}.png`, data: Buffer.from('png') };
  bookFiles.keepFigures(id, [picture, { name: '../x.png', data: picture.data }]);
  assert.equal(bookFiles.figureUrl(id, picture.name), `data:image/png;base64,${picture.data.toString('base64')}`);
  assert.equal(bookFiles.figureUrl(id, '../source.pdf'), null);
  bookFiles.removeFiles(id);
  assert.equal(bookFiles.figureUrl(id, picture.name), null);
  assert.equal(bookFiles.sourcePath(id), null);
  assert.equal(bookFiles.keepSource('../up', Buffer.from('x'), 'a.pdf'), null);
  assert.equal(bookFiles.sourcePath('..'), null);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nPDF LAYOUT: ${passed} passed`);
