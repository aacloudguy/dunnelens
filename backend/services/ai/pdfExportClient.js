'use strict';
/**
 * The sidecar's PDF layout (POST /v1/export/pdf; docs/LENS_EXPORT.md). The token is added by
 * utils/sidecarAuth.js, as for every sidecar call.
 */

const { resolveBaseUrl } = require('./sidecarBase');

const TIMEOUT_MS = 5 * 60 * 1000;

class PdfExportError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * @param {{html: string, css: string, title: string, author: string, paper: 'a4'|'letter'}} body
 * @param {{baseUrl?: string, timeoutMs?: number}} [opts]
 * @returns {Promise<Buffer>}
 */
async function renderPdf(body, opts = {}) {
  let res;
  try {
    res = await fetch(`${resolveBaseUrl(opts.baseUrl)}/v1/export/pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs || TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError';
    throw new PdfExportError(
      timedOut
        ? 'Making the PDF took too long and was stopped.'
        : 'Making a PDF needs the DunneLens helper process, which is not running. Restart DunneLens and try again.',
      timedOut ? 504 : 503,
      timedOut ? 'LENS_EXPORT_PDF_TIMEOUT' : 'LENS_EXPORT_PDF_UNAVAILABLE',
    );
  }
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    const why = detail?.detail?.message || detail?.error || `status ${res.status}`;
    throw new PdfExportError(`Could not make the PDF: ${why}`, 502, 'LENS_EXPORT_PDF_FAILED');
  }
  return Buffer.from(await res.arrayBuffer());
}

module.exports = { renderPdf, PdfExportError };
