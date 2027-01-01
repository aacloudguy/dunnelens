'use strict';
/**
 * PDF maths as a layer (roadmap 5c, docs/MATHS_AND_TABLES.md).
 *
 * The sidecar's pdfmath (/v1/math/extract) reads formulas from the PDF's glyphs and gives, for
 * each, its page, the glyph text it read (no spaces) and the LaTeX. Here each formula is found
 * in the text of a block on the same page, ignoring white space, and recorded as
 * `block.mathOverlay = [{start, end, latex, display}]` (utils/mathOverlay.js). `block.text` is
 * never changed: Research shows the page's words, and typesets the layer only when the reader
 * asks ("Show typeset formulas"); synthesis input applies it (semantic/preprocessor.js).
 *
 * pdfmath also finds much that is not a formula worth typesetting: lone symbols, fragments cut
 * mid-expression, table cells, prose. A formula is used only when it is
 *   - at least 3 non-space characters long, or display maths;
 *   - balanced in its brackets, and does not start or end on an operator (a fragment);
 *   - not prose (no run of 4 or more letters that is not a function name);
 *   - more than plain digits and letters (an operator, a sub- or superscript, a symbol), and
 *     not a piece of a matrix (an empty row);
 *   - found whole in one block's text, with no letter or digit just outside it, and not over
 *     another formula or over maths already in the text.
 */

const { findMathSpans } = require('../../../utils/mathSpans');

