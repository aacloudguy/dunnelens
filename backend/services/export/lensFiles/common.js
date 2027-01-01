'use strict';
/** What every Lens Reading file says the same way (docs/LENS_EXPORT.md). */

const PARTS = { distilled: 'Distilled version', lens: 'Lens Reading', original: 'Original text' };

/**
 * The notice at the top of a file. The export is derived text, so it says so first (the two-view
 * rule: derived text is never presented as the source).
 */
function notices(model, { includeOriginal }) {
  const out = [
    'Lens Reading: written by DunneLens from the original, not the original text. '
    + (includeOriginal
      ? `The Source link after a passage opens the paragraph it came from, in ${PARTS.original} at the end.`
      : 'The Source note after a passage names the chapter and paragraph of the original it came from.'),
  ];
  const { distilledChapters: some = 0, lensPages: all } = model.stats;
  if (some > 0) {
    out.push(`The ${PARTS.distilled} before it was made by DunneLens from the Lens Reading: short facts, each with a link to the paragraph of the Lens Reading it came from.${some < all ? ` It has ${some} of the ${all} chapters.` : ''}`);
  }
  if (model.stats.unsourcedSentences > 0) {
    out.push('A sentence ending in † has no source in the original.');
  }
  if (model.stats.yourParagraphs > 0) {
    out.push('A paragraph ending in ‡ is in your own words; quoted original text is set as a quotation.');
  }
  if (model.stats.editedParagraphs > 0) {
    out.push('In a paragraph ending in (edited), the underlined words are the ones you added or changed.');
  }
  if (model.stats.highlights > 0 || model.stats.unplaced > 0) {
    out.push(model.stats.notes > 0
      ? 'Your highlights are marked; a number after a passage leads to your note at the end of its chapter.'
      : 'Your highlights are marked.');
  }
  return out;
}

/** The file name's base: "<Title> (Lens Reading)". */
function fileBase(safeTitle) {
  return `${safeTitle} (Lens Reading)`;
}

/** BCP 47 tag for the book, from its bibliographic record, else English. */
function bookLanguage(book) {
  const lang = String(book?.bibliographic?.language || book?.language || '').trim();
  return /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(lang) ? lang : 'en';
}

/** Said under a chapter whose distilled version is older than its Lens Reading. */
const STALE = 'The Lens Reading of this chapter has changed since these facts were made.';

/** A chapter's distilled version as model blocks: a heading for each topic and its facts as a list. */
function distilledBlocks({ topics }) {
  return topics.flatMap(({ spans, facts }) => [
    ...(spans.length ? [{ type: 'heading', level: 2, spans }] : []),
    { type: 'list', ordered: false, items: facts },
  ]);
}

/** The chapters that have a distilled version. */
const distilledChapters = (model) => model.lens.filter((ch) => ch.distilled);

/** Heading and explanation of the section for highlights whose words are gone. */
const UNPLACED = {
  title: 'Unplaced notes',
  text: 'These highlights were made on words that are no longer in the Lens Reading (it was edited or compressed again). They are kept here as you wrote them.',
};

module.exports = { STALE, distilledBlocks, distilledChapters, PARTS, UNPLACED, notices, fileBase, bookLanguage };
