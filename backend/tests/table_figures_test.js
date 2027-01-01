'use strict';
/**
 * Figures against the source's tables (2026-12-25): synthesis/tableFigures.js and its use in
 * figureCheck.js.
 *
 * T1 the AES case: "Nk=128", where 128 stands in the same row under another column
 * T2 both ways of naming: beside the column, beside the row; years as columns
 * T3 right sentences, however worded, are never a finding
 * T4 doubt is never a finding: shared names, ranges, comparisons, prose cells, said in the text
 * T5 the check rewrites the sentence, or keeps it and names the cell; no model question needed
 * T6 reference numbers are not figures
 *
 * Stubs only: no DB, no sidecar, no model.
 */
const assert = require('node:assert/strict');
const { tablesIn, readTables, tableMismatch } = require('../services/synthesis/tableFigures');
const { checkChapterFigures } = require('../services/synthesis/figureCheck');

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log(`  ✓ ${name}`); }

const AES = `|  | Key length Nk | Key length (in bits) | Block size Nb | Block size (in bits) | Number of rounds Nr |
| --- | --- | --- | --- | --- | --- |
| AES-128 | 4 | 128 | 4 | 128 | 10 |
| AES-192 | 6 | 192 | 4 | 128 | 12 |
| AES-256 | 8 | 256 | 4 | 128 | 14 |`;
const MODELS = `| Pipeline | Accuracy | Recall | $F_1$ Score | Matrix |
| --- | --- | --- | --- | --- |
| **Clean Sensor Pipeline** | $0.9533$ | $0.7143$ | $0.5882$ | $TP=5, FP=5, TN=138$ |
| **Leaky Proxy Pipeline** | $1.0000$ | $1.0000$ | $1.0000$ | $TP=7, FP=0, TN=143$ |`;
const SALES = `| (in millions) | 2022 | 2023 |
| --- | --- | --- |
| Net sales | $513,983 | $574,785 |
| Operating income | 12,248 | 36,852 |`;
const aes = readTables(['Each algorithm has a number of rounds.', AES]);
const models = readTables([MODELS]);
const sales = readTables([SALES]);
const cell = (m) => m && [m.written, m.row, m.column, m.value];

