/**
 * Where mathematics starts and ends in a run of text: \( … \), \[ … \], $$ … $$ and $ … $.
 *
 * A single $ follows pandoc's tex_math_dollars rule, so prices stay text: the opening $ needs a
 * non-space right after it, the closing $ a non-space right before it and no digit right after
 * it, and the two sit on one line. "$5 and $10" is text; "$x^2$" is math. A backslash escapes the
 * next character, so \$ is a literal dollar sign (unescapeDollars turns it into "$" for display).
 *
 * The backend keeps a CommonJS copy (backend/utils/mathSpans.js) for table cells;
 * backend/tests/math_spans_test.js runs both copies on the same cases. Keep them in step.
 * Plain TypeScript only (no enums or parameter properties): that test loads this file in Node.
 */

export interface MathSpan {
  /** Index of the first delimiter character. */
  start: number;
  /** Index just past the closing delimiter. */
  end: number;
  /** \[ … \] and $$ … $$ */
  display: boolean;
  /** The LaTeX between the delimiters. */
  body: string;
}

const SPACE = /\s/;
const DIGIT = /[0-9]/;

export function findMathSpans(text: string): MathSpan[] {
  const spans: MathSpan[] = [];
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
      i += 2; // an escaped character (\$ among them) never opens anything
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

/** The index of the $ that closes an inline span opened at `open`, or -1 (then it is a plain $). */
function closingDollar(text: string, open: number): number {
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
      // The first $ decides: if it cannot close, the opener was a plain $ ("$5 and $10").
      const before = text[j - 1];
      const after = text[j + 1] ?? '';
      return !SPACE.test(before) && !DIGIT.test(after) && text[j + 1] !== '$' ? j : -1;
    }
  }
  return -1;
}

/** Text outside mathematics: \$ shows as $. */
export function unescapeDollars(text: string): string {
  return text.includes('\\$') ? text.replace(/\\\$/g, '$') : text;
}

/**
 * Mathematics hidden, same length, so a match or offset found in the masked text slices the
 * original (inline parsers, the sentence splitter). backend/utils/mathSpans.js maskMath is the
 * same function.
 */
export function maskMath(text: string, fill = '\u0000'): string {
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
