'use strict';
/**
 * Mathematics boundaries and table cells (quick fixes, 2026-12-04).
 *
 * T1 the one math rule, run on both copies (frontend/src/lib/mathSpans.ts, loaded through
 *    Node's type stripping, and backend/utils/mathSpans.js): prices stay text, \$ is a
 *    literal dollar, real mathematics is still found
 * T2 table cells: | inside $math$ or `code` stays in its cell, in the Markdown import and in
 *    Lens tables (aiNormalizer); a price row splits normally
 * T3 DOCX/RTF tables (rows, no headers) still give plain text
 * T4 EPUB: a <thead> row is not repeated as the first body row
 * T5 the DunneNote export sets prices as text, not as mathematics
 *
 * Pure functions: no DB, no sidecar.
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const backendMath = require('../utils/mathSpans');
const aiNormalizer = require('../services/ai/aiNormalizer');
const markdownParser = require('../services/ingestion/parsers/markdownParser');
const epubParser = require('../services/ingestion/parsers/epubParser');
const { CanonicalDocument } = require('../services/ingestion/models/canonicalContent');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

/** [text, expected math bodies, display flags] */
const CASES = [
  ['It costs $5 and $10.', []],
  ['Between $20,000 and $30,000 a year.', []],
  ['Pay $5.', []],
  ['A lone $ sign', []],
  ['Escaped \\$5 and \\$x\\$', []],
  ['Area is $x^2$ here.', ['x^2']],
  ['Norm $|x|$ and $\\|y\\|$.', ['|x|', '\\|y\\|']],
  ['$a$ then $b$', ['a', 'b']],
  ['Not $ x$ nor $x $ math', []],
  ['$x$5 is not closed by a $ before a digit', []],
  ['Display $$\\int_0^1 f$$ done', ['\\int_0^1 f'], [true]],
  ['Paren \\(a+b\\) and bracket \\[c\\]', ['a+b', 'c'], [false, true]],
  ['Two lines $a\nb$ no', []],
  ['Price $5 then math $y$', ['y']],
  ['Math $y$ then price $5', ['y']],
];

async function run() {
  console.log('=== math_spans_test.js ===');
  const frontendMath = await import(
    pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'src', 'lib', 'mathSpans.ts')).href
  );

  test('T1 one rule, both copies', () => {
    for (const [text, bodies, display] of CASES) {
      for (const [side, mod] of [['backend', backendMath], ['frontend', frontendMath]]) {
        const spans = mod.findMathSpans(text);
        assert.deepEqual(spans.map((s) => s.body), bodies, `${side}: ${JSON.stringify(text)}`);
        if (display) assert.deepEqual(spans.map((s) => s.display), display, `${side} display: ${text}`);
        for (const s of spans) assert.ok(text.slice(s.start, s.end).includes(s.body), `${side} span: ${text}`);
      }
    }
    assert.equal(frontendMath.unescapeDollars('Costs \\$5'), 'Costs $5');
  });

  test('T2 table cells keep | inside math and code', () => {
    const md = (line) => markdownParser.parseTableRow(line, (t) => t);
    assert.deepEqual(md('| Level | Value $|y|$ | `a|b` |'), ['Level', 'Value $|y|$', '`a|b`']);
    assert.deepEqual(md('| Price | $5 | $10 |'), ['Price', '$5', '$10']);
    assert.deepEqual(md('| a \\| b | c |'), ['a | b', 'c']);

    assert.deepEqual(aiNormalizer.parseTableRow('| x | $|x|$ | `p|q` |'), ['x', '$|x|$', '`p|q`'].map((c) => aiNormalizer.cleanInlineText(c)));
    assert.equal(aiNormalizer.parseTableRow('| Price | $5 | $10 |').length, 3);

    const blocks = aiNormalizer.normalize('| Term | Value |\n| :--- | ---: |\n| norm | $|x|$ |\n');
    const table = blocks.find((b) => b.type === 'table');
    assert.ok(table, 'Lens table parsed');
    assert.equal(table.rows[0].length, 2);
    assert.ok(table.rows[0][1].includes('|x|'), JSON.stringify(table.rows));
    assert.deepEqual(table.alignments, ['left', 'right']);
  });

  test('T3 DOCX tables (rows only) keep their text', () => {
    const doc = new CanonicalDocument([
      { type: 'table', rows: [['Name', 'Qty'], ['Apples', '3']] },
    ]);
    const text = doc.toPlainText();
    assert.ok(text.includes('| Name | Qty |'), text);
    assert.ok(text.includes('| Apples | 3 |'), text);
  });

  test('T4 EPUB thead row not repeated in the body', () => {
    const t = epubParser.parseHtmlTable(
      '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
    );
    assert.deepEqual(t.headers, ['A', 'B']);
    assert.deepEqual(t.rows, [['1', '2']]);
    const noHead = epubParser.parseHtmlTable('<table><tr><th>A</th></tr><tr><td>1</td></tr></table>');
    assert.deepEqual(noHead.headers, ['A']);
    assert.deepEqual(noHead.rows, [['1']]);
  });

  test('T4b EPUB header cells written as <td> keep their text; <td/> is one empty cell', () => {
    const t = epubParser.parseHtmlTable(
      '<table><thead><tr><td>Name</td><td>Qty</td></tr></thead><tbody><tr><td/><td>2</td></tr><tr><td>Pears</td><td>5</td></tr></tbody></table>',
    );
    assert.deepEqual(t.headers, ['Name', 'Qty']);
    assert.deepEqual(t.rows, [['', '2'], ['Pears', '5']]);
    const nested = epubParser.parseHtmlTable(
      '<table><caption>Fruit &amp; nuts</caption><tr><th>A</th></tr><tr><td>x <table><tr><td>in</td></tr></table></td></tr></table>',
    );
    assert.equal(nested.caption, 'Fruit & nuts');
    assert.deepEqual(nested.headers, ['A']);
    assert.equal(nested.rows.length, 1, 'rows of a table inside a cell are not rows of this one');
  });

  test('T5 DunneNote export: prices are text', () => {
    const notebook = require('../services/export/notebookExportService');
    const spans = notebook.inlineSpans('It costs $5 and $10, area $x^2$.');
    const mono = spans.filter((s) => (s.marks || []).includes('mono')).map((s) => s.text);
    assert.deepEqual(mono, ['$x^2$']);
  });

  console.log(`math_spans_test: ${passed} passed`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
