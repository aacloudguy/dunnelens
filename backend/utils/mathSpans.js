'use strict';
/**
 * Where mathematics starts and ends in a run of text: \( … \), \[ … \], $$ … $$ and $ … $.
 * CommonJS copy of frontend/src/lib/mathSpans.ts (see that file for the rule): a single $
 * follows pandoc's tex_math_dollars rule, so "$5 and $10" stays text and "$x^2$" is math;
 * \$ is a literal dollar sign. backend/tests/math_spans_test.js runs both copies on the same
 * cases. Keep them in step.
 */

const SPACE = /\s/;
const DIGIT = /[0-9]/;

/** @returns {{start:number,end:number,display:boolean,body:string}[]} */
function findMathSpans(text) {
  const spans = [];
  if (!text || (!text.includes('$') && !text.includes('\\'))) return spans;
  const n = text.length;
  let i = 0;
  while (i < n) {
    const ch = text[i];
    if (ch === '\\') {
      const next = text[i + 1];
      if (next === '(' || next === '[') {
        const close = next === '(' ? '\\)' : '\\]';
        const j = text.indexOf(close, i + 2);
        if (j !== -1) {
          spans.push({ start: i, end: j + 2, display: next === '[', body: text.slice(i + 2, j) });
          i = j + 2;
          continue;
        }
      }
      i += 2;
      continue;
    }
    if (ch !== '$') {
      i++;
      continue;
    }
    if (text[i + 1] === '$') {
      const j = text.indexOf('$$', i + 2);
      if (j > i + 2) {
        spans.push({ start: i, end: j + 2, display: true, body: text.slice(i + 2, j) });
        i = j + 2;
      } else {
        i += 2;
      }
      continue;
    }
    const close = closingDollar(text, i);
    if (close === -1) {
      i++;
      continue;
    }
    spans.push({ start: i, end: close + 1, display: false, body: text.slice(i + 1, close) });
    i = close + 1;
  }
  return spans;
}

function closingDollar(text, open) {
  const first = text[open + 1];
  if (first === undefined || SPACE.test(first)) return -1;
  for (let j = open + 1; j < text.length; j++) {
    const c = text[j];
    if (c === '\n') return -1;
    if (c === '\\') {
      j++;
      continue;
    }
    if (c === '$') {
      const before = text[j - 1];
      const after = text[j + 1] ?? '';
      return !SPACE.test(before) && !DIGIT.test(after) && text[j + 1] !== '$' ? j : -1;
    }
  }
  return -1;
}

/**
 * Split a Markdown table row (outer pipes already removed) into cells, on | that is not
 * escaped (\|) and not inside `code` or mathematics. Cells are returned untrimmed.
 */
function splitTableCells(raw) {
  const spans = findMathSpans(raw);
  let s = 0;
  const cells = [];
  let cur = '';
  let inCode = false;
  for (let k = 0; k < raw.length; k++) {
    while (s < spans.length && spans[s].end <= k) s++;
    const inMath = s < spans.length && spans[s].start <= k && k < spans[s].end;
    const ch = raw[k];
    if (!inMath && !inCode && ch === '\\' && raw[k + 1] === '|') { cur += '|'; k++; continue; }
    if (!inMath && ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode && !inMath) { cells.push(cur); cur = ''; continue; }
    cur += ch;
  }
  cells.push(cur);
  return cells;
}

/**
 * Mathematics hidden, same length, so an offset found in the masked text slices the original
 * (sentence splitters, chunk boundaries, the structure check). `fill` must not be whitespace or
 * sentence punctuation. Same idea as frontend/src/lib/inlineLeaves.ts maskMath.
 */
function maskMath(text, fill = 'x') {
  if (!text) return text;
  const spans = findMathSpans(text);
  if (spans.length === 0) return text;
  let out = '';
  let last = 0;
  for (const sp of spans) {
    out += text.slice(last, sp.start) + fill.repeat(sp.end - sp.start);
    last = sp.end;
  }
  return out + text.slice(last);
}

