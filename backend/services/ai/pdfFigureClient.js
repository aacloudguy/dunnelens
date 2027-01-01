'use strict';
/**
 * Pictures of a PDF's figures, from the sidecar (POST /v1/parse/pdf-figures; docs/PDF_IMPORT.md).
 *
 * Never throws. A figure without a picture keeps its words, and the import says how many.
 */

const { resolveBaseUrl, postJsonLong } = require('./sidecarBase');

const TIMEOUT_MS = 10 * 60 * 1000;
const AT_ONCE = 40; // keeps each answer small

/**
 * @param {Buffer} pdfBuffer
 * @param {Array<{page: number, box: number[]}>} wanted
 * @returns {Promise<Array<{mime: string, width: number, height: number, data: Buffer}|null>>} one for each wanted
 */
async function drawPdfFigures(pdfBuffer, wanted, opts = {}) {
  const drawn = [];
  const pdf_base64 = wanted.length ? Buffer.from(pdfBuffer).toString('base64') : '';
  for (let i = 0; i < wanted.length; i += AT_ONCE) {
    const part = wanted.slice(i, i + AT_ONCE);
    let figures = [];
    try {
      const res = await postJsonLong(
        `${resolveBaseUrl(opts.baseUrl)}/v1/parse/pdf-figures`,
        { pdf_base64, figures: part.map(({ page, box }) => ({ page, box })) },
        { timeoutMs: opts.timeoutMs || TIMEOUT_MS },
      );
      if (res.ok) figures = (await res.json())?.figures || [];
    } catch (err) {
      console.warn(`[Ingestion] PDF figures: ${err.message}`);
    }
    for (let k = 0; k < part.length; k += 1) {
      const f = figures[k];
      const isPicture = /^image\/(png|jpeg)$/.test(f?.mime) && typeof f.data === 'string';
      drawn.push(isPicture ? { mime: f.mime, width: f.width, height: f.height, data: Buffer.from(f.data, 'base64') } : null);
    }
  }
  return drawn;
}

module.exports = { drawPdfFigures };
