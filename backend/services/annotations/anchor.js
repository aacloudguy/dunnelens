'use strict';
/**
 * Where highlights and notes sit in a Lens chapter (chunk 4b, docs/LENS_EDITING_AND_ANNOTATIONS.md).
 *
 * Coordinates are offsets in a block's PLAIN TEXT: the words the Reader shows, without inline
 * markup (`**`, `*`, `` ` ``, `~~`, link syntax), with `\$` as `$`, figures left out and each
 * piece of mathematics kept whole in its source form (`$x^2$`). A paragraph is its sentences as
 * the Reader shows them, joined by one space. The frontend builds the same text from what it
 * renders (frontend/src/lib/annotationRanges.ts) and is the one that measures a selection; this
 * file decides, at read time, whether each annotation still matches the text:
 *   anchored  every range still holds the words it was made on
 *   moved     the words were found again (same chapter first, then the rest of the book)
 *   orphaned  the words are gone (an edit or a re-synthesis replaced them); kept, never deleted
 *
 * Units: a paragraph, heading, quote or callout is one unit keyed by its block id; each plain
 * item of a list is a unit keyed `<block id>/<item index>`. Tables, code and separators carry
 * no annotations.
 */

const { findMathSpans } = require('../../utils/mathSpans');
const { emphasisSpans } = require('../../utils/emphasis');
const { splitIntoSentences } = require('../semantic/provenanceResolver');
const { blocksWithIds } = require('../lens/lensEditService');
const { mendSentences } = require('../../utils/sentenceMend');

const SOURCE_TAGS = /\s*\[Source \d+\]/g;
const SOURCE_TAG_LISTS = /\s*\[Sources?\s+\d+(?:\s*[,–-]\s*(?:Sources?\s+)?\d+)*\]/gi;
const SOURCE_PARENS = /\s*\(Sources? \d+(?:\s*-\s*\d+)?(?:\s*,\s*\d+(?:\s*-\s*\d+)?)*\)/g;

const PREFIX_LEN = 32;

const cleanTags = (t) => String(t ?? '').replace(SOURCE_TAGS, '').replace(SOURCE_PARENS, '').trim();

