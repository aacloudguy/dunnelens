'use strict';
/**
 * Where a source's license is kept: the short facts in the book's metadata (`licenses`, which
 * every book list carries), the text in book_representations, read only when someone opens it.
 */
const representationRepository = require('../repositories/representationRepository');

const typeFor = (id) => `SOURCE_LICENSE:${id}`;

/**
 * @param {string} bookId
 * @param {object[]} [licenses]  from ingestion/sourceLicense.js
 * @param {string} [source]  the title of the source, in a dossier of several
 * @returns {object[]} the facts for metadata.licenses
 */
function save(bookId, licenses, source) {
  return (licenses || []).map(({ text, ...facts }) => {
    if (text) representationRepository.saveBookRepresentation({ bookId, type: typeFor(facts.id), content: text });
    return { ...facts, hasText: Boolean(text), ...(source ? { source } : {}) };
  });
}

function getText(bookId, id) {
  return representationRepository.getBookRepresentation(bookId, typeFor(id))?.content || null;
}

module.exports = { save, getText };
