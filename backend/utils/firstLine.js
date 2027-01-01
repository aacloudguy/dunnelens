'use strict';
/**
 * The first line of a chapter's text, for naming a chapter that has no title of its own: a poem
 * without a title is known by its first line, as indexes of poetry list it (session 63). The
 * source card says "First line:" for it (semantic/chunkChapters.js).
 */

const FIRST_LINE_MAX = 90;
/** A line that is only a section number: "42", "42.", "XIV". */
const BARE_NUMBER = /^(?:\d+|[IVXLC]+)[.)]?$/;

/** The first line of a chapter's blocks, without its headings and bare section numbers. */
function firstLineOf(blocks) {
  for (const b of blocks || []) {
    if (!b || b.type === 'heading') continue;
    const item = Array.isArray(b.items) ? b.items[0] : null;
    const text = b.text || (typeof item === 'string' ? item : item?.text) || '';
    const line = String(text).split('\n').map((l) => l.trim()).find((l) => l && !BARE_NUMBER.test(l));
    if (!line) continue;
    return line.length > FIRST_LINE_MAX ? `${line.slice(0, FIRST_LINE_MAX).trimEnd()}…` : line;
  }
  return null;
}

/**
 * The title of a chapter with no heading whose text opens with verse: its first line. Null for
 * anything else (prose without a heading keeps "Chapter N").
 */
function verseTitle(blocks) {
  if (!Array.isArray(blocks) || blocks.some((b) => b?.type === 'heading')) return null;
  const first = blocks.find((b) => b && String(b.text || '').trim());
  return first?.verse === true ? firstLineOf([first]) : null;
}

module.exports = { firstLineOf, verseTitle, FIRST_LINE_MAX };
