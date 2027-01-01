/**
 * backend/services/ingestion/legacyFontNormalizer.js
 *
 * Normalizes legacy font-encoding Private Use Area glyphs to standard
 * Unicode. PDFs produced by MathType, older LaTeX pipelines, and MS Word
 * equations emit glyph indices in the PUA range that pdfjs extracts
 * faithfully but browsers cannot render (visible as tofu boxes).
 *
 * F8E5-F8FE is Adobe's range for the pieces of tall brackets (top, middle, bottom, and the part
 * that repeats). Unicode has the same pieces at U+239B-23AE; FIPS 197's own font table names them
 * so. Until 2026-12-26 the pieces of one tall "(" were read as "(", "[" and "{".
 *
 * Characters nobody can read are said, not hidden: control codes and U+FFFD, which a font without
 * a usable text table gives, become the placeholder too, and countUnreadable() counts them for the
 * import report (docs/PDF_IMPORT.md).
 */

'use strict';

const LEGACY_PUA_MAP = {
  '\uF8E6': '\u23D0', '\uF8E7': '\u23AF',
  '\uF8EB': '\u239B', '\uF8EC': '\u239C', '\uF8ED': '\u239D', // ( top, extension, bottom
  '\uF8EE': '\u23A1', '\uF8EF': '\u23A2', '\uF8F0': '\u23A3', // [
  '\uF8F1': '\u23A7', '\uF8F2': '\u23A8', '\uF8F3': '\u23A9', '\uF8F4': '\u23AA', // {
  '\uF8F5': '\u23AE', // integral extension
  '\uF8F6': '\u239E', '\uF8F7': '\u239F', '\uF8F8': '\u23A0', // )
  '\uF8F9': '\u23A4', '\uF8FA': '\u23A5', '\uF8FB': '\u23A6', // ]
  '\uF8FC': '\u23AB', '\uF8FD': '\u23AC', '\uF8FE': '\u23AD', // }
};

// Honest placeholder for unmapped PUA. Design doc Option D: rather than
// guess a glyph, show the reader that notation could not be rendered.
const UNMAPPED_PLACEHOLDER = '\u27E8?\u27E9'; // < ?>

function isLegacyPua(ch) {
  const cp = ch.codePointAt(0);
  return cp >= 0xE000 && cp <= 0xF8FF;
}

/** Control codes that are not white space, and the mark for a character that could not be read. */
function isUnreadable(ch) {
  const cp = ch.codePointAt(0);
  return (cp < 0x20 && !/\s/.test(ch)) || (cp >= 0x7F && cp <= 0x9F && cp !== 0x85) || cp === 0xFFFD;
}

/** How many characters of the text stand as the placeholder once it is normalized. */
function countUnreadable(text) {
  let n = 0;
  for (const ch of text || '') if (isUnreadable(ch) || (isLegacyPua(ch) && !LEGACY_PUA_MAP[ch])) n += 1;
  return n;
}

const seenUnmapped = new Set();
function logUnmappedPua(ch) {
  const cp = ch.codePointAt(0);
  const key = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
  if (!seenUnmapped.has(key)) {
    seenUnmapped.add(key);
    console.warn(
      `[LegacyFont] Unmapped PUA glyph ${key} — rendered as placeholder. Add to LEGACY_PUA_MAP when confirmed.`
    );
  }
}

function normalizeLegacyGlyphs(text) {
  if (!text || typeof text !== 'string') return text;
  let result = '';
  let changed = false;
  for (const ch of text) {
    const mapped = LEGACY_PUA_MAP[ch];
    if (mapped !== undefined) {
      result += mapped;
      changed = true;
    } else if (isLegacyPua(ch)) {
      result += UNMAPPED_PLACEHOLDER;
      changed = true;
      logUnmappedPua(ch);
    } else if (isUnreadable(ch)) {
      result += UNMAPPED_PLACEHOLDER;
      changed = true;
    } else {
      result += ch;
    }
  }
  return changed ? result : text;
}

module.exports = {
  normalizeLegacyGlyphs,
  countUnreadable,
  LEGACY_PUA_MAP,
  UNMAPPED_PLACEHOLDER,
  isLegacyPua,
};
