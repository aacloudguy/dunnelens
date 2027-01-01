/**
 * backend/tests/f31_math_extractor_test.js
 *
 * Test suite for F31: Math extraction via pdfmath, kept as a layer (roadmap 5c,
 * docs/MATHS_AND_TABLES.md). T1-T6 the Node client against a mock sidecar; T7-T10 the
 * matcher (parsers/pdfMath.js) and the overlay (utils/mathOverlay.js); T11 the setting.
 */

'use strict';

const http = require('http');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-f31-'));
process.env.SETTINGS_FILE_PATH = path.join(tmp, 'settings.json');
delete process.env.ENABLE_MATH_EXTRACTION;

const { extractMath, budgetSeconds } = require('../services/ai/mathExtractor');
const { attachMathOverlays } = require('../services/ingestion/parsers/pdfMath');
const { applyMathOverlay, validOverlay } = require('../utils/mathOverlay');
const settingsService = require('../services/settings/settingsService');
const preprocessor = require('../services/semantic/preprocessor');

let server;
let serverPort;
let mockResponseStatus = 200;
let mockResponseBody = {};
let lastRequestBody = null;
let lastRequestHeaders = null;
let mockDelayMs = 0;

function startServer() {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', async () => {
        lastRequestHeaders = req.headers;
        if (mockDelayMs) await new Promise((r) => setTimeout(r, mockDelayMs));
        try {
          lastRequestBody = JSON.parse(body);
        } catch (_) {
          lastRequestBody = body;
        }
        res.writeHead(mockResponseStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(mockResponseBody));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      serverPort = server.address().port;
      resolve();
    });
  });
}

function stopServer() {
  return new Promise((resolve) => {
    if (server) {
      server.close(() => resolve());
    } else {
      resolve();
    }
  });
}

