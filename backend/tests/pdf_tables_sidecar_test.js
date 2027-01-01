'use strict';
/**
 * PDF table detection end to end through the sidecar (roadmap 5b, docs/MATHS_AND_TABLES.md).
 * Needs the Python sidecar (MODEL_SUITES in scripts/run-all-tests.js; no model is loaded).
 *
 * T1 FIPS 197 (ruled tables): import finds them; each table block keeps its page's lines
 *    verbatim in sourceText, and its cells hold all of that text; the state matrices have no
 *    header row; Table 3 (page 19) has a row for each key length; page 15's three matrices (PyMuPDF misses each corner cell) stay text
 * T2 Apple's 10-K (rules under the headings only): the statements are tables, with each figure
 *    under its heading; a table with two label columns (page 45) stays text
 * T3 the setting off: the same FIPS import has no tables
 *
 * No DB writes: ingestionService.ingest only parses.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-pdf-tables-sc-'));
process.env.SETTINGS_FILE_PATH = path.join(tmp, 'settings.json');

const ingestionService = require('../services/ingestion/ingestionService');
const settingsService = require('../services/settings/settingsService');
const { cellsCoverText } = require('../services/ingestion/parsers/pdfTables');

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'stress', name));
const tablesOf = (result) => result.chapters.flatMap((c) => c.canonicalBlocks || []).filter((b) => b.type === 'table');

let passed = 0;
async function t(name, fn) {
  await fn();
  passed++;
  console.log(`  ok - ${name}`);
}

async function main() {
  console.log('=== PDF TABLES THROUGH THE SIDECAR (roadmap 5b) ===');
  settingsService.init();

  await t('T1 FIPS 197: ruled tables found, original lines kept', async () => {
    const result = await ingestionService.ingest({ fileBuffer: fixture('math-heavy.pdf'), originalFilename: 'fips-197.pdf' });
    const tables = tablesOf(result);
    assert.ok(tables.length >= 50, `found ${tables.length}`);
    assert.equal(result.tablesCount, tables.length);
    assert.doesNotMatch(result.integrityWarning || '', /Table detection/);
    const pages = new Set(tables.map((tb) => tb.sourcePage));
    for (const p of [13, 14, 42, 43]) assert.ok(pages.has(p), `page ${p}`);
    assert.ok(!pages.has(15), 'page 15: the lossy matrices should stay text');
    for (const tb of tables) {
      assert.equal(tb.detected, 'pdf');
      assert.ok(tb.sourceText && tb.sourceText.length > 0);
      // The grid hides nothing of the page's text inside the box.
      assert.ok(cellsCoverText(tb, [{ text: tb.sourceText }]), `p${tb.sourcePage}: cells miss some of the text`);
    }
    const matrix = tables.find((tb) => tb.sourcePage === 42);
    assert.deepEqual(matrix.headers, []);
    assert.equal(matrix.rows.length, 4);
    // Table 3 has rules at its head and foot only: its rows are read from the words' places.
    const table3 = tables.filter((tb) => tb.sourcePage === 19);
    assert.equal(table3.length, 1);
    assert.deepEqual(table3[0].rows[0], ['AES-128', '4', '128', '4', '128', '10']);
    assert.equal(table3[0].headers[1], 'Key length Nk');
  });

  await t('T2 10-K: the statements are tables, nothing hidden', async () => {
    const result = await ingestionService.ingest({ fileBuffer: fixture('table-heavy.pdf'), originalFilename: '10-k.pdf' });
    const tables = tablesOf(result);
    assert.ok(tables.length >= 34, `found ${tables.length}`);
    for (const tb of tables) assert.ok(cellsCoverText(tb, [{ text: tb.sourceText }]), `p${tb.sourcePage}`);
    const income = tables.find((tb) => tb.sourcePage === 31);
    assert.equal(income.headers[2], 'Years ended September 24, 2022');
    assert.deepEqual(income.rows[1], ['Products', '$ 298,085', '$ 316,199', '$ 297,392']);
    assert.deepEqual(new Set(tables.map((tb) => tb.sourcePage)).has(45), false);
    assert.doesNotMatch(result.integrityWarning || '', /Table detection/);
  });

  await t('T3 setting off: no tables', async () => {
    settingsService.update({ pdfTableDetection: false });
    const result = await ingestionService.ingest({ fileBuffer: fixture('math-heavy.pdf'), originalFilename: 'fips-197.pdf' });
    assert.equal(tablesOf(result).length, 0);
    await settingsService.writePromise;
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nPDF TABLES THROUGH THE SIDECAR: ${passed} passed`);
}

main().catch((err) => {
  console.error(err);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
});