const MIN_CHARS = 3;
const FUNCTION_NAMES = new Set(['sinh', 'cosh', 'tanh', 'coth', 'sech', 'csch', 'arcsin', 'arccos', 'arctan', 'Pr']);
const OPERATOR_CHARS = /[=+\-−<>≤≥≠≈≡⊕⊗∙·×÷∑∏∫√∞∈∉⊂⊆∪∩∧∨¬→←↔⇒⇔∀∃∂∇±∓'′|^]/;
const EDGE_OPERATOR_START = /^[=+−×÷⊕⊗∙·,;:<>≤≥≠≈≡→⇒]/;
const EDGE_OPERATOR_END = /[=+\-−×÷⊕⊗∙·,;:<>≤≥≠≈≡→⇒]$/;
// LaTeX commands that only style text or space it; any other command is maths.
const PLAIN_COMMANDS = new Set([
  'mathrm', 'mathtt', 'mathit', 'mathbf', 'mathsf', 'text', 'textrm', 'mskip', 'left', 'right',
  'lbrace', 'rbrace', 'ldots', 'cdots', 'quad', 'qquad',
  // A table's ruling lines read as bars over and under its numbers (FIPS 197 appendix).
  'overline', 'underline',
]);
// A matrix with an empty row: a piece of a larger matrix whose other cells were lost.
const BROKEN_MATRIX = /\\begin\{matrix\}\s*\\\\|\\\\\s*\\end\{matrix\}/;
const PAIRS = { '(': ')', '[': ']', '{': '}' };
const WORD_CHAR = /[\p{L}\p{N}]/u;

/** pdfmath's spacing noise out: empty \mathrm{ } and \mskip <n>mu (the PDF's own spacing). */
function cleanLatex(latex) {
  return String(latex || '')
    .replace(/\\mathrm\{\s*\}/g, '')
    .replace(/\\mskip\s*-?[\d.]+mu/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** `{display, body}` from pdfmath's \( … \) or \[ … \], or null. */
function unwrap(latex) {
  const s = String(latex || '').trim();
  const m = /^\\([([])([\s\S]*)\\([)\]])$/.exec(s);
  if (!m || (m[1] === '(') !== (m[3] === ')')) return null;
  return { display: m[1] === '[', body: m[2] };
}

function balanced(text) {
  const stack = [];
  for (const ch of text) {
    if (PAIRS[ch]) stack.push(PAIRS[ch]);
    else if (ch === ')' || ch === ']' || ch === '}') {
      if (stack.pop() !== ch) return false;
    }
  }
  return stack.length === 0;
}

/** Characters for matching: NFKC (ligatures, compatibility forms), no white space. */
function squeeze(text) {
  return String(text).normalize('NFKC').replace(/\s+/g, '');
}

/**
 * Why a pdfmath block is not used, or null when it is.
 * @param {{textOriginal:string, latex:string}} m
 */
function rejectReason(m) {
  const w = unwrap(m.latex);
  if (!w) return 'no_latex';
  const body = cleanLatex(w.body);
  if (!body) return 'no_latex';
  if (BROKEN_MATRIX.test(body)) return 'fragment';
  const orig = squeeze(m.textOriginal || '');
  if (!orig) return 'no_text';
  if (orig.length < MIN_CHARS && !w.display) return 'short';
  if (!balanced(orig)) return 'fragment';
  if (EDGE_OPERATOR_START.test(orig) || EDGE_OPERATOR_END.test(orig)) return 'fragment';
  for (const run of orig.match(/\p{L}{4,}/gu) || []) {
    if (!FUNCTION_NAMES.has(run)) return 'prose';
  }
  const commands = (body.match(/\\([a-zA-Z]+)/g) || []).map((c) => c.slice(1));
  const hasMath =
    /[_^]/.test(body) ||
    OPERATOR_CHARS.test(orig) ||
    commands.some((c) => !PLAIN_COMMANDS.has(c));
  if (!hasMath) return 'plain';
  return null;
}

/**
 * The squeezed text of `text` and, for each of its characters, the index in `text` it came
 * from (NFKC can turn one character into several).
 */
function squeezeWithMap(text) {
  let out = '';
  const map = [];
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const width = ch.length;
    if (!/\s/.test(ch)) {
      const norm = ch.normalize('NFKC').replace(/\s+/g, '');
      for (let k = 0; k < norm.length; k++) map.push(i);
      out += norm;
    }
    i += width;
  }
  return { squeezed: out, map };
}

function overlaps(a, b) {
  return a.start < b.end && b.start < a.end;
}

/**
 * Where in `block.text` the squeezed formula `orig` sits, clear of `taken` ranges, or null.
 * @param {{text:string, squeeze:{squeezed:string,map:number[]}}} entry
 */
function locate(entry, orig, taken) {
  const { text } = entry;
  const { squeezed, map } = entry.squeeze;
  for (let from = 0; ; ) {
    const i = squeezed.indexOf(orig, from);
    if (i === -1) return null;
    from = i + 1;
    const start = map[i];
    const lastIdx = map[i + orig.length - 1];
    const lastCp = text.codePointAt(lastIdx);
    const end = lastIdx + (lastCp > 0xffff ? 2 : 1);
    if (start > 0 && WORD_CHAR.test(text[start - 1])) continue;
    if (end < text.length && WORD_CHAR.test(text[end])) continue;
    // Not inside one character that NFKC made several of (a ligature).
    if (i > 0 && map[i - 1] === start) continue;
    if (i + orig.length < map.length && map[i + orig.length] === lastIdx) continue;
    const range = { start, end };
    if (taken.some((t) => overlaps(t, range))) continue;
    return range;
  }
}

/**
 * Records each usable pdfmath formula on the block, on its page, whose text holds it.
 * Mutates the blocks (adds `mathOverlay`), never their `text`.
 *
 * @param {Array<{canonicalBlocks?: object[]}>} chapters
 * @param {Array<{page:number, textOriginal:string, latex:string}>} latexBlocks
 * @returns {{attached:number, skipped:Record<string, number>}}
 */
function attachMathOverlays(chapters, latexBlocks) {
  const byPage = new Map();
  for (const ch of chapters || []) {
    for (const block of ch?.canonicalBlocks || []) {
      if (!block || (block.type !== 'paragraph' && block.type !== 'quote')) continue;
      if (typeof block.text !== 'string' || !block.text.trim() || !Number.isInteger(block.sourcePage)) continue;
      const taken = findMathSpans(block.text).map((s) => ({ start: s.start, end: s.end }));
      const entry = { block, text: block.text, squeeze: squeezeWithMap(block.text), taken, found: [] };
      // A paragraph can go on over several pages.
      for (let page = block.sourcePage; page <= (block.sourcePageEnd || block.sourcePage); page += 1) {
        if (!byPage.has(page)) byPage.set(page, []);
        byPage.get(page).push(entry);
      }
    }
  }

  const skipped = {};
  const skip = (why) => { skipped[why] = (skipped[why] || 0) + 1; };
  let attached = 0;
  for (const m of latexBlocks || []) {
    const why = rejectReason(m);
    if (why) { skip(why); continue; }
    const entries = byPage.get(m.page) || [];
    const orig = squeeze(m.textOriginal);
    let placed = false;
    for (const entry of entries) {
      const range = locate(entry, orig, entry.taken);
      if (!range) continue;
      const w = unwrap(m.latex);
      const item = { start: range.start, end: range.end, latex: cleanLatex(w.body), display: w.display };
      entry.taken.push(range);
      entry.found.push(item);
      placed = true;
      attached++;
      break;
    }
    if (!placed) skip('not_found');
  }

  for (const entries of byPage.values()) {
    for (const entry of entries) {
      if (entry.found.length) entry.block.mathOverlay = entry.found.sort((a, b) => a.start - b.start);
    }
  }
  return { attached, skipped };
}

module.exports = { attachMathOverlays, rejectReason, cleanLatex };
