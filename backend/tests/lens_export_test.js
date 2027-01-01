'use strict';
/**
 * Export the Lens Reading as Markdown, PDF or EPUB (docs/LENS_EXPORT.md).
 *
 * L1 the model: anchors on source paragraphs, Source links that carry them, an end marker per
 *    unsourced sentence, the fallback flags
 * L2 Markdown with the original: notice, parts, headings, marks, math as written, escaping,
 *    code fences, nested lists, † on exactly the unsourced sentences, every link's anchor exists
 * L3 Markdown without the original: citations instead of links, no Original text part
 * L4 EPUB: mimetype first and stored, container -> OPF, manifest and spine agree with the files,
 *    every XHTML file well-formed, every internal link lands on an id, nav lists every chapter;
 *    without the original there are no source files
 * L5 PDF HTML: every internal link lands on an id; paper size from the locale
 * L6 the route: bad format 400, unknown book 404, no Lens 409, Markdown and EPUB saved to the
 *    export folder under free names, a PDF with no sidecar 503 and nothing left behind
 *
 * L7 the reader's own paragraphs (chunk 4a)
 * L8 highlights and notes (chunk 4b): marks, note references and notes per chapter, unplaced
 *    notes, links landing; nothing changes without the option
 * L9 edited paragraphs: the words the reader added or changed are marked (Markdown and EPUB
 *    <ins>, a formula whole), the notice says so, a highlight over them keeps both; an edit
 *    without what DunneLens wrote (`ai`) is only "(edited)"
 * L10 chapter titles with Markdown and LaTeX: headings keep the emphasis (Markdown keeps $…$,
 *    PDF, EPUB and DunneNote set formulas in ordinary characters); contents, page names, link
 *    tooltips and citations are plain text
 * L11 the distilled version: a part before the Lens Reading, each fact with links that land on its
 *    Lens blocks (paragraph, list, table), an old one says so and keeps a fact whose block is gone;
 *    without the option, or without any, the files are as before
 *
 * The PDF layout itself needs the sidecar: lens_export_pdf_test.js.
 */

const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const AdmZip = require('adm-zip');

const EXPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-lens-export-'));
process.env.DUNNELENS_EXPORT_DIR = EXPORT_DIR;

const { getDatabase } = require('../db/database');
const app = require('../server');
const { buildLensModel } = require('../services/export/lensModel');
const { renderMarkdown } = require('../services/export/lensFiles/markdown');
const { renderEpub } = require('../services/export/lensFiles/epub');
const { buildPdfHtml, paperFor } = require('../services/export/lensFiles/pdf');

/** Snapshots shaped like the API's (as in dunnenote_export_test.js). */
function snapshots() {
  const book = { id: 'bk', title: 'The Test: Book', author: 'Ana Ñúñez', bibliographic: { language: 'en' } };
  const srcBlocks = [
    { id: 'b1', type: 'heading', level: 1, text: 'Part One' },
    { id: 'b2', type: 'paragraph', text: '“Did you hear that?” asked the clerk, quite loudly.' },
    { id: 'b3', type: 'paragraph', text: 'The second paragraph has **bold** words and $x^2$ in it, at $5 and $10 a * b.' },
    { id: 'b4', type: 'quote', text: 'A quoted line.' },
    { id: 'b5', type: 'code', text: 'let a = 1;\n\nlet b = 2;' },
    { id: 'b6', type: 'separator' },
    { id: 'b7', type: 'list', ordered: true, items: ['first', { type: 'paragraph', text: 'second' }] },
    { id: 'b7b', type: 'list', ordered: false, depth: 1, items: ['nested'] },
    { id: 'b8', type: 'paragraph', text: '# Not a heading <b>and not HTML</b> 東京の雨。' },
  ];
  return new Map(Object.entries({
    '/api/books/bk': { book },
    '/api/books/bk/chapters': { chapters: [{ id: 'c1', number: 1, title: 'I' }, { id: 'c2', number: 2, title: 'II' }] },
    '/api/chapters/c1': { chapter: { id: 'c1', title: 'I', canonical_blocks: srcBlocks } },
    '/api/chapters/c2': { chapter: { id: 'c2', title: 'II', content: 'Plain first.\n\nPlain second.' } },
    '/api/smart-chapters/book/bk': { chapters: [{ id: 's1', title: 'Lens One' }, { id: 's2', title: 'Lens Two' }, { id: 's3', title: 'Not written' }] },
    '/api/smart-chapters/s1': {
      smartChapter: {
        id: 's1', title: 'Lens One',
        metadata: { canonicalBlocks: [
          { type: 'heading', level: 1, text: 'A heading' },
          { type: 'paragraph', text: 'The clerk shouted [Source 1]. Gregor *answered* [Source 2, Source 3]. Nobody knows why [Sources 4, 5].' },
          { type: 'paragraph', text: 'This paragraph was not grounded. See [the site](https://example.org/a_(b)).' },
        ] },
      },
    },
    '/api/smart-chapters/s1/provenance?expand=chunks': {
      paragraphs: [
        { paragraph_index: 0, grounded: true, segments: [
          { sentence_start: 0, sentence_end: 1, chunk_id: 'k1', chunk_ids: ['k1'] },
        ] },
        { paragraph_index: 1, grounded: false, segments: [{ sentence_start: 0, sentence_end: 0, chunk_id: 'k2' }] },
      ],
      chunks: { k1: { id: 'k1', chapter_id: 'c1', block_ids: ['b2', 'b3'] }, k2: { id: 'k2', chapter_id: 'c1', block_ids: ['b3'] } },
    },
    '/api/smart-chapters/s2': { smartChapter: { id: 's2', title: 'Lens Two', content: 'Only content.', metadata: { fell_back: true, duplicate: true } } },
    '/api/smart-chapters/s3': { smartChapter: { id: 's3', title: 'Not written', content: '', metadata: {} } },
  }));
}