async function runTests() {
  console.log('================================================================');
  console.log('🚀 RUNNING F31 MATH EXTRACTOR TEST SUITE');
  console.log('================================================================\n');

  await startServer();
  const baseUrl = `http://127.0.0.1:${serverPort}`;
  let passed = 0;

  try {
    // -------------------------------------------------------------------------
    // T1: extractMath returns parsed dict on 200
    // -------------------------------------------------------------------------
    {
      mockResponseStatus = 200;
      mockResponseBody = {
        success: true,
        latex_blocks: [
          { page: 1, text_original: 'E = mc^2', latex: '\\(E = mc^2\\)' },
        ],
        stats: { total: 1, extracted: 1, failed: 0 },
        error: null,
      };

      const fakePdf = Buffer.from('%PDF-1.4 mock content');
      const result = await extractMath(fakePdf, { baseUrl });

      assert.ok(result, 'T1: Expected non-null result on 200');
      assert.strictEqual(result.success, true, 'T1: Expected success=true');
      assert.strictEqual(result.latexBlocks.length, 1, 'T1: Expected 1 latex block');
      assert.strictEqual(result.latexBlocks[0].textOriginal, 'E = mc^2');
      assert.strictEqual(result.latexBlocks[0].latex, '\\(E = mc^2\\)');
      assert.strictEqual(result.latexBlocks[0].page, 1);
      assert.strictEqual(result.stats.extracted, 1);

      // Verify payload sent was valid base64
      assert.ok(lastRequestBody?.pdf_base64, 'T1: Request must include pdf_base64');
      const decoded = Buffer.from(lastRequestBody.pdf_base64, 'base64').toString('utf8');
      assert.strictEqual(decoded, '%PDF-1.4 mock content');

      console.log('[PASS] T1: extractMath returns parsed dict on 200');
      passed++;
    }

    // -------------------------------------------------------------------------
    // T2: extractMath returns null on sidecar down
    // -------------------------------------------------------------------------
    {
      const fakePdf = Buffer.from('%PDF-1.4 mock content');
      // Port 1 is reserved and will fail connection immediately
      const result = await extractMath(fakePdf, { baseUrl: 'http://127.0.0.1:1', timeoutMs: 300 });
      assert.strictEqual(result, null, 'T2: Expected null when sidecar is down');

      console.log('[PASS] T2: extractMath returns null on sidecar down');
      passed++;
    }

    // -------------------------------------------------------------------------
    // T3: extractMath returns null on 500
    // -------------------------------------------------------------------------
    {
      mockResponseStatus = 500;
      mockResponseBody = { error: 'Internal server error in pdfmath' };

      const fakePdf = Buffer.from('%PDF-1.4 mock content');
      const result = await extractMath(fakePdf, { baseUrl });
      assert.strictEqual(result, null, 'T3: Expected null when sidecar returns HTTP 500');

      console.log('[PASS] T3: extractMath returns null on 500');
      passed++;
    }

    // -------------------------------------------------------------------------
    // T4: extractMath handles empty PDF gracefully
    // -------------------------------------------------------------------------
    {
      // Should not throw or contact server
      const emptyResult1 = await extractMath(Buffer.alloc(0), { baseUrl });
      assert.ok(emptyResult1, 'T4: Expected object for empty buffer');
      assert.strictEqual(emptyResult1.success, true);
      assert.strictEqual(emptyResult1.latexBlocks.length, 0);

      const emptyResult2 = await extractMath(null, { baseUrl });
      assert.ok(emptyResult2, 'T4: Expected object for null buffer');
      assert.strictEqual(emptyResult2.success, true);
      assert.strictEqual(emptyResult2.latexBlocks.length, 0);

      console.log('[PASS] T4: extractMath handles empty PDF gracefully');
      passed++;
    }

    // -------------------------------------------------------------------------
    // T5: Math blocks with proper \(...\) wrapping
    // -------------------------------------------------------------------------
    {
      mockResponseStatus = 200;
      mockResponseBody = {
        success: true,
        latex_blocks: [
          { page: 1, text_original: 'x + y = z', latex: '\\(x + y = z\\)' },
          { page: 2, text_original: 'int_0^1 f(x) dx', latex: '\\[\\int_0^1 f(x) dx\\]' },
        ],
        stats: { total: 2, extracted: 2, failed: 0 },
        error: null,
      };

      const fakePdf = Buffer.from('%PDF-1.4 mock content');
      const result = await extractMath(fakePdf, { baseUrl });

      assert.ok(result, 'T5: Result must be non-null');
      assert.strictEqual(result.latexBlocks.length, 2);

      const inlineBlock = result.latexBlocks[0];
      assert.ok(inlineBlock.latex.startsWith('\\('), 'T5: Inline math must start with \\(');
      assert.ok(inlineBlock.latex.endsWith('\\)'), 'T5: Inline math must end with \\)');

      const displayBlock = result.latexBlocks[1];
      assert.ok(displayBlock.latex.startsWith('\\['), 'T5: Display math must start with \\[');
      assert.ok(displayBlock.latex.endsWith('\\]'), 'T5: Display math must end with \\]');

      console.log('[PASS] T5: Math blocks with proper \\(...\\) and \\[...\\] wrapping');
      passed++;
    }

    // -------------------------------------------------------------------------
    // T6: The time budget follows the page count; Node sends it and waits longer
    // -------------------------------------------------------------------------
    {
      mockResponseStatus = 200;
      mockResponseBody = { success: true, latex_blocks: [], truncated: true, pages_scanned: 7, error: null };
      const result = await extractMath(Buffer.from('%PDF-1.4'), { baseUrl, pageCount: 40 });
      assert.strictEqual(lastRequestBody.max_seconds, 480, 'T6: 40 pages x 12 s');
      assert.strictEqual(result.truncated, true);
      assert.strictEqual(result.pagesScanned, 7);
      assert.strictEqual(budgetSeconds(1), 60, 'T6: at least 60 s');
      assert.strictEqual(budgetSeconds(5000), 1800, 'T6: at most 30 min');
      console.log('[PASS] T6: time budget scales with page count');
      passed++;
    }

    // -------------------------------------------------------------------------
    // T7: The layer: matched on the block's own page, text never changed
    // -------------------------------------------------------------------------
    {
      const text = 'According to the theorem, a 2 + b 2 = c 2 holds for all right-angled triangles.';
      const p1 = { type: 'paragraph', sourcePage: 1, text: 'Nothing here: a 2 + b 2 = c 2 is on page two only.' };
      const p2 = { type: 'paragraph', sourcePage: 2, text };
      const chapters = [{ canonicalBlocks: [p1, { type: 'table', sourcePage: 2, headers: [], rows: [] }, p2] }];
      const { attached } = attachMathOverlays(chapters, [
        { page: 2, textOriginal: 'a2+b2=c2', latex: '\\(a^{2} + b^{2} = c^{2}\\)' },
      ]);
      assert.strictEqual(attached, 1);
      assert.strictEqual(p2.text, text, 'T7: block.text unchanged');
      assert.strictEqual(p1.mathOverlay, undefined, 'T7: page 1 is not page 2');
      const [o] = p2.mathOverlay;
      assert.strictEqual(text.slice(o.start, o.end), 'a 2 + b 2 = c 2', 'T7: offsets cover the spaced text');
      assert.strictEqual(o.display, false);
      assert.strictEqual(
        applyMathOverlay(p2.text, p2.mathOverlay),
        'According to the theorem, \\(a^{2} + b^{2} = c^{2}\\) holds for all right-angled triangles.',
        'T7: applied, the surrounding text is intact'
      );
      console.log('[PASS] T7: overlay matched per page; text unchanged');
      passed++;
    }

    // -------------------------------------------------------------------------
    // T8: What is not used: short, fragments, prose, plain numbers, mid-word, not found
    // -------------------------------------------------------------------------
    {
      const block = { type: 'paragraph', sourcePage: 3, text: 'Set x ≤ y, then s0,1 and IMES({8 } and 254 and ab+c1 end.' };
      const { attached, skipped } = attachMathOverlays([{ canonicalBlocks: [block] }], [
        { page: 3, textOriginal: '≤', latex: '\\(\\le\\)' },                      // short
        { page: 3, textOriginal: 'IMES({8', latex: '\\(I_{MES}(\\lbrace 8\\)' },  // unbalanced
        { page: 3, textOriginal: 'y, then', latex: '\\(y, then\\)' },             // ends on nothing, but prose
        { page: 3, textOriginal: '254', latex: '\\(\\mathrm{254}\\)' },           // plain
        { page: 3, textOriginal: 'b+c', latex: '\\(b+c\\)' },                     // inside "ab+c1"
        { page: 3, textOriginal: 'q+r', latex: '\\(q+r\\)' },                     // not on the page
        { page: 3, textOriginal: 'x + y ≤', latex: '\\(x + y \\le\\)' },                  // ends on an operator
        { page: 3, textOriginal: '2,2', latex: '\\(\\begin{matrix} \\\\ 2,2 \\end{matrix}\\)' }, // matrix piece
        { page: 3, textOriginal: 's0,1', latex: '\\(\\mathrm{s}_{\\mathrm{0},\\mathrm{1}}\\)' }, // kept
      ]);
      assert.strictEqual(attached, 1, `T8: only s0,1 is kept (${JSON.stringify(skipped)})`);
      assert.deepStrictEqual(skipped, { short: 1, fragment: 3, prose: 1, plain: 1, not_found: 2 });
      const [o] = block.mathOverlay;
      assert.strictEqual(block.text.slice(o.start, o.end), 's0,1');
      assert.strictEqual(o.latex, '\\mathrm{s}_{\\mathrm{0},\\mathrm{1}}');
      console.log('[PASS] T8: short, fragments, prose, plain, mid-word and missing formulas skipped');
      passed++;
    }

    // -------------------------------------------------------------------------
    // T9: Repeats take successive places; no overlap with each other or $…$ already there;
    //     display maths of one glyph is kept; $& and spacing noise are safe
    // -------------------------------------------------------------------------
    {
      const text = 'First k 1 + k 2 then $k_1+k_2$ and k 1 + k 2 again; Σ alone.';
      const block = { type: 'quote', sourcePage: 5, text };
      const { attached } = attachMathOverlays([{ canonicalBlocks: [block] }], [
        { page: 5, textOriginal: 'k1+k2', latex: '\\(k_{1} + k_{2}\\)' },
        { page: 5, textOriginal: 'k1+k2', latex: '\\(k_{1} \\mskip 3.5mu + \\mathrm{ } k_{2}\\)' },
        { page: 5, textOriginal: 'k1+k2', latex: '\\(k_{1} + k_{2}\\)' },   // a third: no free place
        { page: 5, textOriginal: 'Σ', latex: '\\[\\Sigma $& \\]' },
      ]);
      assert.strictEqual(attached, 3);
      const spans = block.mathOverlay.map((o) => text.slice(o.start, o.end));
      assert.deepStrictEqual(spans, ['k 1 + k 2', 'k 1 + k 2', 'Σ']);
      assert.ok(block.mathOverlay[0].end <= text.indexOf('$'), 'T9: first before the $…$');
      assert.ok(block.mathOverlay[1].start > text.lastIndexOf('$'), 'T9: second after it');
      assert.strictEqual(block.mathOverlay[1].latex, 'k_{1} + k_{2}', 'T9: pdfmath spacing noise removed');
      assert.strictEqual(block.mathOverlay[2].display, true);
      assert.strictEqual(block.text, text);
      assert.ok(applyMathOverlay(text, block.mathOverlay).includes('\\[\\Sigma $&\\]'), 'T9: $& kept literally');
      console.log('[PASS] T9: repeats, existing maths, display glyphs, $& safety');
      passed++;
    }

    // -------------------------------------------------------------------------
    // T10: An overlay that does not fit the text is ignored whole; the preprocessor applies it
    // -------------------------------------------------------------------------
    {
      assert.strictEqual(applyMathOverlay('abc', [{ start: 1, end: 9, latex: 'x', display: false }]), 'abc');
      assert.strictEqual(applyMathOverlay('abcdef', [
        { start: 3, end: 5, latex: 'y', display: false },
        { start: 0, end: 2, latex: 'x', display: false },
      ]), 'abcdef', 'T10: out of order');
      assert.deepStrictEqual(validOverlay('abc', undefined), []);
      const units = preprocessor.preprocessBlocks([
        { type: 'paragraph', sourcePage: 1, text: 'Let s 0 , 1 be the byte.', mathOverlay: [{ start: 4, end: 11, latex: 's_{0,1}', display: false }] },
      ], { bookId: 'b', chapterId: 'c' });
      assert.strictEqual(units[0].textContent, 'Let \\(s_{0,1}\\) be the byte.');
      assert.strictEqual(units[0].canonicalBlock.text, 'Let s 0 , 1 be the byte.', 'T10: block keeps the page text');
      console.log('[PASS] T10: invalid overlays ignored; synthesis input gets the LaTeX');
      passed++;
    }

    // -------------------------------------------------------------------------
    // T12: The long call (not fetch, whose 5-minute header wait broke a 6-minute pdfmath run)
    //      sends the sidecar token and keeps its own timeout
    // -------------------------------------------------------------------------
    {
      const saved = { url: process.env.PYTHON_SIDECAR_URL, token: process.env.DUNNELENS_TOKEN };
      process.env.PYTHON_SIDECAR_URL = baseUrl;
      process.env.DUNNELENS_TOKEN = 'test-token-0000';
      try {
        mockResponseStatus = 200;
        mockResponseBody = { success: true, latex_blocks: [], error: null };
        const ok = await extractMath(Buffer.from('%PDF-1.4'), { baseUrl });
        assert.ok(ok && ok.success);
        assert.strictEqual(lastRequestHeaders.authorization, 'Bearer test-token-0000');
        mockDelayMs = 400;
        const late = await extractMath(Buffer.from('%PDF-1.4'), { baseUrl, timeoutMs: 100 });
        assert.strictEqual(late, null, 'T12: past timeoutMs gives null');
      } finally {
        mockDelayMs = 0;
        if (saved.url === undefined) delete process.env.PYTHON_SIDECAR_URL; else process.env.PYTHON_SIDECAR_URL = saved.url;
        if (saved.token === undefined) delete process.env.DUNNELENS_TOKEN; else process.env.DUNNELENS_TOKEN = saved.token;
      }
      console.log('[PASS] T12: long call sends the token and times out on its own clock');
      passed++;
    }

    // -------------------------------------------------------------------------
    // T11: Setting pdfMathExtraction: off by default, boolean only, saved
    // -------------------------------------------------------------------------
    {
      settingsService.init();
      assert.strictEqual(settingsService.get().pdfMathExtraction, false);
      assert.throws(() => settingsService.update({ pdfMathExtraction: 'yes' }), /pdfMathExtraction must be a boolean/);
      settingsService.update({ pdfMathExtraction: true });
      assert.strictEqual(settingsService.get().pdfMathExtraction, true);
      await settingsService.writePromise;
      const onDisk = JSON.parse(fs.readFileSync(process.env.SETTINGS_FILE_PATH, 'utf8'));
      assert.strictEqual(onDisk.pdfMathExtraction, true);
      console.log('[PASS] T11: setting pdfMathExtraction');
      passed++;
    }

    console.log('\n================================================================');
    console.log(`RESULTS: ${passed} passed, 0 failed`);
    console.log('================================================================\n');

  } finally {
    await stopServer();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('\n❌ F31 MATH EXTRACTOR TEST SUITE FAILED:', err);
  process.exit(1);
});