// The Reader's inline parsing (CanonicalBlock.tsx, renderMarkdownInline): links and emphasis are
// found with mathematics masked, so emphasis may hold mathematics ("**$y$**") and a "*" inside
// mathematics never opens one. lensModel.inlineSpans splits mathematics out first, which is
// right for exports but not for counting what the Reader shows.
const MD_LINK = /(!?)\[([^\]\n]*)\]\(\s*((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"\n]*")?\s*\)/g;
const WEB_URL = /^(?:https?:\/\/\S+|mailto:\S+)$/i;

function maskMath(text) {
  let out = '';
  let last = 0;
  for (const sp of findMathSpans(text)) {
    out += text.slice(last, sp.start) + '\u0000'.repeat(sp.end - sp.start);
    last = sp.end;
  }
  return out + text.slice(last);
}

/** Text with its mathematics kept whole and \$ shown as $. */
function mathText(text) {
  let out = '';
  let last = 0;
  for (const sp of findMathSpans(text)) {
    out += text.slice(last, sp.start).replace(/\\\$/g, '$') + text.slice(sp.start, sp.end);
    last = sp.end;
  }
  return out + text.slice(last).replace(/\\\$/g, '$');
}

function emphasisPlain(str, masked, from, to) {
  let out = '';
  let last = from;
  for (const sp of emphasisSpans(masked, from, to)) {
    if (sp.start > last) out += mathText(str.slice(last, sp.start));
    out += sp.kind === 'code' ? str.slice(sp.start + 1, sp.end - 1) : emphasisPlain(str, masked, sp.start + sp.open, sp.end - sp.open);
    last = sp.end;
  }
  if (last < to) out += mathText(str.slice(last, to));
  return out;
}

const emphasisOnly = (s) => emphasisPlain(s, maskMath(s), 0, s.length);

/** The plain text of one run of inline Markdown (see the header). */
function plainOf(text) {
  const str = String(text ?? '');
  if (!str) return '';
  if (!str.includes('](')) return emphasisOnly(str);
  const masked = maskMath(str);
  let out = '';
  let last = 0;
  for (const mm of masked.matchAll(MD_LINK)) {
    const at = mm.index;
    if (at > last) out += emphasisOnly(str.slice(last, at));
    const labelStart = at + mm[1].length + 1;
    const label = str.slice(labelStart, labelStart + mm[2].length);
    const url = mm[3];
    if (!mm[1]) out += emphasisOnly(WEB_URL.test(url) ? label || url : label);
    last = at + mm[0].length;
  }
  if (last < str.length) out += emphasisOnly(str.slice(last));
  return out;
}

/** A Lens paragraph's sentences, or a list's items, as the Reader shows them (CanonicalBlock.tsx, extractSentencesFromBlock). */
function paragraphSentences(block) {
  if (block?.type === 'list') return (block.items || []).map((it) => cleanTags(typeof it === 'string' ? it : it?.text).replace(SOURCE_TAG_LISTS, '').trim());
  if (!cleanTags(block?.text)) return [];
  const raw = Array.isArray(block.sentences) && block.sentences.length
    ? block.sentences.map((s) => cleanTags(s?.text)).filter(Boolean)
    : splitIntoSentences(cleanTags(block.text));
  return mendSentences(raw.map((s) => s.replace(SOURCE_TAG_LISTS, '').trim()));
}

/** The units of a chapter's blocks, in reading order: [{key, text}]. */
function unitsOf(blocks) {
  const out = [];
  for (const b of blocksWithIds(blocks || [])) {
    if (!b || typeof b !== 'object' || !b.id) continue;
    switch (b.type) {
      case 'paragraph': {
        const sentences = paragraphSentences(b);
        if (sentences.length) out.push({ key: b.id, text: sentences.map(plainOf).join(' ') });
        break;
      }
      case 'heading':
      case 'callout':
        if (b.text) out.push({ key: b.id, text: plainOf(b.text) });
        break;
      case 'quote':
        if (b.text) out.push({ key: b.id, text: plainOf(cleanTags(b.text).replace(SOURCE_TAG_LISTS, '').trim()) });
        break;
      case 'list':
        (b.items || []).forEach((it, i) => {
          if (typeof it === 'string') out.push({ key: `${b.id}/${i}`, text: plainOf(it) });
        });
        break;
      default:
        break;
    }
  }
  return out;
}

/** The chapter's blocks as stored (lensEditService.storedBlocks without its fallback split). */
function chapterBlocks(smart) {
  const meta = smart?.metadata ?? {};
  if (Array.isArray(meta.canonicalBlocks) && meta.canonicalBlocks.length) return meta.canonicalBlocks;
  const content = String(smart?.content ?? '').trim();
  if (!content) return [];
  return content.split(/\n\s*\n/).map((t) => t.trim()).filter(Boolean).map((text) => ({ type: 'paragraph', text }));
}

// A letter or digit of a script that puts spaces between words. Chinese, Japanese, Thai and the
// like have no spaces, so any character there may begin or end a word.
const WORD_CHAR = /[\p{L}\p{N}_]/u;
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const isWordChar = (c) => Boolean(c) && WORD_CHAR.test(c) && !UNSPACED.test(c);

/**
 * Where needle occurs in hay. Words are not found inside other words ("art" in "start") unless
 * the range was made that way: midStart/midEnd say the highlight began or ended inside a word.
 */
function occurrences(hay, needle, { midStart = false, midEnd = false } = {}) {
  const out = [];
  if (!needle) return out;
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
    const end = i + needle.length;
    if (!midStart && isWordChar(needle[0]) && isWordChar(hay[i - 1])) continue;
    if (!midEnd && isWordChar(needle[needle.length - 1]) && isWordChar(hay[end])) continue;
    out.push(i);
  }
  return out;
}

