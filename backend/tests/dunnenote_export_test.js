'use strict';
/**
 * Export as DunneNote notebook (docs/DUNNENOTE_EXPORT.md).
 *
 * T1 inline markup: emphasis, code and mathematics become marks
 * T2 the document: sections, the Lens notice, a link after each run of sentences (paragraph
 *    number and opening words), muted sentences without a source, source block types
 * T2b nested Markdown lists nest in the notebook: a run goes into its parent's last item, the
 *    parent list continues after it as one list
 * T2c an edited paragraph: the reader's added or changed words are underlined and the notice
 *    says so (the real exporter writes the underline in T5b); unedited books are unchanged
 * T3 an unknown book gives 404 and writes nothing
 * T4 end to end through the route and the real exporter: a notebook DunneNote's format accepts
 *    (schema 18, manifest, pages, links, metadata), a second export takes a new name
 * T5 the exporter refuses a broken document and leaves nothing behind
 * T6 a missing exporter is reported as such (503)
 *
 * T4 and T5 need the exporter (npm run build:notebook-exporter). The test builds it when cargo
 * is available, and otherwise says SKIPPED.
 */

const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const Database = require('better-sqlite3');

const EXPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-notebook-export-'));
process.env.DUNNELENS_EXPORT_DIR = EXPORT_DIR;

const { getDatabase } = require('../db/database');
const app = require('../server');
const svc = require('../services/export/notebookExportService');

const ROOT = path.join(__dirname, '..', '..');

/** With cargo, always build: a no-op when the binary is current, and a stale binary would miss
 *  fields the backend now sends. Without cargo, use whatever binary there is. */
function ensureExporter() {
  const cargo = spawnSync('cargo', ['--version'], { encoding: 'utf8' });
  if (cargo.status !== 0) return svc.exporterPath();
  console.log('  building the exporter if it is out of date (npm run build:notebook-exporter)…');
  const r = spawnSync('cargo', ['build', '--release', '--locked'], { cwd: path.join(ROOT, 'tools', 'dunnenote-export'), encoding: 'utf8' });
  if (r.status !== 0) {
    console.log(r.stderr.split('\n').slice(-8).join('\n'));
    return null;
  }
  return svc.exporterPath();
}