const TOKEN_OPEN = '\uE000';
const TOKEN_CLOSE = '\uE001';
const TOKEN_RE = /\uE000(\d+)\uE001/g;

/**
 * Mathematics swapped for private-use tokens before a cleaner that changes length (strips tags,
 * emphasis, links), and put back afterwards: `const p = protectMath(t); p.restore(clean(p.text))`.
 * A token the cleaner removed is simply gone; text that never held a token is returned as is.
 */
function protectMath(text) {
  const spans = text ? findMathSpans(text) : [];
  if (spans.length === 0) return { text, restore: (t) => t, count: 0 };
  const bodies = [];
  let out = '';
  let last = 0;
  for (const sp of spans) {
    out += text.slice(last, sp.start) + TOKEN_OPEN + bodies.length + TOKEN_CLOSE;
    bodies.push(text.slice(sp.start, sp.end));
    last = sp.end;
  }
  out += text.slice(last);
  const restore = (t) => (typeof t === 'string'
    ? t.replace(TOKEN_RE, (m, n) => (bodies[Number(n)] !== undefined ? bodies[Number(n)] : m))
    : t);
  return { text: out, restore, count: bodies.length };
}

/**
 * Display or bracketed mathematics opened and never closed: a $$, \( or \[ left over once every
 * complete span is masked. A lone $ is not counted: it is far more often a price.
 * @returns {string[]} the stray openers, in order ([] when balanced)
 */
function unbalancedMath(text) {
  if (!text) return [];
  const masked = maskMath(text);
  const stray = [];
  const re = /\$\$|\\\(|\\\[/g;
  let m;
  while ((m = re.exec(masked))) {
    if (m[0] !== '$$' && masked[m.index - 1] === '\\') continue;
    stray.push(m[0]);
  }
  return stray;
}

/** Whether every { of a formula is closed, in order. \{ and \} are printed braces, not grouping. */
function bracesBalanced(latex) {
  let depth = 0;
  for (let i = 0; i < latex.length; i++) {
    if (latex[i] === '\\') i++;
    else if (latex[i] === '{') depth++;
    else if (latex[i] === '}' && --depth < 0) return false;
  }
  return depth === 0;
}

const withoutBraces = (latex) => latex.replace(/\\[\s\S]|[{}\s]/g, (m) => (m.length === 2 ? m : ''));

/**
 * A formula the model copied but for a brace (`\text{ teeth$$`) cannot be typeset, and shows as
 * raw LaTeX. When it is a source formula in everything except braces and spacing, the source's
 * own is put in its place. A formula with balanced braces is never touched, nor one that matches
 * no source formula, or several that differ.
 * @param {string} text what the model wrote
 * @param {string[]} sources the passages it was written from
 * @returns {{text: string, repaired: number}}
 */
function restoreBrokenFormulas(text, sources) {
  const broken = findMathSpans(text).filter((sp) => !bracesBalanced(sp.body));
  if (broken.length === 0) return { text, repaired: 0 };
  const known = new Map(); // formula without braces -> the source's, or null when they differ
  for (const source of sources) {
    for (const { body } of findMathSpans(source)) {
      if (!bracesBalanced(body)) continue;
      const key = withoutBraces(body);
      const same = !known.has(key) || known.get(key)?.trim() === body.trim();
      known.set(key, same ? body : null);
    }
  }
  let out = text;
  let repaired = 0;
  for (const sp of broken.reverse()) {
    const body = known.get(withoutBraces(sp.body));
    if (!body) continue;
    const mark = sp.end - sp.start - sp.body.length === 2 ? 1 : 2; // $ or $$, \(, \[
    // `$ x$` is not mathematics, so the source's outer spaces are not carried over.
    out = out.slice(0, sp.start + mark) + body.trim() + out.slice(sp.end - mark);
    repaired++;
  }
  return { text: out, repaired };
}

module.exports = {
  findMathSpans, splitTableCells, maskMath, protectMath, unbalancedMath, bracesBalanced, restoreBrokenFormulas,
};
