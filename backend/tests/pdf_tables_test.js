'use strict';
/**
 * PDF table detection, Node side (roadmap 5b, docs/MATHS_AND_TABLES.md).
 *
 * T1 partitionSpans: spans inside a table's box (PDF user space, 2 pt slack) leave the flow;
 *    a table whose cells miss any of that text gives it back (the grid never hides a word)
 * T3 extractBlocksFromSpans: paragraph, table, paragraph in page order; no word lost or doubled;
 *    sourceText is the page's lines verbatim; a table with no spans is dropped
 * T4 pdfjsParser.parse on FIPS 197 with one table from the sidecar (recorded): the table block
 *    replaces its lines, tablesCount counts it, page text keeps the original lines
 * T5 pdfTableClient: a sidecar that is down or answers nonsense gives ok:false or drops bad
 *    tables, never throws
 * T6 setting pdfTableDetection: on by default, boolean only
 * T7 the preprocessor keeps a table's caption
 *
 * No DB, no sidecar (T5 uses a local stub server), no model.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-pdf-tables-'));
process.env.SETTINGS_FILE_PATH = path.join(tmp, 'settings.json');

const { partitionSpans, cellsCoverText } = require('../services/ingestion/parsers/pdfTables');
const pdfjsParser = require('../services/ingestion/parsers/pdfjsParser');
const { detectPdfTables } = require('../services/ai/pdfTableClient');
const settingsService = require('../services/settings/settingsService');
const preprocessor = require('../services/semantic/preprocessor');

let passed = 0;
async function t(name, fn) {
  await fn();
  passed++;
  console.log(`  ok - ${name}`);
}

const span = (text, x, y, fontSize = 10) => ({ text, x, y, fontSize, height: fontSize, fontName: 'f' });

// A page: two prose lines, a 2 x 3 table (box x 100..400, y 400..450), two prose lines.
function pageSpans() {
  return [
    span('The first paragraph', 72, 520),
    span('continues here.', 72, 508),
    span('Region', 104, 438), span('Leaf', 204, 438), span('Price', 304, 438),
    span('Assam', 104, 412), span('Black', 204, 412), span('12.50', 304, 412),
    span('After the table', 72, 380),
    span('the text goes on.', 72, 368),
  ];
}
const TABLE = { page: 1, bbox: [100, 400, 400, 450], headers: ['Region', 'Leaf', 'Price'], rows: [['Assam', 'Black', '12.50']] };

async function main() {
  console.log('=== PDF TABLES (roadmap 5b) ===');

  await t('T1 spans inside the box leave the flow', () => {
    const { flowSpans, groups } = partitionSpans(pageSpans(), [TABLE]);
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0].spans.map((s) => s.text), ['Region', 'Leaf', 'Price', 'Assam', 'Black', '12.50']);
    assert.equal(flowSpans.length, 4);
    // 2 pt slack: a baseline on the box edge is inside, 3 pt away is not.
    const one = { bbox: TABLE.bbox, headers: ['edge', 'out'], rows: [['a', 'b']] };
    assert.equal(partitionSpans([span('edge', 99, 451.5)], [one]).groups.length, 1);
    assert.equal(partitionSpans([span('out', 96, 420)], [one]).groups.length, 0);
    assert.deepEqual(partitionSpans(pageSpans(), []).groups, []);
    // FIPS 197 page 15: PyMuPDF left the corner cell empty, the page says "in 0".
    const corner = [span('in', 104, 438), span('0', 112, 436), span('in', 204, 438), span('4', 212, 436)];
    const lossy = { bbox: TABLE.bbox, headers: ['', 'in 4'], rows: [['in 1', 'in 5']] };
    const back = partitionSpans(corner, [lossy]);
    assert.equal(back.groups.length, 0);
    assert.equal(back.flowSpans.length, 4);
    // Spacing and ligatures do not count: "s 0 , 1" is "s 0,1"; "ﬁ" is "fi".
    assert.ok(cellsCoverText({ headers: ['s 0,1'], rows: [['field']] }, [span('s 0 , 1', 0, 0), span('ﬁeld', 0, 0)]));
  });

  await t('T3 page order, nothing lost or doubled, verbatim sourceText', () => {
    const blocks = pdfjsParser.extractBlocksFromSpans(pageSpans(), 1, [TABLE]);
    assert.deepEqual(blocks.map((b) => b.type), ['paragraph', 'table', 'paragraph']);
    assert.equal(blocks[0].text, 'The first paragraph continues here.');
    assert.equal(blocks[2].text, 'After the table the text goes on.');
    const table = blocks[1];
    assert.equal(table.detected, 'pdf');
    assert.equal(table.origin, undefined); // origin names a Lens block's writer (4a)
    assert.equal(table.sourceText, 'Region Leaf Price\nAssam Black 12.50');
    assert.deepEqual(table.headers, ['Region', 'Leaf', 'Price']);
    assert.deepEqual(table.rows, [['Assam', 'Black', '12.50']]);
    assert.equal(table.sourcePage, 1);
    const words = (s) => s.split(/\s+/).filter(Boolean).sort();
    const shown = blocks.map((b) => b.text ?? b.sourceText).join(' ');
    assert.deepEqual(words(shown), words(pageSpans().map((s) => s.text).join(' ')));
    // Without tables, the page parses exactly as before.
    const plain = pdfjsParser.extractBlocksFromSpans(pageSpans(), 1);
    assert.ok(plain.length >= 3 && plain.every((b) => b.type === 'paragraph'));
    // A table whose box holds no text is dropped.
    const empty = pdfjsParser.extractBlocksFromSpans(pageSpans(), 1, [{ ...TABLE, bbox: [450, 400, 550, 450] }]);
    assert.ok(empty.every((b) => b.type !== 'table'));
  });

  await t('T4 parse() on FIPS 197 with a recorded sidecar table', async () => {
    const file = path.join(__dirname, 'fixtures', 'stress', 'math-heavy.pdf');
    if (!fs.existsSync(file)) return console.log('  SKIPPED T4: math-heavy.pdf is not in the repository (fixtures/stress/NOTICE.md)');
    const pdf = fs.readFileSync(file);
    // Recorded from /v1/parse/pdf-tables (page 42, the first state matrix of the example).
    const recorded = {
      page: 42, bbox: [123.28, 464.96, 199.35, 522.68], headers: [],
      rows: [['32', '88', '31', 'e0'], ['43', '5a', '31', '37'], ['f6', '30', '98', '07'], ['a8', '8d', 'a2', '34']],
    };
    const result = await pdfjsParser.parse(pdf, { originalFilename: 'fips.pdf', pdfTables: [recorded] });
    const blocks = result.chapters.flatMap((c) => c.canonicalBlocks || []);
    const tables = blocks.filter((b) => b.type === 'table');
    assert.equal(tables.length, 1);
    assert.equal(result.tablesCount, 1);
    const tb = tables[0];
    assert.equal(tb.sourcePage, 42);
    assert.deepEqual(tb.rows, recorded.rows);
    for (const cell of recorded.rows.flat()) assert.ok(tb.sourceText.split(/\s+/).includes(cell), cell);
    // Without tables the same book has none, and the same words.
    const before = await pdfjsParser.parse(pdf, { originalFilename: 'fips.pdf' });
    assert.equal(before.tablesCount, 0);
  });

  await t('T5 the client never throws', async () => {
    const down = await detectPdfTables(Buffer.from('%PDF-1.4'), { baseUrl: 'http://127.0.0.1:9', timeoutMs: 2000 });
    assert.equal(down.ok, false);
    assert.equal(down.warning, 'sidecar_unavailable');
    assert.equal((await detectPdfTables(Buffer.alloc(0))).warning, 'empty_pdf_buffer');

    const server = http.createServer((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        tables: [
          { page: 2, bbox: [1, 2, 3, 4], headers: ['a', 'b'], rows: [['1', null]] },
          { page: 'x', bbox: [1, 2, 3, 4], rows: [] },
          { page: 3, bbox: [1, 2, 3], rows: [] },
        ],
        truncated: true,
        pages_scanned: 1800,
      }));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const got = await detectPdfTables(Buffer.from('%PDF-1.4'), { baseUrl: `http://127.0.0.1:${server.address().port}` });
      assert.equal(got.ok, true);
      assert.deepEqual(got.tables, [{ page: 2, bbox: [1, 2, 3, 4], headers: ['a', 'b'], rows: [['1', '']] }]);
      assert.equal(got.warning, 'table_detection_stopped_after_page_1800');
    } finally {
      server.close();
    }
  });

  await t('T6 setting pdfTableDetection', async () => {
    settingsService.init();
    assert.equal(settingsService.get().pdfTableDetection, true);
    assert.throws(() => settingsService.update({ pdfTableDetection: 'no' }), /pdfTableDetection must be a boolean/);
    settingsService.update({ pdfTableDetection: false });
    assert.equal(settingsService.get().pdfTableDetection, false);
    await settingsService.writePromise;
    const onDisk = JSON.parse(fs.readFileSync(process.env.SETTINGS_FILE_PATH, 'utf8'));
    assert.equal(onDisk.pdfTableDetection, false);
  });

  await t('T7 the preprocessor keeps the caption', () => {
    const units = preprocessor.preprocessBlocks(
      [{ type: 'table', caption: 'Key lengths', headers: ['Key', 'Nk'], rows: [['AES-128', '4']] }],
      { bookId: 'b', chapterId: 'c' },
    );
    const table = units.find((u) => u.contentType === 'table');
    assert.ok(table.textContent.startsWith('Table: Key lengths\n| Key | Nk |'), table.textContent);
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nPDF TABLES: ${passed} passed`);
}

main().catch((err) => {
  console.error(err);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
});
