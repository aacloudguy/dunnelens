'use strict';
/**
 * Ruled tables in a PDF, from the sidecar's PyMuPDF (POST /v1/parse/pdf-tables; roadmap 5b,
 * docs/MATHS_AND_TABLES.md). The token is added by utils/sidecarAuth.js, as for every sidecar
 * call.
 *
 * Never throws: import goes on without tables when the sidecar is missing or fails, and the
 * caller records the warning.
 */

const { resolveBaseUrl, postJsonLong } = require('./sidecarBase');

// The sidecar sets its own time budget from the page count (at most 900 s, parse/pdf_tables.py)
// and stops there, saying so (truncated). Node waits a little longer than that.
const TIMEOUT_MS = (900 + 60) * 1000;

/**
 * @param {Buffer} pdfBuffer
 * @param {{baseUrl?: string, timeoutMs?: number}} [opts]
 * @returns {Promise<{ok: boolean, tables: Array<{page: number, bbox: number[], headers: string[], rows: string[][]}>, truncated: boolean, warning: string|null}>}
 */
async function detectPdfTables(pdfBuffer, opts = {}) {
  const none = (warning) => ({ ok: false, tables: [], truncated: false, warning });
  if (!pdfBuffer || !pdfBuffer.length) return none('empty_pdf_buffer');
  let res;
  try {
    // Not fetch: a long book can take past fetch's 5-minute wait for headers.
    res = await postJsonLong(
      `${resolveBaseUrl(opts.baseUrl)}/v1/parse/pdf-tables`,
      { pdf_base64: Buffer.from(pdfBuffer).toString('base64') },
      { timeoutMs: opts.timeoutMs || TIMEOUT_MS },
    );
  } catch (err) {
    return none(err?.name === 'TimeoutError' ? 'table_detection_timeout' : 'sidecar_unavailable');
  }
  if (!res.ok) return none(`sidecar_http_${res.status}`);
  let data;
  try {
    data = await res.json();
  } catch (_) {
    return none('bad_sidecar_response');
  }
  const tables = (Array.isArray(data?.tables) ? data.tables : []).filter(
    (t) =>
      Number.isInteger(t?.page) &&
      Array.isArray(t.bbox) && t.bbox.length === 4 && t.bbox.every(Number.isFinite) &&
      Array.isArray(t.rows) && t.rows.every(Array.isArray)
  ).map((t) => ({
    page: t.page,
    bbox: t.bbox,
    headers: Array.isArray(t.headers) ? t.headers.map(String) : [],
    rows: t.rows.map((r) => r.map((c) => (c == null ? '' : String(c)))),
  }));
  const warnings = Array.isArray(data?.warnings) ? data.warnings : [];
  return {
    ok: true,
    tables,
    truncated: Boolean(data?.truncated),
    warning: data?.truncated
      ? `table_detection_stopped_after_page_${data.pages_scanned}`
      : (warnings.find((w) => /password|failed_to_open|not_installed/.test(w)) || null),
  };
}

module.exports = { detectPdfTables };
