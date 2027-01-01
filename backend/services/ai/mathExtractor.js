/**
 * backend/services/ai/mathExtractor.js
 *
 * Math extraction client connecting to the Python sidecar via pdfmath.
 * Recovers LaTeX math blocks from PDFs with proper \( ... \) and \[ ... \] wrapping.
 * Returns null if sidecar is unavailable or returns an error.
 */

'use strict';

const { resolveBaseUrl, postJsonLong } = require('./sidecarBase');

// The sidecar's time budget (pdfmath_sidecar/extract.py budget_for): 12 s a page, 60 s to
// 30 min. pdfmath is slow (about 8 s a page on an 8 GB M1). Node waits a minute longer.
const SECONDS_PER_PAGE = 12;
const MIN_SECONDS = 60;
const MAX_SECONDS = 1800;
function budgetSeconds(pageCount) {
  return Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, (Number(pageCount) || 0) * SECONDS_PER_PAGE));
}

/**
 * Extracts math formulas from a PDF buffer via the Python sidecar.
 *
 * @param {Buffer} pdfBuffer
 * @param {object|string} [options]
 * @param {string} [options.baseUrl]
 * @param {number} [options.pageCount] sets the sidecar's time budget and how long to wait
 * @param {number} [options.timeoutMs]
 * @returns {Promise<{
 *   success: boolean,
 *   latexBlocks: Array<{ page: number, textOriginal: string, latex: string }>,
 *   stats: { total: number, extracted: number, failed: number },
 *   truncated: boolean,
 *   pagesScanned: number,
 *   error: string | null
 * } | null>}
 */
async function extractMath(pdfBuffer, options = {}) {
  const isBufferLike = pdfBuffer && (
    Buffer.isBuffer(pdfBuffer) ||
    typeof pdfBuffer === 'string' ||
    ArrayBuffer.isView(pdfBuffer) ||
    pdfBuffer instanceof ArrayBuffer
  );

  const length = isBufferLike ? (pdfBuffer.length ?? pdfBuffer.byteLength ?? 0) : 0;

  if (!isBufferLike || length === 0) {
    return {
      success: true,
      latexBlocks: [],
      stats: { total: 0, extracted: 0, failed: 0 },
      truncated: false,
      pagesScanned: 0,
      error: null,
    };
  }

  const baseUrl = typeof options === 'string' ? options : options?.baseUrl;
  const targetUrl = resolveBaseUrl(baseUrl);
  const pageCount = typeof options === 'object' ? options?.pageCount : undefined;
  const budget = budgetSeconds(pageCount);
  const timeoutMs = (typeof options === 'object' && options?.timeoutMs)
    ? options.timeoutMs
    : (budget + 60) * 1000;

  const pdfBase64 = Buffer.isBuffer(pdfBuffer)
    ? pdfBuffer.toString('base64')
    : Buffer.from(pdfBuffer).toString('base64');

  let res;
  try {
    // Not fetch: pdfmath takes minutes, past fetch's 5-minute wait for headers.
    res = await postJsonLong(`${targetUrl}/v1/math/extract`, { pdf_base64: pdfBase64, max_seconds: budget }, { timeoutMs });
  } catch (err) {
    console.warn(`[MathExtractor] sidecar unavailable: ${err.message}`);
    return null;
  }

  if (!res.ok) {
    console.warn(`[MathExtractor] sidecar returned HTTP ${res.status}`);
    return null;
  }

  try {
    const data = await res.json();
    const rawBlocks = data.latex_blocks || data.latexBlocks || [];
    const latexBlocks = rawBlocks.map((b) => ({
      page: b.page,
      textOriginal: b.text_original || b.textOriginal || '',
      latex: b.latex || '',
    }));

    return {
      success: Boolean(data.success),
      latexBlocks,
      stats: data.stats || {
        total: latexBlocks.length,
        extracted: latexBlocks.length,
        failed: 0,
      },
      truncated: Boolean(data.truncated),
      pagesScanned: Number.isInteger(data.pages_scanned) ? data.pages_scanned : 0,
      error: data.error || null,
    };
  } catch (parseErr) {
    console.warn(`[MathExtractor] failed to parse response: ${parseErr.message}`);
    return null;
  }
}

module.exports = {
  extractMath,
  budgetSeconds,
};
module.exports.extractMath = extractMath;
module.exports.default = extractMath;

