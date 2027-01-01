'use strict';
/**
 * Every line of a PDF with its place, size and style, from the sidecar's PyMuPDF
 * (POST /v1/parse/pdf-text; docs/PDF_IMPORT.md).
 *
 * Never throws: without it the parser reads the lines with pdfjs, and the import says so.
 */

const { resolveBaseUrl, postJsonLong } = require('./sidecarBase');

// About 60 pages a second on an 8 GB M1.
const TIMEOUT_MS = 10 * 60 * 1000;

const isLine = (l) => Number.isFinite(l?.x0) && Number.isFinite(l.y) && Array.isArray(l.o) && Array.isArray(l.spans);

/**
 * @param {Buffer} pdfBuffer
 * @param {{baseUrl?: string, timeoutMs?: number}} [opts]
 * @returns {Promise<{pages: object[]|null, warning: string|null}>}
 */
async function readPdfText(pdfBuffer, opts = {}) {
  const none = (warning) => ({ pages: null, warning });
  if (!pdfBuffer || !pdfBuffer.length) return none('empty_pdf_buffer');
  let data;
  try {
    const res = await postJsonLong(
      `${resolveBaseUrl(opts.baseUrl)}/v1/parse/pdf-text`,
      { pdf_base64: Buffer.from(pdfBuffer).toString('base64') },
      { timeoutMs: opts.timeoutMs || TIMEOUT_MS },
    );
    if (!res.ok) return none(`sidecar_http_${res.status}`);
    data = await res.json();
  } catch (err) {
    return none(err?.name === 'TimeoutError' ? 'pdf_text_timeout' : 'sidecar_unavailable');
  }
  const pages = Array.isArray(data?.pages) ? data.pages : [];
  if (!pages.length || !pages.every((p) => Number.isInteger(p?.num) && Array.isArray(p.lines) && p.lines.every(isLine))) {
    return none(data?.warnings?.[0] || 'bad_sidecar_response');
  }
  return { pages, warning: null };
}

module.exports = { readPdfText };