/** Snapshots shaped like the API's (taken from a real book's bundle). */
function snapshots() {
  const book = { id: 'bk', title: 'The Test: Book', author: 'Ana Ñúñez' };
  const srcBlocks = [
    { id: 'b1', type: 'heading', level: 1, text: 'Part One' },
    { id: 'b2', type: 'paragraph', text: '“Did you hear that?” asked the clerk, quite loudly.' },
    { id: 'b3', type: 'paragraph', text: 'The second paragraph has **bold** words and $x^2$ in it.' },
    { id: 'b4', type: 'quote', text: 'A quoted line.' },
    { id: 'b5', type: 'code', text: 'let a = 1;\n\nlet b = 2;' },
    { id: 'b6', type: 'separator' },
    { id: 'b7', type: 'list', ordered: true, items: ['first', { type: 'paragraph', text: 'second' }] },
    { id: 'b8', type: 'table', caption: 'Figures', headers: ['A', 'B'], rows: [['1', '2']] },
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
          { type: 'paragraph', text: 'The clerk shouted [Source 1]. Gregor answered [Source 2, Source 3]. Nobody knows why [Sources 4, 5].' },
          { type: 'paragraph', text: 'This paragraph was not grounded.' },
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

const textOf = (spans) => spans.map((s) => s.text ?? `[${s.label}]`).join('');

async function run() {
  console.log('=== dunnenote_export_test.js ===');

  console.log('T1: inline markup');
  assert.deepEqual(svc.inlineSpans('a **b** *c* `d` ~~e~~ $f$'), [
    { text: 'a ' }, { text: 'b', marks: ['strong'] }, { text: ' ' }, { text: 'c', marks: ['em'] }, { text: ' ' },
    { text: 'd', marks: ['mono'] }, { text: ' ' }, { text: 'e', marks: ['strike'] }, { text: ' ' }, { text: '$f$', marks: ['mono'] },
  ]);
  assert.deepEqual(svc.inlineSpans('x', ['muted']), [{ text: 'x', marks: ['muted'] }]);
  assert.deepEqual(
    svc.inlineSpans('As ([Smith, 2007](https://example.org/a_(b))) shows. ![The tree](assets/t.png) [ch](ch2.md) ![](x.png)'),
    [
      { text: 'As (' }, { text: 'Smith, 2007', href: 'https://example.org/a_(b)' }, { text: ') shows. ' },
      { text: '[Figure: The tree, image not included]', marks: ['em'] }, { text: ' ' },
      { text: 'ch' }, { text: ' ' }, { text: '[Figure, image not included]', marks: ['em'] },
    ],
    'a web link keeps its target; a figure says it is missing; a link to a file of the book keeps its text',
  );
  assert.deepEqual(svc.inlineSpans('[**b**](javascript:alert(1))'), [{ text: 'b', marks: ['strong'] }], 'only web links keep a target');

  console.log('T2: the document');
  const snaps = snapshots();
  const { doc, stats } = svc.buildNotebookDoc((p) => snaps.get(p), 'bk');
  assert.equal(doc.version, svc.DOC_VERSION);
  assert.equal(doc.notebook.name, 'The Test: Book');
  assert.deepEqual(doc.notebook.meta[0], ['author', 'Ana Ñúñez']);
  assert.deepEqual(doc.sections.map((s) => s.name), ['Lens Reading', 'Original text']);
  const [lens, orig] = doc.sections;
  assert.deepEqual(lens.pages.map((p) => p.name), ['Lens One', 'Lens Two'], 'an unwritten chapter is left out');
  const one = lens.pages[0];
  assert.equal(one.blocks[1].spans[0].text, svc.LENS_NOTICE);
  assert.deepEqual(one.blocks[2], { type: 'heading', level: 2, spans: [{ text: 'A heading' }] }, 'Lens headings sit under the title');
  const para = one.blocks[3].spans;
  const link = para.find((s) => s.link);
  assert.deepEqual(link.link, { page: 'src:c1' });
  assert.equal(link.label, 'Source ¶1', 'a short label: DunneNote cannot wrap a link');
  assert.deepEqual(para[para.indexOf(link) + 2], { text: '(I: “Did you hear that?” asked the…”)', marks: ['em'] },
    'the chapter and opening words follow as text that wraps, the paragraph\'s own quote dropped');
  assert.equal(textOf(para), 'The clerk shouted. Gregor answered. [Source ¶1] (I: “Did you hear that?” asked the…”) Nobody knows why.',
    '[Source N] tags and lists of them are removed');
  assert.equal(para.indexOf(link), 4, 'the link follows the last sentence of its run');
  assert.deepEqual(para[para.length - 1], { text: 'Nobody knows why.', marks: ['muted'] }, 'a sentence without a source is muted');
  assert.ok(one.blocks[4].spans.every((s) => s.marks?.includes('muted')), 'an ungrounded paragraph is muted');
  assert.ok(one.blocks[4].spans.every((s) => !s.link), 'and has no links');
  assert.match(textOf(lens.pages[1].blocks[2].spans), /^Fallback text/, 'a fallback chapter says so');
  assert.deepEqual(one.tags, ['DunneLens/Lens Reading']);
  assert.deepEqual(stats, { lensPages: 2, sourcePages: 2, sourcedSentences: 2, unsourcedSentences: 3, yourParagraphs: 0 });

  {
    // A passage shared by a titled and an untitled short poem (chunkChapters.js).
    const s = snapshots();
    s.get('/api/chapters/c2').chapter = { id: 'c2', title: 'II', canonical_blocks: [{ id: 'd1', type: 'paragraph', text: 'A call in the crowd.' }] };
    s.get('/api/smart-chapters/s1/provenance?expand=chunks').chunks.k1.chapters = [
      { id: 'c1', title: 'I', firstLine: null, blockIds: ['b3'] },
      { id: 'c2', title: null, firstLine: 'A call in the crowd.', blockIds: ['d1'] },
    ];
    const spans = svc.buildNotebookDoc((q) => s.get(q), 'bk').doc.sections[0].pages[0].blocks[3].spans;
    assert.deepEqual(spans.filter((x) => x.link).map((x) => [x.label, x.link.page]), [['Source ¶2', 'src:c1'], ['Source ¶1', 'src:c2']],
      'a passage shared by two short chapters links to both');
    assert.match(textOf(spans), /\(II: “A call in the crowd\.”\)/);
  }

  const src = orig.pages[0].blocks;
  assert.deepEqual(src[0], { type: 'heading', level: 1, spans: [{ text: 'Part One' }] });
  assert.deepEqual(src[2].spans[1], { text: 'bold', marks: ['strong'] });
  assert.deepEqual(src[3], { type: 'paragraph', spans: [{ text: 'A quoted line.', marks: ['em'] }] });
  assert.deepEqual(src.slice(4, 7).map((b) => b.spans), [[{ text: 'let a = 1;', marks: ['mono'] }], [], [{ text: 'let b = 2;', marks: ['mono'] }]]);
  assert.deepEqual(src[7], { type: 'paragraph', align: 'center', spans: [{ text: '* * *' }] });
  assert.deepEqual(src[8], { type: 'list', ordered: true, items: [[{ text: 'first' }], [{ text: 'second' }]] });
  assert.deepEqual(src.slice(9).map((b) => textOf(b.spans)), ['Figures', 'A | B', '1 | 2']);
  assert.deepEqual(orig.pages[1].blocks.map((b) => textOf(b.spans)), ['Plain first.', 'Plain second.'], 'unstructured content becomes paragraphs');

  console.log('T2c: the reader\'s edits underlined');
  const editedSnaps = snapshots();
  editedSnaps.get('/api/smart-chapters/s1').smartChapter.metadata.canonicalBlocks.push({
    id: 'e1', type: 'paragraph', text: 'Gregor never answered.', origin: 'edited',
    ai: { block: { type: 'paragraph', text: 'Gregor answered.' }, row: null },
  });
  const editedDoc = svc.buildNotebookDoc((p) => editedSnaps.get(p), 'bk').doc;
  const editedPage = editedDoc.sections[0].pages[0].blocks;
  assert.ok(editedPage[1].spans[0].text.endsWith('the underlined words are the ones you added or changed.'));
  assert.deepEqual(editedPage.at(-1).spans, [
    { text: 'Gregor ' }, { text: 'never', marks: ['underline'] }, { text: ' answered.' }, { text: ' (edited)', marks: ['em', 'muted'] },
  ]);
  assert.ok(!JSON.stringify(doc).includes('underline'), 'a book without edits is unchanged');

  console.log('T2b: nested lists');
  const md = require('../services/ingestion/parsers/markdownParser')
    .parse('1. one\n2. two\n   - a\n   - b\n     1. deep\n3. three\n\n- x\n\nAfter.\n\n  - orphan', { keepInline: true });
  const nested = svc.nestLists(md.blocks.flatMap((b) => svc.sourceBlocks(b)));
  const t = (text) => [{ text }];
  assert.deepEqual(nested, [
    { type: 'list', ordered: true, items: [
      t('one'),
      { spans: t('two'), lists: [{ type: 'list', ordered: false, items: [
        t('a'),
        { spans: t('b'), lists: [{ type: 'list', ordered: true, items: [t('deep')] }] },
      ] }] },
      t('three'),
    ] },
    { type: 'list', ordered: false, items: [t('x')] },
    { type: 'paragraph', spans: t('After.') },
    { type: 'list', ordered: false, items: [t('orphan')] },
  ]);
  assert.ok(!JSON.stringify(nested).includes('depth'), 'depth never reaches the exporter');

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const db = getDatabase();
  const stamp = Date.now();
  const bookId = `test-notebook-book-${stamp}`;
  try {
    console.log('T3: unknown book gives 404');
    const r3 = await fetch(`${base}/api/books/no-such-book-${stamp}/export/dunnenote`, { method: 'POST' });
    assert.equal(r3.status, 404);
    assert.deepEqual(fs.readdirSync(EXPORT_DIR), []);

    const bin = ensureExporter();
    if (!bin) {
      console.log('T4, T5: SKIPPED (no exporter, and it could not be built: needs cargo and, once, the network)');
    } else {
      console.log('T4: end to end through the route');
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO books (id, title, author, description, content_type, status, created_at, updated_at, original_filename)
         VALUES (?, ?, ?, '', 'novel', 'active', ?, ?, 'x.epub')`,
      ).run(bookId, 'Notebook Test Book', 'A. Writer', now, now);
      db.prepare(
        `INSERT INTO chapters (id, book_id, number, title, content, word_count, created_at, updated_at)
         VALUES (?, ?, 1, 'One', 'The fog lay thick upon [the street](https://example.org/street).', 7, ?, ?)`,
      ).run(`${bookId}-ch`, bookId, now, now);
      db.prepare(
        `INSERT INTO smart_chapters (id, book_id, sequence, title, status, planned_source_section_ids, content, created_at, updated_at)
         VALUES (?, ?, 1, 'Lens One', 'completed', '[]', 'Fog. He ran.', ?, ?)`,
      ).run(`${bookId}-sc`, bookId, now, now);

      const r4 = await fetch(`${base}/api/books/${bookId}/export/dunnenote`, { method: 'POST' });
      const b4 = await r4.json();
      assert.equal(r4.status, 200, JSON.stringify(b4));
      assert.equal(b4.name, 'Notebook Test Book.dunnenote');
      assert.equal(b4.pages, 2);
      assert.ok(!JSON.stringify(b4).includes(os.homedir()) || os.homedir().length < 3, 'no home path in the answer');
      const nbDir = path.join(EXPORT_DIR, b4.name);
      const manifest = JSON.parse(fs.readFileSync(path.join(nbDir, 'format.json'), 'utf8'));
      assert.equal(manifest.format, 'dunnenote');
      assert.equal(manifest.format_version, '0.18.0');
      const nb = new Database(path.join(nbDir, 'notebook.db'), { readonly: true, fileMustExist: true });
      try {
        assert.equal(nb.pragma('user_version', { simple: true }), 18);
        const names = nb.prepare("SELECT kind, name FROM nodes ORDER BY kind, name").all().map((r) => `${r.kind}:${r.name}`);
        assert.deepEqual(names, ['group:Lens Reading', 'group:Original text', 'notebook:Notebook Test Book', 'page:Lens One', 'page:One']);
        const meta = nb.prepare("SELECT key, value_text, source FROM item_meta ORDER BY source_id, key").all();
        assert.ok(meta.some((m) => m.key === 'author' && m.value_text === 'A. Writer' && m.source === 'enrich:dunnelens'));
        assert.ok(meta.some((m) => m.key === 'generator' && /^DunneLens \d/.test(m.value_text)));
        const lensDoc = nb.prepare(
          "SELECT r.data FROM rich_text_instances r JOIN canvas_instances c ON c.id = r.instance_id JOIN nodes n ON n.id = c.page_id WHERE n.name = 'Lens One'",
        ).get().data;
        assert.ok(lensDoc.includes('Lens Reading: written by DunneLens'), 'the notice is on the page');
        assert.ok(lensDoc.includes('#6b7280'), 'sentences without provenance are muted');
        const srcDoc = nb.prepare(
          "SELECT r.data FROM rich_text_instances r JOIN canvas_instances c ON c.id = r.instance_id JOIN nodes n ON n.id = c.page_id WHERE n.name = 'One'",
        ).get().data;
        assert.ok(srcDoc.includes('"href":"https://example.org/street"'), 'a web link is a link');
        assert.ok(!srcDoc.includes(']('), 'no Markdown link syntax is left');
        assert.equal(nb.prepare('SELECT count(*) n FROM search_index').get().n, 0, 'the search index is left for DunneNote');
      } finally {
        nb.close();
      }
      const again = await (await fetch(`${base}/api/books/${bookId}/export/dunnenote`, { method: 'POST' })).json();
      assert.equal(again.name, 'Notebook Test Book (2).dunnenote', 'an existing notebook is never overwritten');

      console.log('T5: a broken document is refused and leaves nothing');
      const bad = { ...doc, sections: [{ name: 'S', pages: [{ key: 'p', name: 'P', blocks: [{ type: 'paragraph', spans: [{ link: { page: 'nowhere' }, label: 'x' }] }] }] }] };
      const out = path.join(EXPORT_DIR, 'Broken.dunnenote');
      await assert.rejects(svc.runExporter(bad, out), /nowhere/);
      assert.equal(fs.existsSync(out), false);

      console.log('T5b: the exporter writes the underline');
      const edOut = path.join(EXPORT_DIR, 'Edited.dunnenote');
      await svc.runExporter(editedDoc, edOut);
      const enb = new Database(path.join(edOut, 'notebook.db'), { readonly: true });
      try {
        const lensData = enb.prepare(
          "SELECT r.data FROM rich_text_instances r JOIN canvas_instances c ON c.id = r.instance_id JOIN nodes n ON n.id = c.page_id WHERE n.name = 'Lens One'",
        ).all().map((r) => r.data).join('');
        assert.ok(lensData.includes('{"type":"underline"}'), 'the added word is underlined in the notebook');
      } finally {
        enb.close();
      }
    }

    console.log('T6: a missing exporter is reported');
    await assert.rejects(svc.runExporter(doc, path.join(EXPORT_DIR, 'None.dunnenote'), null), (e) => e.status === 503 && e.code === 'NOTEBOOK_EXPORTER_MISSING');
  } finally {
    server.close();
    for (const t of ['smart_chapters', 'chapters']) db.prepare(`DELETE FROM ${t} WHERE book_id = ?`).run(bookId);
    db.prepare('DELETE FROM books WHERE id = ?').run(bookId);
    fs.rmSync(EXPORT_DIR, { recursive: true, force: true });
  }
  console.log('✅ dunnenote_export_test.js passed');
}

run().catch((err) => {
  console.error('❌ dunnenote_export_test.js failed:', err);
  fs.rmSync(EXPORT_DIR, { recursive: true, force: true });
  process.exit(1);
});