/** How many characters a and b share at their ends (tailMatch) or starts (headMatch). */
function tailMatch(a, b) {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}
function headMatch(a, b) {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/**
 * The best place for one range's words among the units, or null.
 * Scored by the context the annotation remembers (prefix before the first range, suffix after
 * the last), the same unit, and closeness to the old offset.
 */
function locate(range, units, { prefix, suffix, first, last }) {
  let best = null;
  // Only the first range can begin, and only the last end, inside a word: the others run from or
  // to the edge of their unit. The remembered context tells whether they did.
  const text = range.text;
  const midStart = Boolean(first && prefix) && isWordChar(prefix[prefix.length - 1]) && isWordChar(text[0]);
  const midEnd = Boolean(last && suffix) && isWordChar(suffix[0]) && isWordChar(text[text.length - 1]);
  units.forEach((u, ui) => {
    for (const at of occurrences(u.text, text, { midStart, midEnd })) {
      let score = 0;
      if (u.key === range.blockId) score += 1000 - Math.min(999, Math.abs(at - (range.start || 0)));
      if (first && prefix) score += 10 * tailMatch(u.text.slice(Math.max(0, at - prefix.length), at), prefix);
      if (last && suffix) score += 10 * headMatch(u.text.slice(at + range.text.length), suffix);
      if (!best || score > best.score) best = { score, ui, range: { blockId: u.key, start: at, end: at + range.text.length, text: range.text } };
    }
  });
  return best;
}

/** Places every range in one chapter's units, in reading order, or returns null. */
function placeAll(ann, units) {
  const placed = [];
  let minUnit = 0;
  for (let i = 0; i < ann.ranges.length; i++) {
    const found = locate(ann.ranges[i], units.slice(minUnit), {
      prefix: ann.prefix, suffix: ann.suffix, first: i === 0, last: i === ann.ranges.length - 1,
    });
    if (!found) return null;
    placed.push(found.range);
    minUnit += found.ui + 1;
  }
  return placed;
}

const sameRanges = (a, b) => a.length === b.length
  && a.every((r, i) => r.blockId === b[i].blockId && r.start === b[i].start && r.end === b[i].end);

/**
 * Resolves annotations against the book's current Lens text.
 * @param {object[]} annotations  {id, smartChapterId, ranges, prefix, suffix, ...}
 * @param {(id: string) => object|null} getChapter  a smart chapter by id
 * @param {object[]} bookChapters  the book's smart chapters in reading order (for the wider search)
 * @returns {object[]}  each annotation with `status`, and `ranges`/`smartChapterId` where it now is;
 *   `changed` is true when a moved annotation should be written back
 */
function resolveAnnotations(annotations, getChapter, bookChapters) {
  const unitCache = new Map();
  const unitsFor = (id) => {
    if (!unitCache.has(id)) {
      const ch = getChapter(id);
      unitCache.set(id, ch ? unitsOf(chapterBlocks(ch)) : null);
    }
    return unitCache.get(id);
  };
  return annotations.map((ann) => {
    const ranges = Array.isArray(ann.ranges) ? ann.ranges : [];
    if (!ranges.length) return { ...ann, status: 'orphaned', changed: false };
    const own = unitsFor(ann.smartChapterId);
    if (own) {
      const byKey = new Map(own.map((u) => [u.key, u.text]));
      if (ranges.every((r) => byKey.has(r.blockId) && byKey.get(r.blockId).slice(r.start, r.end) === r.text)) {
        return { ...ann, status: 'anchored', changed: false };
      }
      const placed = placeAll({ ...ann, ranges }, own);
      if (placed) return { ...ann, ranges: placed, status: 'moved', changed: !sameRanges(placed, ranges) };
    }
    for (const ch of bookChapters || []) {
      if (!ch || ch.id === ann.smartChapterId) continue;
      const units = unitsFor(ch.id);
      const placed = units && placeAll({ ...ann, ranges }, units);
      if (placed) return { ...ann, smartChapterId: ch.id, ranges: placed, status: 'moved', changed: true };
    }
    return { ...ann, status: 'orphaned', changed: false };
  });
}

module.exports = {
  plainOf,
  unitsOf,
  chapterBlocks,
  paragraphSentences,
  resolveAnnotations,
  PREFIX_LEN,
};
