'use strict';
/**
 * The Lens Reading as a PDF (docs/LENS_EXPORT.md). Node writes one HTML document; the sidecar lays
 * it out with MuPDF (POST /v1/export/pdf), which embeds its fonts (a serif, a sans and a CJK
 * fallback), keeps the internal links and builds the outline from the h1 and h2 headings.
 */

const { esc, titleHtml, blocksHtml, notesHtml, unplacedHtml, distilledHtml, distilledId, chapterId, CSS } = require('./xhtml');
const { PARTS, UNPLACED, distilledChapters, notices, bookLanguage } = require('./common');
const { fallbackNotice } = require('../lensModel');

/** Print-only additions: each part and chapter starts a page. */
const PDF_CSS = `${CSS}
.part { page-break-before: always; }
section.chapter { page-break-before: always; }
`;

/** Letter where it is the custom (the US, Canada, Mexico, the Philippines and a few more), else A4. */
function paperFor(locale = Intl.DateTimeFormat().resolvedOptions().locale) {
  const region = (/-([A-Z]{2})\b/.exec(String(locale)) || [])[1];
  return ['US', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE', 'PR', 'GT', 'CR', 'SV', 'PA', 'NI', 'DO'].includes(region) ? 'letter' : 'a4';
}

/**
 * @param {ReturnType<import('../lensModel').buildLensModel>} model
 * @param {{includeOriginal: boolean}} opts
 * @returns {string}
 */
function buildPdfHtml(model, { includeOriginal }) {
  const { book } = model;
  const withOriginal = includeOriginal && model.sources.length > 0;
  const ctx = { includeOriginal: withOriginal, hrefFor: (key, anchor) => `#${anchor || chapterId(key)}` };
  const title = String(book.title || 'Untitled');
  const out = [`<h1>${esc(title)}</h1>`];
  if (book.author) out.push(`<p class="byline">by ${esc(book.author)}</p>`);
  out.push(`<p class="notice">${esc(notices(model, { includeOriginal: withOriginal }).join(' '))}</p>`);

  const facts = distilledChapters(model);
  if (facts.length) out.push(`<h1 class="part">${PARTS.distilled}</h1>`);
  // Short, so its chapters follow one another on the page.
  for (const ch of facts) out.push(`<section id="${distilledId(ch.key)}"><h2>${titleHtml(ch)}</h2>`, distilledHtml(ch, ctx), '</section>');

  out.push(`<h1 class="part">${PARTS.lens}</h1>`);
  model.lens.forEach((ch, i) => {
    const why = fallbackNotice(ch);
    out.push(
      `<section class="${i ? 'chapter' : ''}" id="${chapterId(ch.key)}"><h2>${titleHtml(ch)}</h2>`,
      why ? `<p class="notice">${esc(why)}</p>` : '',
      blocksHtml(ch.blocks, ctx, 1),
      notesHtml(ch.notes),
      '</section>',
    );
  });
  if (model.unplaced && model.unplaced.length) {
    out.push(`<section class="chapter" id="unplaced-notes">${unplacedHtml(model.unplaced, UNPLACED)}</section>`);
  }
  if (withOriginal) {
    out.push(`<h1 class="part">${PARTS.original}</h1>`);
    model.sources.forEach((ch, i) => {
      out.push(`<section class="${i ? 'chapter' : ''}" id="${chapterId(ch.key)}"><h2>${titleHtml(ch)}</h2>`, blocksHtml(ch.blocks, ctx, 2), '</section>');
    });
  }
  const lang = bookLanguage(book);
  return `<!DOCTYPE html><html lang="${lang}"><head><meta charset="UTF-8"/><title>${esc(title)}</title></head><body>\n${out.filter(Boolean).join('\n')}\n</body></html>`;
}

/**
 * Lays the document out in the sidecar.
 * @returns {Promise<Buffer>}
 */
async function renderPdf(model, { includeOriginal, paper = paperFor() }) {
  const { renderPdf: post } = require('../../ai/pdfExportClient');
  const { book } = model;
  return post({
    html: buildPdfHtml(model, { includeOriginal }),
    css: PDF_CSS,
    title: `${book.title || 'Untitled'} (${PARTS.lens})`,
    author: book.author ? String(book.author) : '',
    paper,
  });
}

module.exports = { buildPdfHtml, renderPdf, paperFor, PDF_CSS };
