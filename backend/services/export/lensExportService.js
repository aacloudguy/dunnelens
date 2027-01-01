'use strict';
/**
 * Exports a book's Lens Reading as Markdown, PDF or EPUB, saved to Downloads
 * (docs/LENS_EXPORT.md). The content is lensModel.js, the same model as the DunneNote export.
 */

const { buildLensModel } = require('./lensModel');
const { safeTitle, saveExport } = require('./exportPaths');
const { fileBase } = require('./lensFiles/common');

const FORMATS = {
  markdown: { ext: '.md', render: (m, o) => Buffer.from(require('./lensFiles/markdown').renderMarkdown(m, o), 'utf8') },
  epub: { ext: '.epub', render: (m, o) => require('./lensFiles/epub').renderEpub(m, o) },
  pdf: { ext: '.pdf', render: (m, o) => require('./lensFiles/pdf').renderPdf(m, o) },
};

class LensExportError extends Error {
  constructor(message, status = 500, code = 'LENS_EXPORT_FAILED') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * @param {object} opts
 * @param {string} opts.bookId
 * @param {'markdown'|'pdf'|'epub'} opts.format
 * @param {boolean} opts.includeOriginal
 * @param {boolean} [opts.includeAnnotations]  the reader's highlights and notes (default true)
 * @param {boolean} [opts.includeDistilled]  the distilled version, as a part before the Lens Reading (default false)
 * @param {(path: string) => Promise<{status: number, body: any}>} opts.get  GET against this server
 * @returns {Promise<{path: string, name: string, folder: string, bytes: number, stats: object}>}
 */
async function exportLens({ bookId, format, includeOriginal, includeAnnotations = true, includeDistilled = false, get }) {
  const fmt = FORMATS[format];
  if (!fmt) throw new LensExportError(`Unknown format "${format}". Choose markdown, pdf or epub.`, 400, 'LENS_EXPORT_FORMAT');
  const { collectSnapshots } = require('./bundleService');
  const { snapshots } = await collectSnapshots({ bookId, get, chunks: false, distilled: includeDistilled === true });
  const model = buildLensModel((p) => snapshots.get(p), bookId, { annotations: includeAnnotations !== false, distilled: includeDistilled === true });
  if (!model) throw new LensExportError('Book not found.', 404, 'LENS_EXPORT_BOOK_NOT_FOUND');
  if (model.lens.length === 0) {
    throw new LensExportError('This book has no Lens Reading yet.', 409, 'LENS_EXPORT_EMPTY');
  }
  const data = await fmt.render(model, { includeOriginal: includeOriginal !== false });

  const saved = saveExport(fileBase(safeTitle(model.book.title)), fmt.ext, data,
    (message, status, code) => new LensExportError(message, status, `LENS_EXPORT_${code}`));
  return { ...saved, stats: model.stats };
}

module.exports = { exportLens, LensExportError, FORMATS };
