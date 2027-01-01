'use strict';
/**
 * Nested inline emphasis (Reader leftover from session 13, "TODO(nested-emphasis)").
 *
 * T1 the parser nests spans as written: italics inside bold, bold inside italics, ***x***,
 *    code never parsed inside, empty or unclosed markers and line breaks stay literal
 * T2 the Reader's copy (frontend/src/lib/emphasis.ts) and the export's copy
 *    (backend/utils/emphasis.js) give the same spans for every case
 * T3 the DunneNote export marks nested text with both marks, and no raw '*' is left
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { emphasisSpans } = require('../utils/emphasis');
const { inlineSpans } = require('../services/export/notebookExportService');

function tree(s, from = 0, to = s.length) {
  let out = '';
  let last = from;
  for (const sp of emphasisSpans(s, from, to)) {
    out += s.slice(last, sp.start);
    out += sp.kind === 'code'
      ? `<code>${s.slice(sp.start + 1, sp.end - 1)}</code>`
      : `<${sp.kind}>${tree(s, sp.start + sp.open, sp.end - sp.open)}</${sp.kind}>`;
    last = sp.end;
  }
  return out + s.slice(last, to);
}

const CASES = {
  plain: 'plain',
  '*a*': '<em>a</em>',
  '**a**': '<strong>a</strong>',
  '***a***': '<strong-em>a</strong-em>',
  '**bold *it* more**': '<strong>bold <em>it</em> more</strong>',
  '*outer **inner** outer*': '<em>outer <strong>inner</strong> outer</em>',
  '**bold *it***': '<strong>bold <em>it</em></strong>',
  '*it **bold***': '<em>it <strong>bold</strong></em>',
  '***a** b*': '<em><strong>a</strong> b</em>',
  '`*x*` and *y*': '<code>*x*</code> and <em>y</em>',
  '~~a *b* c~~': '<del>a <em>b</em> c</del>',
  '**a `**` b**': '<strong>a <code>**</code> b</strong>',
  '*a* *b*': '<em>a</em> <em>b</em>',
  'x **y** z *w*': 'x <strong>y</strong> z <em>w</em>',
  '**a **b**': '<strong>a </strong>b**',
  '** lone': '** lone',
  'a * b': 'a * b',
  '*a\nb*': '*a\nb*',
  '****': '****',
  '``': '``',
};

// T1
for (const [input, want] of Object.entries(CASES)) {
  assert.equal(tree(input), want, `T1 ${JSON.stringify(input)}`);
}
console.log(`T1 ok: ${Object.keys(CASES).length} cases nest as written`);

// T2: run the TypeScript copy with Node's type stripping and compare the raw spans.
const tsFile = path.join(__dirname, '..', '..', 'frontend', 'src', 'lib', 'emphasis.ts');
const script = `import { emphasisSpans } from ${JSON.stringify(tsFile)};
const cases = JSON.parse(process.argv[1]);
process.stdout.write(JSON.stringify(cases.map((c) => emphasisSpans(c))));`;
const res = spawnSync(
  process.execPath,
  ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', script, JSON.stringify(Object.keys(CASES))],
  { encoding: 'utf8' },
);
assert.equal(res.status, 0, `T2 the TypeScript copy did not run: ${res.stderr}`);
assert.deepEqual(JSON.parse(res.stdout), Object.keys(CASES).map((c) => emphasisSpans(c)), 'T2 the two copies differ');
console.log('T2 ok: the Reader and the export find the same spans');

// T3
const spans = inlineSpans('A **bold *nested* bold** and *it **b** it*.');
assert.deepEqual(spans, [
  { text: 'A ' },
  { text: 'bold ', marks: ['strong'] },
  { text: 'nested', marks: ['strong', 'em'] },
  { text: ' bold', marks: ['strong'] },
  { text: ' and ' },
  { text: 'it ', marks: ['em'] },
  { text: 'b', marks: ['em', 'strong'] },
  { text: ' it', marks: ['em'] },
  { text: '.' },
]);
assert.ok(!spans.some((s) => s.text.includes('*')), 'T3 raw asterisks left');
console.log('T3 ok: the DunneNote export marks nested emphasis');

console.log('f_nested_emphasis_test: all passed');