/**
 * Strict enough well-formedness for our own output: tags balance, attributes are quoted, the only
 * entities are XML's own, no raw `<` or `&` in text.
 */
function assertWellFormed(xml, name) {
  const body = xml.replace(/^<\?xml[^>]*\?>\s*/, '').replace(/^<!DOCTYPE html>\s*/, '');
  const stack = [];
  const re = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>|<|&(?!(?:amp|lt|gt|quot|apos);)/g;
  let m;
  while ((m = re.exec(body))) {
    if (!m[2]) assert.fail(`${name}: stray "${m[0]}" at ${m.index}: …${body.slice(Math.max(0, m.index - 40), m.index + 40)}…`);
    if (m[4]) continue; // self-closing
    if (m[1]) assert.equal(stack.pop(), m[2], `${name}: </${m[2]}> closes the wrong element`);
    else stack.push(m[2]);
  }
  assert.deepEqual(stack, [], `${name}: unclosed ${stack.join(', ')}`);
  const lint = spawnSync('xmllint', ['--noout', '-'], { input: xml });
  if (!lint.error) assert.equal(lint.status, 0, `${name}: xmllint says ${lint.stderr}`);
}

const ids = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));

async function run() {
  console.log('=== lens_export_test.js ===');
  const snaps = snapshots();
  const model = buildLensModel((p) => snaps.get(p), 'bk');

  console.log('L1: the model');
  assert.equal(buildLensModel(() => undefined, 'nope'), null);
  assert.deepEqual(model.lens.map((c) => c.title), ['Lens One', 'Lens Two']);
  assert.equal(model.lens[1].fellBack, true);
  assert.equal(model.lens[1].duplicate, true);
  const c1 = model.sources[0].blocks.filter((b) => b.anchor).map((b) => b.anchor);
  assert.deepEqual(c1, ['src-c1-p1', 'src-c1-p2', 'src-c1-p3']);
  const links = model.lens[0].blocks.flatMap((b) => b.spans || []).filter((s) => s.link);
  assert.equal(links.length, 1);
  assert.deepEqual(links[0], {
    link: { page: 'src:c1', anchor: 'src-c1-p1', chapterTitle: 'I', para: 1, opening: 'Did you hear that?” asked the…' },
    label: 'Source ¶1',
  });
  const ends = [...model.lens.flatMap((c) => c.blocks)].flatMap((b) => b.spans || []).filter((s) => s.unsourcedEnd).length;
  assert.equal(ends, model.stats.unsourcedSentences);
  assert.equal(model.stats.unsourcedSentences, 4); // "Nobody knows why", both of paragraph 2, "Only content."

  console.log('L1b: a passage shared by short chapters has a link to each');
  {
    // A passage shared by a titled and an untitled short poem (chunkChapters.js).
    const s = snapshots();
    s.get('/api/chapters/c2').chapter = { id: 'c2', title: 'II', canonical_blocks: [{ id: 'd1', type: 'paragraph', text: 'A call in the crowd.' }] };
    s.get('/api/smart-chapters/s1/provenance?expand=chunks').chunks.k1.chapters = [
      { id: 'c1', title: 'I', firstLine: null, blockIds: ['b3'] },
      { id: 'c2', title: null, firstLine: 'A call in the crowd.', blockIds: ['d1'] },
    ];
    const shared = buildLensModel((q) => s.get(q), 'bk');
    const both = shared.lens[0].blocks.flatMap((b) => b.spans || []).filter((x) => x.link);
    assert.deepEqual(both.map((x) => [x.label, x.link.page, x.link.anchor]), [
      ['Source ¶2', 'src:c1', 'src-c1-p2'], ['Source ¶1', 'src:c2', 'src-c2-p1'],
    ]);
    assert.match(renderMarkdown(shared, { includeOriginal: true }), /\[Source ¶2\]\(#src-c1-p2 "I"\) \[Source ¶1\]\(#src-c2-p1 "II"\)/);
  }

  console.log('L2: Markdown with the original');
  const md = renderMarkdown(model, { includeOriginal: true });
  assert.ok(md.startsWith('# The Test: Book\n\n*by Ana Ñúñez*\n\n> Lens Reading: written by DunneLens from the original'));
  assert.ok(md.includes('A sentence ending in † has no source in the original.'));
  assert.ok(md.includes('\n# Lens Reading\n') && md.includes('\n# Original text\n'));
  assert.ok(md.includes('\n## Lens One\n') && md.includes('\n### A heading\n') && md.includes('\n### Part One\n'));
  assert.ok(md.includes('The clerk shouted. Gregor *answered*. [Source ¶1](#src-c1-p1 "I") Nobody knows why.†'), md);
  assert.equal((md.match(/†/g) || []).length - 1, model.stats.unsourcedSentences, 'one † per unsourced sentence, plus the notice');
  assert.ok(md.includes('[the site](<https://example.org/a_(b)>)'));
  assert.ok(md.includes('> Fallback text: the model could not write distinct text'));
  assert.ok(md.includes('has **bold** words and $x^2$ in it, at \\$5 and \\$10 a \\* b.'), 'math as written, "$5 and $10" is text');
  assert.ok(md.includes('<a id="src-c1-p3"></a>\\# Not a heading \\<b\\>and not HTML\\</b\\> 東京の雨。'));
  assert.ok(md.includes('*A quoted line.*'));
  assert.ok(md.includes('```\nlet a = 1;\n\nlet b = 2;\n```'));
  assert.ok(md.includes('\n* * *\n'));
  assert.ok(md.includes('1. first\n2. second\n   - nested'), 'lists nest under their item');
  for (const [, anchor] of md.matchAll(/\]\(#([^ )]+)/g)) assert.ok(md.includes(`<a id="${anchor}"></a>`), `anchor ${anchor} exists`);

  console.log('L3: Markdown without the original');
  const mdLens = renderMarkdown(model, { includeOriginal: false });
  assert.ok(!mdLens.includes('#src-') && !mdLens.includes('<a id='));
  assert.ok(!mdLens.includes('# Original text') && !mdLens.includes('Part One'));
  assert.ok(mdLens.includes('Gregor *answered*. (Source: I, ¶1) Nobody knows why.†'));
  assert.ok(mdLens.includes('names the chapter and paragraph of the original'));

  console.log('L4: EPUB');
  for (const includeOriginal of [true, false]) {
    const zip = new AdmZip(renderEpub(model, { includeOriginal, now: new Date('2026-12-04T10:00:00.123Z') }));
    const entries = zip.getEntries();
    assert.equal(entries[0].entryName, 'mimetype');
    assert.equal(entries[0].header.method, 0, 'mimetype is stored');
    assert.equal(entries[0].getData().toString(), 'application/epub+zip');
    const read = (n) => zip.getEntry(n)?.getData().toString('utf8');
    assert.ok(read('META-INF/container.xml').includes('full-path="OEBPS/content.opf"'));
    const opf = read('OEBPS/content.opf');
    assertWellFormed(opf, 'content.opf');
    assert.ok(opf.includes('<dc:title>The Test: Book (Lens Reading)</dc:title>'));
    assert.ok(opf.includes('<dc:creator>Ana Ñúñez</dc:creator>') && opf.includes('<dc:language>en</dc:language>'));
    assert.ok(opf.includes('<meta property="dcterms:modified">2026-12-04T10:00:00Z</meta>'));
    assert.match(opf, /urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/);
    const manifest = new Map([...opf.matchAll(/<item id="([^"]+)" href="([^"]+)"/g)].map((m) => [m[1], m[2]]));
    const files = entries.map((e) => e.entryName).filter((n) => n.startsWith('OEBPS/')).map((n) => n.slice(6)).filter((n) => n !== 'content.opf');
    assert.deepEqual([...manifest.values()].sort(), files.sort(), 'the manifest lists exactly the files');
    const spine = [...opf.matchAll(/<itemref idref="([^"]+)"/g)].map((m) => manifest.get(m[1]));
    assert.ok(spine.every(Boolean), 'every spine entry is in the manifest');
    assert.equal(spine.some((f) => f.startsWith('src-')), includeOriginal);
    const docs = new Map(files.filter((f) => f.endsWith('.xhtml')).map((f) => [f, read(`OEBPS/${f}`)]));
    for (const [f, x] of docs) assertWellFormed(x, f);
    let internal = 0;
    for (const [f, x] of docs) {
      for (const [, href] of x.matchAll(/href="([^"]+)"/g)) {
        if (/^https?:/.test(href) || href === 'lens.css') continue;
        const [file, frag] = href.split('#');
        const target = docs.get(file || f);
        assert.ok(target, `${f}: ${href} names a file in the book`);
        if (frag) assert.ok(ids(target).has(frag), `${f}: ${href} lands on an id`);
        internal += 1;
      }
    }
    assert.ok(internal >= 4, 'nav and Source links checked');
    const nav = docs.get('nav.xhtml');
    for (const t of ['Lens One', 'Lens Two']) assert.ok(nav.includes(`>${t}</a>`), `nav lists ${t}`);
    assert.equal(nav.includes('>Original text</a>'), includeOriginal);
    const lens1 = docs.get('lens-001.xhtml');
    assert.ok(lens1.includes('<span class="unsourced">Nobody knows why.</span><span class="dagger">†</span>'));
    assert.equal(lens1.includes('<a class="src" href="src-001.xhtml#src-c1-p1" title="I">Source ¶1</a>'), includeOriginal);
    assert.equal(lens1.includes('<span class="src">(Source: I, ¶1)</span>'), !includeOriginal);
  }

  console.log('L5: PDF HTML and paper');
  const html = buildPdfHtml(model, { includeOriginal: true });
  const known = ids(html);
  for (const [, frag] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(known.has(frag), `#${frag} lands on an id`);
  assert.ok(html.includes('<code class="math">$x^2$</code>'));
  assert.ok(!buildPdfHtml(model, { includeOriginal: false }).includes('href="#'));
  assert.equal(paperFor('en-US'), 'letter');
  assert.equal(paperFor('fr-CA'), 'letter');
  assert.equal(paperFor('en-GB'), 'a4');
  assert.equal(paperFor('de'), 'a4');

  console.log('L7: the reader\'s own paragraphs (chunk 4a)');
  {
    const s = snapshots();
    const blocks = s.get('/api/smart-chapters/s1').smartChapter.metadata.canonicalBlocks;
    s.get('/api/smart-chapters/s1').smartChapter.metadata.canonicalBlocks = [
      ...blocks,
      { type: 'paragraph', text: 'My own *view* of it.', origin: 'yours' },
      { type: 'paragraph', text: 'Did you hear that?', origin: 'quoted', source: { chapterId: 'c1', blockId: 'b2' } },
      { type: 'paragraph', text: 'Edited words here. And more.', origin: 'edited' },
    ];
    s.get('/api/smart-chapters/s1/provenance?expand=chunks').paragraphs.push(
      { paragraph_index: 4, grounded: true, segments: [], source_chunk_ids: ['k2'] },
    );
    const m = buildLensModel((p) => s.get(p), 'bk');
    assert.equal(m.stats.yourParagraphs, 1);
    assert.equal(m.stats.unsourcedSentences, model.stats.unsourcedSentences, 'no † for the reader\'s paragraphs');
    const out = renderMarkdown(m, { includeOriginal: true });
    assert.ok(out.includes('My own *view* of it. ‡'), out);
    assert.ok(out.includes('> Did you hear that? [Source ¶1](#src-c1-p1 "I")'), 'quoted, with its source');
    assert.ok(out.includes('Edited words here. And more. [Source ¶2](#src-c1-p2 "I") *(edited)*'));
    assert.ok(out.includes('in your own words'));
    const page = new AdmZip(renderEpub(m, { includeOriginal: true })).getEntry('OEBPS/lens-001.xhtml').getData().toString('utf8');
    assertWellFormed(page, 'lens-001.xhtml (edited)');
    assert.ok(page.includes('<p class="yours">My own <em>view</em> of it. <span class="yours-mark">‡</span></p>'), page);
    assert.ok(page.includes('<blockquote class="quoted"><p>Did you hear that?'));
    // Unedited chapters render exactly as before (the DunneNote export relies on it).
    assert.equal(renderMarkdown(model, { includeOriginal: true }), md);
  }

  console.log('L9: the reader\'s edits marked');
  {
    const s = snapshots();
    const blocks = s.get('/api/smart-chapters/s1').smartChapter.metadata.canonicalBlocks;
    const ai = { block: { type: 'paragraph', text: 'Cats can make taurine, as $x^2$ shows.' }, row: null };
    s.get('/api/smart-chapters/s1').smartChapter.metadata.canonicalBlocks = [
      ...blocks,
      { id: 'e1', type: 'paragraph', text: 'Cats can never make taurine, as $y^2$ shows.', origin: 'edited', ai },
    ];
    s.set('/api/books/bk/annotations', { annotations: [
      { id: 'h1', smartChapterId: 's1', status: 'anchored', colour: 'green', font: 'reading', note: '', quote: 'never make',
        ranges: [{ blockId: 'e1', start: 9, end: 19, text: 'never make' }] },
    ] });
    const m = buildLensModel((p) => s.get(p), 'bk');
    assert.equal(m.stats.editedParagraphs, 1);
    const out = renderMarkdown(m, { includeOriginal: true });
    assert.ok(out.includes('Cats can <ins>never</ins> make taurine, as <ins>$y^2$</ins> shows. *(edited)*'), out);
    assert.ok(out.includes('the underlined words are the ones you added or changed'));
    const page = new AdmZip(renderEpub(m, { includeOriginal: true })).getEntry('OEBPS/lens-001.xhtml').getData().toString('utf8');
    assertWellFormed(page, 'lens-001.xhtml (marked edits)');
    assert.ok(page.includes('Cats can <ins>never</ins> make taurine, as <ins><code class="math">$y^2$</code></ins> shows.'), page);
    assert.ok(buildPdfHtml(m, { includeOriginal: true }).includes('<ins>never</ins>'));
    // With highlights: the highlighted words keep their mark, inside the highlight.
    const mh = buildLensModel((p) => s.get(p), 'bk', { annotations: true });
    assert.equal(mh.stats.highlights, 1);
    assert.ok(renderMarkdown(mh, { includeOriginal: true }).includes('Cats can <mark><ins>never</ins></mark> <mark>make</mark> taurine'));
    // An edit saved before `ai` existed, with no history to read it from: "(edited)" only.
    delete s.get('/api/smart-chapters/s1').smartChapter.metadata.canonicalBlocks.at(-1).ai;
    const m0 = buildLensModel((p) => s.get(p), 'bk');
    assert.equal(m0.stats.editedParagraphs, undefined);
    const out0 = renderMarkdown(m0, { includeOriginal: true });
    assert.ok(out0.includes('Cats can never make taurine, as $y^2$ shows. *(edited)*'), out0);
    assert.ok(!out0.includes('<ins>') && !out0.includes('underlined words'));
  }

  console.log('L10: chapter titles with emphasis and formulas');
  {
    const s = snapshots();
    s.get('/api/chapters/c1').chapter.title = 'The *Halcyon* ($L_2$)';
    s.get('/api/books/bk/chapters').chapters[0].title = 'The *Halcyon* ($L_2$)';
    s.get('/api/smart-chapters/s1').smartChapter.title = 'Recall, $F_\\beta$ and **more**';
    const m = buildLensModel((p) => s.get(p), 'bk');
    assert.equal(m.sources[0].title, 'The Halcyon (L₂)');
    assert.equal(m.lens[0].title, 'Recall, Fᵦ and more');
    const links = m.lens[0].blocks.flatMap((b) => b.spans || []).filter((x) => x.link);
    assert.ok(links.length && links.every((x) => x.link.chapterTitle === 'The Halcyon (L₂)'));

    const out = renderMarkdown(m, { includeOriginal: true });
    assert.ok(out.includes('## Recall, $F_\\beta$ and **more**'), out);
    assert.ok(out.includes('## The *Halcyon* ($L_2$)'), out);
    assert.ok(out.includes('"The Halcyon (L₂)")'), out);
    assert.ok(renderMarkdown(m, { includeOriginal: false }).includes('(Source: The Halcyon (L₂), ¶'));

    const zip = new AdmZip(renderEpub(m, { includeOriginal: true }));
    const text = (n) => zip.getEntry(`OEBPS/${n}`).getData().toString('utf8');
    assert.ok(text('lens-001.xhtml').includes('<h2>Recall, Fᵦ and <strong>more</strong></h2>'));
    assert.ok(text('lens-001.xhtml').includes('<title>Recall, Fᵦ and more</title>'));
    assert.ok(text('src-001.xhtml').includes('<h2>The <em>Halcyon</em> (L₂)</h2>'));
    // The contents list is plain text: no Markdown or LaTeX signs.
    assert.ok(text('nav.xhtml').includes('>Recall, Fᵦ and more</a>') && text('nav.xhtml').includes('>The Halcyon (L₂)</a>'));
    assert.ok(!/[*$\\]/.test(text('nav.xhtml')));

    const pdf = buildPdfHtml(m, { includeOriginal: true });
    assert.ok(pdf.includes('<h2>Recall, Fᵦ and <strong>more</strong></h2>') && pdf.includes('<h2>The <em>Halcyon</em> (L₂)</h2>'));
    assert.ok(pdf.includes('title="The Halcyon (L₂)"'));

    const { buildNotebookDoc } = require('../services/export/notebookExportService');
    const nb = buildNotebookDoc((p) => s.get(p), 'bk');
    const pages = nb.doc.sections.flatMap((sec) => sec.pages);
    assert.deepEqual(pages.map((p) => p.name).slice(0, 1), ['Recall, Fᵦ and more']);
    assert.ok(pages.some((p) => p.name === 'The Halcyon (L₂)'));
    const heading = pages[0].blocks[0].spans;
    assert.equal(heading.map((x) => x.text).join(''), 'Recall, Fᵦ and more');
    assert.deepEqual(heading.filter((x) => x.marks), [{ text: 'more', marks: ['strong'] }]);
  }

  console.log('L8: highlights and notes (chunk 4b)');
  {
    const s = snapshots();
    s.set('/api/books/bk/annotations', { annotations: [
      { id: 'a2', smartChapterId: 's1', status: 'anchored', colour: 'green', font: 'sans', note: '', quote: 'heading',
        ranges: [{ blockId: 'lp-i0', start: 2, end: 9, text: 'heading' }] },
      { id: 'a1', smartChapterId: 's1', status: 'anchored', colour: 'yellow', font: 'italic', note: 'Line one\nLine two', quote: 'Gregor answered',
        ranges: [{ blockId: 'lp-i1', start: 19, end: 34, text: 'Gregor answered' }] },
      { id: 'a4', smartChapterId: 's1', status: 'moved', colour: 'pink', font: 'mono', note: 'web', quote: 'the site',
        ranges: [{ blockId: 'lp-i2', start: 37, end: 45, text: 'the site' }] },
      { id: 'a3', smartChapterId: 's1', status: 'orphaned', colour: 'blue', font: 'reading', note: 'Lost note', quote: 'Words long gone',
        ranges: [{ blockId: 'lp-i9', start: 0, end: 15, text: 'Words long gone' }] },
    ] });
    // Without the option (the DunneNote export) nothing changes.
    assert.equal(renderMarkdown(buildLensModel((p) => s.get(p), 'bk'), { includeOriginal: true }), md);
    const m = buildLensModel((p) => s.get(p), 'bk', { annotations: true });
    assert.equal(m.stats.highlights, 3);
    assert.equal(m.stats.notes, 2);
    assert.deepEqual(m.unplaced, [{ quote: 'Words long gone', note: 'Lost note', chapterTitle: 'Lens One' }]);
    assert.deepEqual(m.lens[0].notes, [{ n: 1, note: 'Line one\nLine two' }, { n: 2, note: 'web' }]);
    const out = renderMarkdown(m, { includeOriginal: true });
    assert.ok(out.includes('### A <mark>heading</mark>'), out);
    assert.ok(out.includes('The clerk shouted. <mark>Gregor</mark> <mark>*answered*</mark>[^1]. [Source ¶1]'), out);
    assert.ok(out.includes('See <mark>[the site](<https://example.org/a_(b)>)</mark>[^2].'), out);
    assert.ok(out.includes('[^1]: Line one\n    Line two\n\n[^2]: web'), out);
    assert.ok(out.includes('## Unplaced notes') && out.includes('> Words long gone\n\nLost note'));
    assert.ok(out.includes('a number after a passage leads to your note'));
    const zip = new AdmZip(renderEpub(m, { includeOriginal: true }));
    const page = zip.getEntry('OEBPS/lens-001.xhtml').getData().toString('utf8');
    assertWellFormed(page, 'lens-001.xhtml (annotated)');
    assert.ok(page.includes('<span class="hl hl-yellow f-italic">Gregor </span><span class="hl hl-yellow f-italic"><em>answered</em></span><sup class="noteref"><a id="ref-1" href="#note-1">1</a></sup>.'), page);
    assert.ok(page.includes('<p class="note" id="note-1"><a href="#ref-1">1.</a> Line one<br/>Line two</p>'));
    for (const [, frag] of page.matchAll(/href="#([^"]+)"/g)) assert.ok(ids(page).has(frag), `#${frag} lands on an id`);
    const unplaced = zip.getEntry('OEBPS/lens-zzz-unplaced.xhtml').getData().toString('utf8');
    assertWellFormed(unplaced, 'lens-zzz-unplaced.xhtml');
    assert.ok(zip.getEntry('OEBPS/nav.xhtml').getData().toString('utf8').includes('>Unplaced notes</a>'));
    const pdfHtml = buildPdfHtml(m, { includeOriginal: true });
    for (const [, frag] of pdfHtml.matchAll(/href="#([^"]+)"/g)) assert.ok(ids(pdfHtml).has(frag), `pdf #${frag} lands on an id`);
    assert.ok(pdfHtml.includes('id="unplaced-notes"'));
  }

  console.log('L11: the distilled version');
  {
    const s = snapshots();
    s.get('/api/smart-chapters/s1').smartChapter.metadata.canonicalBlocks.push(
      { id: 'li', type: 'list', ordered: false, items: ['One thing.', 'Another thing.'] },
      { id: 'tb', type: 'table', headers: ['A', 'B'], rows: [['1', '2']] },
    );
    const base = buildLensModel((p) => s.get(p), 'bk');
    const plain = renderMarkdown(base, { includeOriginal: true });
    const fact = (topic, text, ...blocks) => ({ topic, text, from: blocks.map((block) => ({ block, k: 0 })) });
    s.set('/api/smart-chapters/s1/distilled', { available: true, state: 'stale', distilled: { words: 20, lens_words: 60, items: [
      fact('The clerk', 'The clerk *shouted*, at $5.', 'lp-i1', 'lp-i1'),
      fact('The clerk', 'There are two things, $x^2$.', 'li', 'tb'),
      fact('Gone', 'Its sentence was deleted.', 'no-such-block'),
    ] } });
    s.set('/api/smart-chapters/s2/distilled', { available: true, state: 'none', distilled: null });

    // Not asked for (the DunneNote export): the same model and file.
    assert.deepEqual(buildLensModel((p) => s.get(p), 'bk'), base);
    const m = buildLensModel((p) => s.get(p), 'bk', { distilled: true });
    assert.equal(m.stats.distilledChapters, 1);

    for (const includeOriginal of [true, false]) {
      const out = renderMarkdown(m, { includeOriginal });
      assert.ok(out.indexOf('# Distilled version\n') < out.indexOf('# Lens Reading\n') && out.includes('# Distilled version\n\n## Lens One\n\n> The Lens Reading of this chapter has changed since'), out);
      assert.ok(out.includes('### The clerk\n\n- The clerk *shouted*, at \\$5. [Lens ¶1](#lens-s1-lp-i1)\n- There are two things, $x^2$. [Lens ¶3](#lens-s1-li) [Lens table](#lens-s1-tb)\n\n### Gone\n\n- Its sentence was deleted.\n'), out);
      assert.ok(out.includes('<a id="lens-s1-lp-i1"></a>The clerk shouted.') && out.includes('- <a id="lens-s1-li"></a>One thing.'), out);
      assert.ok(out.includes('It has 1 of the 2 chapters.'));
      assert.ok(!out.includes('undefined'));
      for (const [, anchor] of out.matchAll(/\]\(#([^ )]+)/g)) assert.ok(out.includes(`<a id="${anchor}"></a>`), `anchor ${anchor} exists`);

      const html = buildPdfHtml(m, { includeOriginal });
      const all = [...html.matchAll(/\sid="([^"]+)"/g)].map((x) => x[1]);
      assert.equal(new Set(all).size, all.length, 'no id twice');
      for (const [, frag] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(all.includes(frag), `pdf #${frag} lands on an id`);
      assert.ok(html.includes('<h1 class="part">Distilled version</h1>'));

      const zip = new AdmZip(renderEpub(m, { includeOriginal }));
      const text = (n) => zip.getEntry(`OEBPS/${n}`).getData().toString('utf8');
      const facts = text('facts-001.xhtml');
      for (const n of ['facts-001.xhtml', 'part-distilled.xhtml', 'lens-001.xhtml', 'nav.xhtml', 'content.opf']) assertWellFormed(text(n), n);
      const hrefs = [...facts.matchAll(/href="([^"#]+)#([^"]+)"/g)];
      assert.equal(hrefs.length, 3);
      for (const [, file, frag] of hrefs) assert.ok(ids(text(file)).has(frag), `${file}#${frag} lands on an id`);
      assert.match(text('nav.xhtml'), /part-distilled\.xhtml[\s\S]*facts-001\.xhtml[\s\S]*part-lens\.xhtml/);
    }

    // Asked for, but no chapter has one: no empty part, and the file is as before.
    s.delete('/api/smart-chapters/s1/distilled');
    const none = buildLensModel((p) => s.get(p), 'bk', { distilled: true });
    assert.equal(none.stats.distilledChapters, 0);
    assert.equal(renderMarkdown(none, { includeOriginal: true }), plain);
  }

  console.log('L6: the route');
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (id, body) => fetch(`${base}/api/books/${id}/export/lens`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const db = getDatabase();
  const stamp = Date.now();
  const bookId = `test-lens-export-${stamp}`;
  const emptyId = `test-lens-export-empty-${stamp}`;
  try {
    const now = new Date().toISOString();
    for (const [id, title] of [[bookId, 'Lens/Export: Test'], [emptyId, 'No Lens Yet']]) {
      db.prepare(
        `INSERT INTO books (id, title, author, description, content_type, status, created_at, updated_at, original_filename)
         VALUES (?, ?, 'A. Writer', '', 'novel', 'active', ?, ?, 'x.epub')`,
      ).run(id, title, now, now);
      db.prepare(
        `INSERT INTO chapters (id, book_id, number, title, content, word_count, created_at, updated_at)
         VALUES (?, ?, 1, 'One', 'The fog lay thick.', 4, ?, ?)`,
      ).run(`${id}-ch`, id, now, now);
    }
    db.prepare(
      `INSERT INTO smart_chapters (id, book_id, sequence, title, status, planned_source_section_ids, content, created_at, updated_at)
       VALUES (?, ?, 1, 'Lens One', 'completed', '[]', 'Fog. He ran.', ?, ?)`,
    ).run(`${bookId}-sc`, bookId, now, now);

    assert.equal((await post(bookId, { format: 'html' })).status, 400);
    assert.equal((await post(`no-such-${stamp}`, { format: 'markdown' })).status, 404);
    const r409 = await post(emptyId, { format: 'markdown' });
    assert.equal(r409.status, 409);
    assert.equal((await r409.json()).code, 'LENS_EXPORT_EMPTY');
    assert.deepEqual(fs.readdirSync(EXPORT_DIR), []);

    const r1 = await post(bookId, { format: 'markdown', includeOriginal: true });
    const b1 = await r1.json();
    assert.equal(r1.status, 200, JSON.stringify(b1));
    assert.equal(b1.name, 'LensExport Test (Lens Reading).md');
    assert.ok(!JSON.stringify(b1).includes(os.homedir()) || os.homedir().length < 3, 'no home path in the answer');
    const saved = fs.readFileSync(path.join(EXPORT_DIR, b1.name), 'utf8');
    assert.ok(saved.includes('## Lens One') && saved.includes('# Original text') && saved.includes('The fog lay thick.'));
    const b2 = await (await post(bookId, { format: 'markdown' })).json();
    assert.equal(b2.name, 'LensExport Test (Lens Reading) (2).md', 'an earlier export is never overwritten');
    const b3 = await (await post(bookId, { format: 'epub', includeOriginal: false })).json();
    assert.equal(b3.name, 'LensExport Test (Lens Reading).epub');
    assert.equal(new AdmZip(path.join(EXPORT_DIR, b3.name)).getEntries()[0].entryName, 'mimetype');

    const sidecar = process.env.PYTHON_SIDECAR_URL;
    const dead = await new Promise((resolve) => {
      const s = require('node:net').createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    });
    process.env.PYTHON_SIDECAR_URL = `http://127.0.0.1:${dead}`;
    try {
      const r4 = await post(bookId, { format: 'pdf' });
      assert.equal(r4.status, 503);
      assert.equal((await r4.json()).code, 'LENS_EXPORT_PDF_UNAVAILABLE');
    } finally {
      if (sidecar === undefined) delete process.env.PYTHON_SIDECAR_URL;
      else process.env.PYTHON_SIDECAR_URL = sidecar;
    }
    assert.deepEqual(fs.readdirSync(EXPORT_DIR).filter((n) => n.endsWith('.pdf') || n.endsWith('.part')), [], 'a failed PDF leaves nothing');
  } finally {
    server.close();
    for (const id of [bookId, emptyId]) {
      for (const t of ['smart_chapters', 'chapters']) db.prepare(`DELETE FROM ${t} WHERE book_id = ?`).run(id);
      db.prepare('DELETE FROM books WHERE id = ?').run(id);
    }
    fs.rmSync(EXPORT_DIR, { recursive: true, force: true });
  }
  console.log('✅ lens_export_test.js passed');
}

run().catch((err) => {
  console.error('❌ lens_export_test.js failed:', err);
  fs.rmSync(EXPORT_DIR, { recursive: true, force: true });
  process.exit(1);
});
