'use strict';
/**
 * Exports the sources a book cites (services/lens/references.js) as Markdown or BibTeX, saved to
 * Downloads. No model, nothing looked up online: only what the book prints.
 */
const bookRepository = require('../../repositories/bookRepository');
const { getReferences } = require('../lens/references');
const { safeTitle, saveExport } = require('./exportPaths');

const FORMATS = {
  markdown: { ext: '.md', render: (...a) => require('./referenceFiles/markdown').renderMarkdown(...a) },
  bibtex: { ext: '.bib', render: (...a) => require('./referenceFiles/bibtex').renderBibtex(...a) },
};

const fail = (message, status, code) => Object.assign(new Error(message), { status, code: `REFERENCES_EXPORT_${code}` });

/**
 * @param {object} opts
 * @param {string} opts.bookId
 * @param {'markdown'|'bibtex'} opts.format
 * @param {number[]} [opts.pick]  places in the list to export; without it, all
 * @param {number} [opts.of]      how long the list was that `pick` was made from
 */
function exportReferences({ bookId, format, pick, of }) {
  const fmt = Object.hasOwn(FORMATS, String(format)) ? FORMATS[format] : null;
  if (!fmt) throw fail('Choose Markdown or BibTeX.', 400, 'FORMAT');
  const book = bookRepository.getById(bookId);
  if (!book) throw fail('This book was not found. It may have been deleted; reload the library.', 404, 'BOOK_NOT_FOUND');
  const all = getReferences(bookId);
  let chosen = all.map((_, i) => i);
  if (pick !== undefined) {
    if (of !== all.length) throw fail('The references of this book have changed. Reload the page and export again.', 409, 'CHANGED');
    if (!Array.isArray(pick) || !pick.every((i) => Number.isInteger(i) && i >= 0 && i < all.length)) throw fail('These references are not in the list.', 400, 'PICK');
    chosen = [...new Set(pick)].sort((a, b) => a - b);
  }
  if (chosen.length === 0) throw fail('There are no references to export.', 409, 'EMPTY');
  const data = Buffer.from(fmt.render(book.title, all, chosen), 'utf8');
  const saved = saveExport(`${safeTitle(book.title)} (References)`, fmt.ext, data, fail);
  return { ...saved, count: chosen.length };
}

module.exports = { exportReferences };