(async () => {
  console.log('=== table_figures_test.js ===');

  await test('T1 the AES case', () => {
    assert.equal(tablesIn(AES)[0].rows.length, 3);
    const wrong = 'Specifically, AES-128 uses Nk=128, Nr=10; AES-192 uses Nk=192, Nr=12; and AES-256 uses Nk=256, Nr=14, with Nb=128 for all.';
    assert.deepEqual(cell(tableMismatch(wrong, aes)), ['128', 'AES-128', 'Key length Nk', '4']);
    assert.equal(tableMismatch('Specifically, AES-128 uses Nk=4, Nr=10; AES-192 uses Nk=6, Nr=12; and AES-256 uses Nk=8, Nr=14, with Nb=4.', aes), null);
    assert.deepEqual(cell(tableMismatch('AES-128 uses Nk=4, Nr=10; AES-192 uses Nk=6, Nr=14.', aes)), ['14', 'AES-192', 'Number of rounds Nr', '12']);
  });

  await test('T2 both ways of naming', () => {
    assert.deepEqual(cell(tableMismatch('The Clean Sensor Pipeline has a recall of 0.95.', models)), ['0.95', 'Clean Sensor Pipeline', 'Recall', '0.7143']);
    assert.equal(tableMismatch('The recall is 0.95 for the clean sensor pipeline.', models)?.value, '0.7143');
    assert.equal(tableMismatch('In 2023, net sales were $514 billion.', sales)?.value, '574,785');
    assert.equal(tableMismatch('Operating income was $36.9 billion in 2022.', sales)?.value, '12,248');
  });

  await test('T3 right sentences', () => {
    for (const s of [
      'The Clean Sensor Pipeline has an accuracy of 95.3% and a recall of 0.71.',
      'The Clean Sensor Pipeline reaches 0.7143 recall, while the leaky one has a recall of 1.0.',
      'Unlike the Leaky Proxy Pipeline, whose recall is 1.0, the clean one has a recall of 0.71.',
      'Compared with the Clean Sensor Pipeline, a recall of 1.0 is suspicious.',
      'It beats the Clean Sensor Pipeline with a recall of 1.0.',
      'The Clean Sensor Pipeline outperforms its predecessor, with a recall of 0.6.',
      'Better than the Clean Sensor Pipeline in name only, its recall is 0.99.',
      'A recall of 0.71 and 1.0 for the Clean Sensor Pipeline and the Leaky Proxy Pipeline, respectively.',
    ]) assert.equal(tableMismatch(s, models), null, s);
    for (const s of [
      'In 2023, net sales were $575 billion.',
      'Net sales were $574.8 billion in 2023, up from $514 billion in 2022.',
      'Net sales rose from $514 billion in 2022 to $575 billion in 2023.',
      'In 2023, operating income tripled to $36.9 billion, from $12.2 billion in 2022.',
    ]) assert.equal(tableMismatch(s, sales), null, s);
    for (const s of [
      'The number of rounds is 10, 12 or 14 for AES-128, AES-192 and AES-256.',
      'AES-128, AES-192 and AES-256 all use Nb=4.',
      'AES-128 has a 128-bit key.',
      'AES-256 needs 4 more rounds than AES-128, so Nr=14.',
    ]) assert.equal(tableMismatch(s, aes), null, s);
  });

  await test('T4 doubt is not a finding', () => {
    // "Key length" is two columns; a range; two rows with the same name; a cell that is prose
    assert.equal(tableMismatch('AES-128 has a key length of 128.', aes), null);
    assert.equal(tableMismatch('AES-128 has Nr=9 to 11.', aes), null);
    const twice = readTables(['| net | mAP |\n| --- | --- |\n| baseline | 73.2 |\n| baseline | 76.4 |']);
    assert.equal(tableMismatch('The baseline has a mAP of 99.', twice), null);
    const prose = readTables(['| Tier | Pace |\n| --- | --- |\n| Tier 1 | skim at 500 words per minute or faster |']);
    assert.equal(tableMismatch('Tier 1 has a pace of 300.', prose), null);
    const said = readTables([MODELS, 'On older data the Clean Sensor Pipeline had a recall of 0.95.']);
    assert.equal(tableMismatch('The Clean Sensor Pipeline has a recall of 0.95.', said), null);
    assert.equal(tableMismatch('Nk=128 for AES-128.', readTables(['No table here.'])), null);
  });

  const chunks = [{ id: 'a', textContent: AES }];
  const text = 'AES-128 uses Nk=128, Nr=10 [Source 1].';
  const model = (rewrite) => {
    const asked = [];
    return { asked, ask: async (p) => { asked.push(p); return p.includes('\nSTATEMENT: ') ? 'QUOTE: x\nVERDICT: MATCH' : rewrite; } };
  };

  await test('T5 the check uses it', async () => {
    const good = model('AES-128 uses Nk=4, Nr=10.');
    const r = await checkChapterFigures(text, chunks, good.ask);
    assert.equal(r.text, 'AES-128 uses Nk=4, Nr=10. [Source 1]');
    assert.equal(r.report.corrected, 1);
    assert.match(good.asked[0], /gives "Key length Nk" of "AES-128" as 4, not 128/);
    const bad = await checkChapterFigures(text, chunks, model('AES-128 still uses Nk=128, Nr=10.').ask);
    assert.equal(bad.text, text);
    assert.deepEqual(bad.report.flagged, [{ sentence: 'AES-128 uses Nk=128, Nr=10.', reason: 'mismatch', quote: null, table: { row: 'AES-128', column: 'Key length Nk', value: '4' } }]);
  });

  await test('T6 reference numbers', async () => {
    const src = [{ id: 'a', textContent: 'Each round has four steps. The value lies in [2, 5].' }];
    const m = model('');
    const r = await checkChapterFigures('Each round has steps [7, 8].', src, m.ask);
    assert.equal(m.asked.length, 0);
    assert.deepEqual(r.report.flagged, []);
    const interval = await checkChapterFigures('The value lies in [2, 6].', src, model('').ask);
    assert.equal(interval.report.flagged[0]?.reason, 'absent', 'an interval is still checked');
  });

  console.log(`table_figures_test: ${passed} passed`);
})().catch((err) => { console.error(err); process.exit(1); });
