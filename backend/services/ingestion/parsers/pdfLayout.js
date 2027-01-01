'use strict';
/**
 * From the lines of a PDF's pages to the text a reader sees: columns in order, running heads and
 * page numbers taken out, paragraphs whole again across lines, columns and pages, headings, and
 * bulleted lists. Pure: no PDF library here (docs/PDF_IMPORT.md).
 *
 * Lines come from the sidecar (parse/pdf_text.py) or, without it, from pdfjs (pdfjsParser.js):
 *   { x0, x1, top, bottom, y, o: [x, y], spans: [[text, size, style], …] }
 * in points from the top left; `y` is the baseline and `o` its start in PDF user space.
 *
 * The rule: nothing leaves the text unsaid. Whatever is taken out is in `report`, and the
 * characters that went in are counted against those that came out (`report.missing`).
 */

const { partitionSpans, tableBlock } = require('./pdfTables');
const { findFigures } = require('./pdfFigures');
const { normalizeLegacyGlyphs, countUnreadable } = require('../legacyFontNormalizer');

const BOLD = 1;
const RAISED = 4;

const SUPERSCRIPT = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
const BULLET = /^[•●○◦▪■□▸►‣⁃∙]\s*/u;
/** "1.", "(a)", "[12]", "iv)": the start of an item, whose further lines are often indented. */
const ITEM = /^(?:\(?(?:\d{1,3}|[a-z]|[ivx]{1,5})[.)]|\[\d{1,3}\]|[–—-])\s+\S/i;
const CAPTION = /^(?:fig(?:ure|\.)?|table|chart|box|exhibit|plate)\s*[A-Z]?\d+/i;
const SENTENCE_END = /[.!?:;。！？]["'”’)\]»]*[⁰¹²³⁴-⁹,]*$/u;
const PAGE_NUMBER = /^[\s—–\-|·•[\]()]*(?:page\s+)?(?:\d{1,4}|[ivxlc]{1,8})(?:\s*(?:of|\/)\s*\d{1,4})?[\s—–\-|·•[\]()]*$/i;
const CHAPTER_LABEL = /^(?:(?:chapter|part|section|book|unit|module|volume|lesson|appendix)\b.{0,14}|[0-9]{1,3}|[ivxlc]{1,7}|[A-Z])[.:]?$/i;

const median = (values) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
};
const newId = () => `blk-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
const clean = (text) => text.replace(/\s+/g, ' ').trim();

// ── Lines ───────────────────────────────────────────────────────────

/** A pdfjs-like span, measured from the bottom of the page, as a line. */
function toLine({ text, fontSize = 10, x, y, width }, pageHeight) {
  const base = pageHeight - y;
  return {
    x0: x, x1: x + (width || 0.5 * fontSize * text.length), top: base - fontSize, bottom: base + 0.25 * fontSize, y: base, o: [x, y],
    spans: [[text, fontSize, 0]],
  };
}

/** One line as a piece of the page: its text, main size and whether it is bold throughout. */
function toPiece(line, page) {
  let text = '';
  const weight = new Map();
  let bold = 0;
  let total = 0;
  for (const [t, size, style] of line.spans) {
    // Note numbers and exponents keep their form, so "document.¹" is not "document.1".
    const shown = normalizeLegacyGlyphs(t);
    text += style & RAISED && /^[\s\d,–-]+$/.test(t) ? t.replace(/\d/g, (d) => SUPERSCRIPT[d]) : shown;
    const n = t.replace(/\s/g, '').length;
    weight.set(size, (weight.get(size) || 0) + n);
    total += n;
    if (style & BOLD) bold += n;
  }
  const size = [...weight].reduce((a, b) => (b[1] > a[1] ? b : a), [0, -1])[0];
  return {
    page, x0: line.x0, x1: line.x1, top: line.top, bottom: line.bottom, y: line.y, x: line.o[0], pdfY: line.o[1],
    size, bold: total > 0 && bold / total > 0.8, text: clean(text),
  };
}

/** The same words drawn twice in one place (a way to fake bold) are said once. */
function withoutDoubles(pieces) {
  const seen = new Map();
  return pieces.filter((p) => {
    const key = `${p.text}|${Math.round(p.size)}`;
    const at = seen.get(key) || [];
    if (at.some((q) => Math.abs(q.x0 - p.x0) < 1.5 && Math.abs(q.y - p.y) < 1.5)) return false;
    seen.set(key, [...at, p]);
    return true;
  });
}

/** Pieces on one baseline, left to right, top row first. */
function toRows(pieces) {
  const sorted = [...pieces].sort((a, b) => a.y - b.y || a.x0 - b.x0);
  const rows = [];
  for (const p of sorted) {
    const row = rows[rows.length - 1];
    if (row && p.y - row.y <= 0.35 * Math.max(row.size, p.size) && !p.block && !row.block) {
      row.pieces.push(p);
      if (p.size > row.size) row.y = p.y;
      row.size = Math.max(row.size, p.size);
    } else {
      rows.push({ y: p.y, size: p.size, pieces: [p], block: p.block });
    }
  }
  return rows.map(({ pieces: on, block }) => {
    on.sort((a, b) => a.x0 - b.x0);
    const chars = (p) => p.text.length;
    const main = on.reduce((a, b) => (chars(b) > chars(a) ? b : a));
    return {
      page: on[0].page, block, y: main.y, size: main.size, bold: on.every((p) => p.bold || BULLET.test(p.text)),
      x0: on[0].x0, x1: Math.max(...on.map((p) => p.x1)),
      top: Math.min(...on.map((p) => p.top)), bottom: Math.max(...on.map((p) => p.bottom)),
      text: clean(on.map((p, i) => (i > 0 && p.x0 - on[i - 1].x1 > 0.12 * p.size ? ' ' : '') + p.text).join('')),
    };
  });
}

// ── Running heads and page numbers ──────────────────────────────────

const NEAR_PAGES = 3;
const RUNNING_MIN = 3;

/**
 * Lines at the very top or bottom of a page that come back, in the same place, on pages close by.
 * Never by height alone: small print at the top of a page can be the book's own text.
 * @returns {Set<object>} the pieces to leave out
 */
function findRunning(pagePieces, body) {
  const out = new Set();
  for (const zone of ['top', 'bottom']) {
    const edges = pagePieces.map((pieces) => {
      const rows = toRows(pieces.filter((p) => !out.has(p)));
      return { rows: zone === 'top' ? rows : rows.reverse(), pieces };
    });
    for (let depth = 0; depth < 2; depth += 1) {
      const groups = new Map();
      edges.forEach(({ rows }, page) => {
        const row = rows[depth];
        // Large type is a title: chapter numbers come back in one place too.
        if (!row || row.block || row.size > 1.3 * body || (depth > 0 && !rows[depth - 1].running)) return;
        const words = PAGE_NUMBER.test(row.text) ? '#' : row.text.toLowerCase().replace(/\d+/g, '#');
        const key = `${words}|${Math.round(row.size)}`;
        groups.set(key, [...(groups.get(key) || []), { row, page }]);
      });
      const slots = [];
      for (const found of groups.values()) {
        const at = median(found.map((f) => f.row.y));
        const same = found.filter((f) => Math.abs(f.row.y - at) <= 6);
        if (same.length < RUNNING_MIN) continue;
        const near = same.filter((f, i) => [same[i - 1], same[i + 1]].some((g) => g && Math.abs(g.page - f.page) <= NEAR_PAGES));
        near.forEach((f) => { f.row.running = true; });
        if (near.length >= RUNNING_MIN) slots.push({ y: at, size: near[0].row.size, n: near.length });
      }
      // A head seen once or twice (a short chapter's title) in the place of the others, clear of the text.
      edges.forEach(({ rows }) => {
        const [row, next] = [rows[depth], rows[depth + 1]];
        if (!row || row.running || row.block || row.size > 1.3 * body || !next || (depth > 0 && !rows[depth - 1].running)) return;
        const isClear = Math.abs(next.y - row.y) > 1.6 * Math.max(row.size, next.size);
        if (isClear && row.text.length < 90 && slots.some((s) => s.n >= 8 && Math.abs(s.y - row.y) <= 1.5 && Math.abs(s.size - row.size) < 0.3)) row.running = true;
      });
      edges.forEach(({ rows, pieces }) => {
        const row = rows[depth];
        if (!row?.running) return;
        for (const p of pieces) if (p.y >= row.y - 0.4 * row.size && p.y <= row.y + 0.4 * row.size && p.x0 >= row.x0 - 1 && p.x1 <= row.x1 + 1) out.add(p);
      });
    }
  }
  return out;
}

// ── Columns ─────────────────────────────────────────────────────────

const MIN_COLUMN_ROWS = 6;

/** The gutter between two columns of text: where the fewest lines cross. Null for a single column. */
function findGutter(pieces) {
  const text = pieces.filter((p) => !p.block);
  if (text.length < 2 * MIN_COLUMN_ROWS) return null;
  const left = Math.min(...text.map((p) => p.x0));
  const right = Math.max(...text.map((p) => p.x1));
  const width = right - left;
  let best = null;
  for (let x = left + 0.2 * width; x <= right - 0.2 * width; x += 2) {
    const crossing = text.filter((p) => p.x0 < x - 1 && p.x1 > x + 1).length;
    if (!best || crossing < best.crossing) best = { crossing, from: x, to: x };
    else if (crossing === best.crossing && x - best.to <= 2.01) best.to = x;
  }
  const x = (best.from + best.to) / 2;
  const sides = [text.filter((p) => p.x1 <= x + 1), text.filter((p) => p.x0 >= x - 1)].map(toRows);
  if (sides.some((rows) => rows.length < MIN_COLUMN_ROWS)) return null;
  if (best.crossing > 0.35 * toRows(text).length) return null;
  // Text fills its column. A list of page numbers, or a table's figures, does not.
  if (median(sides[0].map((r) => r.x1 - left)) < 0.45 * (x - left)) return null;
  if (median(sides[1].map((r) => r.x1 - x)) < 0.45 * (right - x)) return null;
  const words = sides[1].map((r) => r.text).join('');
  if ((words.match(/\d/g) || []).length > 0.4 * words.length) return null;
  return x;
}

/** The page as runs of rows in reading order. What spans the columns comes between what is above and below it. */
function toFlows(pieces) {
  if (pieces.length === 0) return [];
  const gutter = findGutter(pieces);
  if (gutter === null) return [toRows(pieces)];
  const crosses = (p) => p.x0 < gutter - 1 && p.x1 > gutter + 1;
  const wide = pieces.filter(crosses);
  const isWide = (p) => crosses(p) || wide.some((w) => !w.block && Math.abs(w.y - p.y) <= 0.35 * p.size);
  const flows = [];
  let band = [];
  let across = [];
  const endBand = () => {
    flows.push(...toFlows(band.filter((p) => p.x1 <= gutter + 1)), ...toFlows(band.filter((p) => p.x0 >= gutter - 1)));
    band = [];
  };
  const endAcross = () => {
    if (across.length) flows.push(toRows(across));
    across = [];
  };
  for (const p of [...pieces].sort((a, b) => a.y - b.y || a.x0 - b.x0)) {
    if (isWide(p)) {
      if (band.length) endBand();
      across.push(p);
    } else {
      endAcross();
      band.push(p);
    }
  }
  endAcross();
  endBand();
  return flows.filter((f) => f.length);
}

// ── Large first letters ─────────────────────────────────────────────

/** Puts the large letter that opens a chapter back on its word, and the lines beside it on the margin. */
function joinDropCaps(pieces, body, words) {
  for (const cap of pieces.filter((p) => p.size >= 1.8 * body && /^["“'‘]?\p{Lu}$/u.test(p.text))) {
    const beside = pieces.filter((p) => p !== cap && p.size < 1.5 * body && p.x0 > cap.x0 && p.x0 < cap.x1 + 1.5 * body
      && p.y > cap.y - 0.7 * cap.size && p.y <= cap.y + 0.4 * body).sort((a, b) => a.y - b.y);
    if (beside.length < 2) continue;
    const first = beside[0];
    const next = (first.text.match(/^[\p{L}’']+/u) || [''])[0];
    // "A" and "I" are words too: "A nation", but "America".
    const isWord = /[AI]$/.test(cap.text) && !words.has((cap.text.slice(-1) + next).toLowerCase()) && words.has(next.toLowerCase());
    first.text = `${cap.text}${isWord ? ' ' : ''}${first.text}`;
    for (const p of beside) p.x0 = cap.x0;
    cap.joined = true;
  }
  return pieces.filter((p) => !p.joined);
}

// ── Joining lines ───────────────────────────────────────────────────

/** Adds a line to a text. A hyphen at the end goes when the book writes the word without one. */
function joinLines(text, next, words) {
  if (!text) return next;
  if (/\u00AD$/.test(text)) return text.slice(0, -1) + next;
  const cut = text.match(/([\p{L}]+)[-‐]$/u);
  const rest = next.match(/^[\p{L}]+/u);
  if (cut && rest) {
    const [a, b] = [cut[1].toLowerCase(), rest[0].toLowerCase()];
    const whole = words.get(a + b) || 0;
    const hyphened = words.get(`${a}-${b}`) || 0;
    const isTwoWords = whole === 0 && (words.get(a) || 0) > 0 && (words.get(b) || 0) > 0 && a.length > 3 && b.length > 3;
    if (/^\p{Lu}/u.test(rest[0]) || hyphened > whole || (hyphened === whole && isTwoWords)) return text + next;
    return text.slice(0, -1) + next;
  }
  if (/[-‐/—–]$/.test(text) && !/\s[-–—]$/.test(text)) return text + next;
  // Chinese and Japanese have no spaces to put back.
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}。、，」』）]$/u.test(text) && /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}「『（]/u.test(next)) return text + next;
  return `${text} ${next}`;
}

/** How often each word, and each hyphened pair, stands whole inside a line. */
function countWords(pages) {
  const words = new Map();
  for (const p of pages.flat()) {
    for (const w of p.text.toLowerCase().match(/[\p{L}’']+(?:[-‐][\p{L}’']+)*(?![\u00AD\p{L}-])/gu) || []) {
      const key = w.replace(/‐/g, '-');
      words.set(key, (words.get(key) || 0) + 1);
    }
  }
  return words;
}

// ── Paragraphs and headings ─────────────────────────────────────────

const isLetters = (text) => /\p{L}/u.test(text);
const looksLikeMath = (text) => /[∑∫∏√=≤≥≠≈⊕⊗]/.test(text) || (text.match(/[\p{L}]/gu) || []).length < 0.4 * text.replace(/\s/g, '').length;

/** The usual distance between lines of each size. */
function leadings(flows) {
  const gaps = new Map();
  for (const rows of flows) {
    for (let i = 1; i < rows.length; i += 1) {
      const [a, b] = [rows[i - 1], rows[i]];
      const gap = b.y - a.y;
      if (a.block || b.block || Math.abs(a.size - b.size) > 0.6 || gap <= 0 || gap > 3 * b.size) continue;
      const key = Math.round(b.size);
      gaps.set(key, [...(gaps.get(key) || []), Math.round(gap * 2) / 2]);
    }
  }
  const usual = new Map();
  for (const [size, all] of gaps) {
    const counts = new Map();
    for (const g of all) counts.set(g, (counts.get(g) || 0) + 1);
    usual.set(size, [...counts].reduce((a, b) => (b[1] > a[1] ? b : a))[0]);
  }
  return (size) => usual.get(Math.round(size)) || 1.25 * size;
}

/** Marks each run of heading rows with the number of its last row. */
function markHeadings(rows, body, leading) {
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row.block) continue;
    const isLarge = row.size >= 1.12 * body && row.size > body + 0.9;
    if (!isLarge && !row.bold) continue;
    let end = i;
    while (end + 1 < rows.length) {
      const next = rows[end + 1];
      if (next.block || Math.abs(next.size - row.size) > 0.6 || next.bold !== row.bold || next.y - rows[end].y > 1.7 * Math.max(row.size, leading(row.size))) break;
      end += 1;
    }
    const text = rows.slice(i, end + 1).map((r) => r.text).join(' ');
    const after = rows[end + 1];
    // Bold words that a sentence opens with are not a heading.
    const goesOnPlain = !isLarge && after && !after.block && /^\p{Ll}/u.test(after.text) && !SENTENCE_END.test(text)
      && after.y - rows[end].y <= 1.3 * leading(row.size) + 0.5;
    const isShort = !goesOnPlain && text.length <= (isLarge ? 260 : 160) && end - i < (isLarge ? 6 : 3);
    const isApart = isLarge || (!/[.,;]$/.test(text.replace(/^\S{1,6}\.\s/, '')) && !BULLET.test(text));
    if (isShort && isApart && !(looksLikeMath(text) && !/^[\dIVXLC]{1,5}$/.test(text)) && (isLetters(text) || /^\d{1,3}$/.test(text))) row.heading = end;
    // The rest of a run is dealt with: a long bold passage has no headings inside it.
    if (row.heading === undefined && !isLarge) for (let k = i; k <= end; k += 1) rows[k].plain = true;
    i = end;
  }
}

/** Where lines of this paragraph's width end: the longest of the lines around with the same left edge. */
function rightEdge(rows, i, leading) {
  const at = rows[i];
  const near = [];
  for (const step of [-1, 1]) {
    for (let k = i; rows[k] && !rows[k].block && Math.abs(k - i) <= 8; k += step) {
      const from = rows[k - step];
      if (k !== i && (Math.abs(rows[k].size - at.size) > 0.8 || Math.abs(rows[k].y - from.y) > 1.35 * leading(at.size))) break;
      if (k !== i || step === 1) near.push(rows[k]);
    }
  }
  const same = near.filter((r) => Math.abs(r.x0 - at.x0) <= 1.5);
  return Math.max(...(same.length >= 3 ? same : near).map((r) => r.x1));
}

/** Whether the first word of `next` would have fitted at the end of `row`: then the line was ended on purpose. */
function endsEarly(row, next, right) {
  const word = next.text.split(' ')[0].length;
  const wide = ((next.x1 - next.x0) * word) / Math.max(1, next.text.length);
  return right - row.x1 > wide + 1.2 * row.size;
}

/** The number an item starts with ("12. …"), or null. */
const itemNumber = (text) => Number((text.match(/^\(?(\d{1,3})[.)]\s*\S/) || [])[1]) || null;
/** A line of a contents list: dots, then a page number. */
const LEADER = /(?:\.\s?){4,}\s*(?:\d{1,4}|[ivxlc]+)$/i;

const isItem = (text) => BULLET.test(text) || ITEM.test(text);

function startsParagraph(rows, i, para, leading) {
  const [prev, row] = [rows[i - 1], rows[i]];
  const gap = row.y - prev.y;
  if (gap > 2 * leading(row.size)) return true;
  if (Math.abs(row.size - prev.size) > 1) return true;
  if (BULLET.test(row.text) || LEADER.test(prev.text)) return true;
  // The middle of a sentence, after a line that is not a short one: whatever the margins say.
  const right = rightEdge(rows, i - 1, leading);
  if (/^\p{Ll}/u.test(row.text) && !SENTENCE_END.test(prev.text) && right - prev.x1 < 0.25 * (right - prev.x0)) return false;
  if (gap > 1.3 * leading(row.size) + 0.5) return true;
  const number = itemNumber(row.text);
  if (number && number === itemNumber(para.block.text) + 1) return true;
  const next = rows[i + 1];
  const step = 0.7 * row.size;
  // Indented like the line above, with the next line back at the margin: another first line.
  if (next && !next.block && next.heading === undefined && Math.abs(row.x0 - prev.x0) <= step && row.x0 > next.x0 + step
    && next.y - row.y <= 1.3 * leading(row.size) + 0.5 && SENTENCE_END.test(prev.text)) return true;
  if (para.rows.length === 1) {
    // The second line: either the first was indented, or this one hangs under an item's words.
    if (row.x0 > prev.x0 + step) {
      if (endsEarly(prev, row, right)) return true;
      para.hangs = row.x0;
      return false;
    }
  } else {
    if (para.hangs !== undefined ? row.x0 < para.hangs - step : Math.abs(row.x0 - prev.x0) > step) return true;
  }
  return endsEarly(prev, row, right);
}

/** A figure as one piece of the page. Its picture is drawn once the layout is done (`box`). */
function figurePiece({ box: [x0, top, x1, bottom], pieces }, page) {
  const sourceText = toRows(pieces).map((r) => r.text).join('\n');
  return { page, block: { id: newId(), type: 'figure', sourceText, sourcePage: page, box: [x0, top, x1, bottom] }, text: '', size: 0, x0, x1, top, bottom, y: top };
}

// ── The document ────────────────────────────────────────────────────

const squeezed = (text) => text.normalize('NFKC').replace(/[\s\u00AD‐-]/g, '');

/** Characters of `before` that are not in `after`, by count. */
function missingChars(before, after) {
  const counts = new Map();
  for (const ch of squeezed(before)) counts.set(ch, (counts.get(ch) || 0) + 1);
  for (const ch of squeezed(after)) counts.set(ch, (counts.get(ch) || 0) - 1);
  let missing = 0;
  for (const n of counts.values()) if (n > 0) missing += n;
  return missing;
}

/** The text of blocks, as it is counted: a detected table by the page's own lines. */
const textOf = (b) => b.sourceText ?? (b.type === 'list' ? b.items.map((t) => `• ${t}`).join(' ') : b.text);

/** Sizes of heading, largest first, to levels. Level 1, the chapters, is the largest that comes back. */
function setLevels(blocks) {
  const heads = blocks.filter((b) => b.type === 'heading');
  const isLike = (a, b) => Math.abs(a.size - b.size) <= 0.6 && a.bold === b.bold;
  const styles = [];
  for (const b of [...heads].sort((a, c) => c.style.size - a.style.size || Number(c.style.bold) - Number(a.style.bold))) {
    if (!b.style.large) continue;
    const known = styles.find((s) => isLike(s, b.style));
    if (known) known.pages.add(b.sourcePage);
    else styles.push({ ...b.style, pages: new Set([b.sourcePage]) });
  }
  const chapters = Math.max(0, styles.findIndex((s) => s.pages.size >= 3));
  for (const b of heads) {
    const at = b.style.large ? styles.findIndex((s) => isLike(s, b.style)) : styles.length;
    b.level = Math.min(4, Math.max(b.style.large ? 1 : 2, at - chapters + 1));
  }
  // "1", then "White House Office" below it: one chapter, called by both.
  blocks.forEach((b, i) => {
    if (b.type !== 'heading' || b.level !== 1) return;
    const next = blocks[i + 1];
    if (next?.type === 'heading' && next.style.large && next.sourcePage === b.sourcePage && next.level > 1 && b.text.length <= 40) {
      const isLabel = CHAPTER_LABEL.test(b.text);
      const label = /^\d{1,3}$/.test(b.text) ? `Chapter ${b.text}` : b.text;
      if (isLabel || b.text.split(' ').length <= 4) b.chapterTitle = `${label}: ${next.text}`;
    }
  });
  for (const b of heads) delete b.style;
}

/**
 * @param {Array<{num:number, width:number, height:number, lines:object[], sideways?:object[], scan?:boolean, failed?:boolean}>} pages
 * @param {Map<number, object[]>} [tables] ruled tables by page number (pdfTables.js)
 * @returns {{blocks: object[], report: object, pageTexts: string[]}} pageTexts: line by line, without running heads
 */
function layoutPages(pages, tables = new Map()) {
  const unreadable = pages
    .map((page) => ({ page: page.num, count: page.lines.reduce((n, l) => n + l.spans.reduce((m, [t]) => m + countUnreadable(t), 0), 0) }))
    .filter((p) => p.count > 0);
  const given = pages.map((page) => withoutDoubles(page.lines.map((l) => toPiece(l, page.num)).filter((p) => p.text)));
  const words = countWords(given);

  // Tables leave the text first; each keeps its place on the page as one piece.
  let laid = given.map((pieces, i) => {
    const byPiece = new Map(pieces.map((p) => [p, { text: p.text, x: p.x, y: p.pdfY, piece: p }]));
    const { flowSpans, groups } = partitionSpans([...byPiece.values()], tables.get(pages[i].num) || []);
    return [
      ...flowSpans.map((s) => s.piece),
      ...groups.map((g) => {
        const inside = g.spans.map((s) => s.piece);
        const rows = [];
        for (const p of [...inside].sort((a, b) => a.y - b.y || a.x0 - b.x0)) {
          const row = rows[rows.length - 1];
          if (row && p.y - row[0].y <= 0.35 * p.size) row.push(p);
          else rows.push([p]);
        }
        rows.forEach((r) => r.sort((a, b) => a.x0 - b.x0));
        return {
          page: pages[i].num, block: tableBlock(g, rows, pages[i].num), text: '', size: 0,
          x0: Math.min(...inside.map((p) => p.x0)), x1: Math.max(...inside.map((p) => p.x1)),
          top: Math.min(...inside.map((p) => p.top)), bottom: Math.max(...inside.map((p) => p.bottom)), y: Math.min(...inside.map((p) => p.y)),
        };
      }),
    ];
  });

  const bySize = new Map();
  for (const p of laid.flat()) bySize.set(p.size, (bySize.get(p.size) || 0) + p.text.length);
  // Sizes a tenth apart are one size: some PDFs scale each line a little to fit.
  const near = (size) => [...bySize].reduce((n, [s, c]) => n + (Math.abs(s - size) <= 0.3 ? c : 0), 0);
  const body = [...bySize.keys()].reduce((a, b) => (near(b) > near(a) ? b : a), 0);

  const running = findRunning(laid, body);
  laid = laid.map((pieces) => pieces.filter((p) => !running.has(p)));

  const pageTexts = laid.map((pieces) => toRows(pieces).map((r) => (r.block ? r.block.sourceText : r.text)).join('\n'));

  // Figures take the place of the words inside them, which they keep.
  laid = laid.map((pieces, i) => {
    const figures = findFigures(pages[i], pieces, body);
    const taken = new Set(figures.flatMap((f) => f.pieces));
    return [...pieces.filter((p) => !taken.has(p)), ...figures.map((f) => figurePiece(f, pages[i].num))];
  });

  // Counted now: joining changes the pieces.
  const kept = laid.flat().map((p) => (p.block ? textOf(p.block) : p.text)).join(' ');
  const flows = laid.flatMap((pieces) => toFlows(joinDropCaps(pieces, body, words)));
  const leading = leadings(flows);

  const blocks = [];
  let indented = 0;
  let paragraphs = 0;
  /** The last paragraph of the running text, which may go on past a page's end, a note or a figure. */
  let open = null;
  /** A heading since `open`: 'heading' right after it, 'below' once a chart's words or picture followed. */
  let titled = null;

  const addRow = (para, row) => {
    para.block.text = joinLines(para.block.text, row.text, words);
    para.rows.push(row);
    if (row.page !== para.block.sourcePage) para.block.sourcePageEnd = row.page;
    para.right = Math.max(para.right || 0, row.x1);
  };

  for (const rows of flows) {
    markHeadings(rows, body, leading);
    const text = rows.filter((r) => !r.block && r.heading === undefined);
    const left = text.length ? median(text.map((r) => r.x0).sort((a, b) => a - b).slice(0, Math.ceil(text.length / 2))) : 0;
    const hasBody = text.some((r) => Math.abs(r.size - body) <= 0.6);
    let para = null;
    let isNotes = false;
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row.block) {
        blocks.push(row.block);
        para = null;
        if (titled) titled = 'below';
        continue;
      }
      if (row.heading !== undefined) {
        const lines = rows.slice(i, row.heading + 1);
        const heading = lines.reduce((t, r) => joinLines(t, r.text, words), '');
        blocks.push({ id: newId(), type: 'heading', level: 2, text: heading, sourcePage: row.page, style: { size: row.size, bold: row.bold, large: row.size >= 1.12 * body && row.size > body + 0.9 } });
        i = row.heading;
        para = null;
        titled = 'heading';
        continue;
      }
      if (para && !startsParagraph(rows, i, para, leading)) {
        addRow(para, row);
        continue;
      }
      // Notes below the text of a page, and captions, do not end the paragraph they stand in.
      isNotes = isNotes || (hasBody && row.size < body - 0.8 && blocks.length > 0 && !text.some((r) => r.y > row.y && r.size > body - 0.6));
      const isAside = isNotes || (hasBody && row.size < body - 0.8) || (CAPTION.test(row.text) && row.size <= body);
      const isFirst = (para === null || para.isAside) && !isAside;
      // A heading ends the paragraph before it, unless it was the title of a chart that stands in
      // the middle of a sentence: the chart's own words follow it, then the sentence goes on.
      const isCut = titled && !(titled === 'below' && !SENTENCE_END.test(open?.block.text || '') && /^\p{Ll}/u.test(row.text));
      if (isFirst && open && !isCut && !isItem(row.text) && Math.abs(open.size - row.size) <= 0.8 && goesOn(open, row, left, paragraphs > 0 && indented / paragraphs > 0.4)) {
        para = open;
        titled = null;
        // Its lines now follow this column's edges.
        para.rows = [];
        para.hangs = para.hangs === undefined ? undefined : row.x0;
        addRow(para, row);
        if (para.hangs === undefined) para.rows.push(row);
        continue;
      }
      para = { block: { id: newId(), type: 'paragraph', text: '', sourcePage: row.page }, rows: [], size: row.size, isAside };
      addRow(para, row);
      blocks.push(para.block);
      if (!isAside) {
        open = para;
        titled = null;
        paragraphs += 1;
        if (row.x0 > left + 0.7 * row.size) indented += 1;
      } else if (titled) {
        titled = 'below';
      }
    }
    if (open) open.edge = rightOf(rows, open);
  }

  const out = joinBullets(blocks);
  setLevels(out);

  const report = {
    pages: pages.length,
    words: (kept.match(/\S+/g) || []).length,
    running: summary([...running].map((p) => p.text)),
    sideways: summary(pages.flatMap((p) => (p.sideways || []).map((l) => toPiece(l, p.num).text)).filter(Boolean)),
    missing: missingChars(kept, out.map(textOf).join(' ')),
    unreadable: { count: unreadable.reduce((n, p) => n + p.count, 0), pages: unreadable.map((p) => p.page) },
    picturePages: pages.filter((p) => p.scan).map((p) => p.num),
    failedPages: pages.filter((p) => p.failed).map((p) => p.num),
  };
  return { blocks: out, report, pageTexts };
}

/** How far the last lines of an open paragraph's column reach. */
function rightOf(rows, para) {
  const last = para.rows[para.rows.length - 1];
  const all = rows.filter((r) => !r.block && r.heading === undefined && Math.abs(r.size - para.size) <= 0.8 && r.page === last.page);
  return all.length ? Math.max(...all.map((r) => r.x1)) : last.x1;
}

/** Whether a paragraph goes on at the top of the next column or page. */
function goesOn(open, row, left, usesIndents) {
  const last = open.rows[open.rows.length - 1];
  if (/[\u00AD]$|\p{L}[-‐]$/u.test(open.block.text)) return true;
  const isMiddle = !SENTENCE_END.test(open.block.text);
  if (isMiddle && /^\p{Ll}/u.test(row.text)) return true;
  const hangs = open.hangs !== undefined;
  if (!hangs && row.x0 > left + 0.7 * row.size) return false;
  if (isMiddle) return /^[\p{Ll}\d("“'‘(]/u.test(row.text) || last.x1 > (open.edge || 0) - 3 * last.size;
  if (hangs) return row.x0 > left + 0.7 * row.size && last.x1 > (open.edge || 0) - 3 * last.size;
  // Ended with a full stop at the end of a full line: only books that indent say what comes next.
  return usesIndents && last.x1 > (open.edge || 0) - 1.5 * last.size;
}

/** Bulleted paragraphs in a row become one list. */
function joinBullets(blocks) {
  const out = [];
  for (const b of blocks) {
    if (b.type !== 'paragraph' || !BULLET.test(b.text) || !b.text.replace(BULLET, '')) {
      out.push(b);
      continue;
    }
    const item = b.text.replace(BULLET, '');
    const last = out[out.length - 1];
    if (last?.type === 'list') {
      last.items.push(item);
      if ((b.sourcePageEnd || b.sourcePage) !== last.sourcePage) last.sourcePageEnd = b.sourcePageEnd || b.sourcePage;
    } else {
      const { text, ...rest } = b;
      out.push({ ...rest, type: 'list', ordered: false, items: [item] });
    }
  }
  return out;
}

/** Lines left out, each said once with how often. */
function summary(lines) {
  const counts = new Map();
  for (const t of lines) {
    const key = PAGE_NUMBER.test(t) ? 'page numbers' : t;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts].map(([text, count]) => ({ text, count })).sort((a, b) => b.count - a.count);
}

module.exports = { layoutPages, toLine, joinLines, toRows, toPiece, textOf };
