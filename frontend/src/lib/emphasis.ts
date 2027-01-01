/**
 * Inline emphasis as the Reader renders it: ***bold italic***, **bold**, *italic*, ~~strike~~,
 * `code`. Spans nest (*outer **inner** outer*, **bold *italic***), so this returns only the
 * outermost spans; callers recurse into each span's inner text. A span never crosses a line,
 * code is never parsed inside, and an empty span ("**") stays literal text.
 *
 * Kept in step with backend/utils/emphasis.js (the DunneNote export) by
 * backend/tests/f_nested_emphasis_test.js: change both together.
 */
export type EmphasisKind = 'strong-em' | 'strong' | 'em' | 'del' | 'code';
export type EmphasisSpan = { start: number; end: number; open: number; kind: EmphasisKind };

const STAR_KIND: Record<number, EmphasisKind> = { 1: 'em', 2: 'strong', 3: 'strong-em' };

function starRun(s: string, j: number): number {
  let r = 0;
  while (s[j + r] === '*') r++;
  return r;
}

/** Index of the closing backtick for an opener at j, or -1. */
function codeClose(s: string, j: number, to: number): number {
  for (let k = j + 1; k < to && s[k] !== '\n'; k++) if (s[k] === '`') return k > j + 1 ? k : -1;
  return -1;
}

/** Where `delim` closes, searching from j and skipping spans nested inside; -1 if it never does. */
function findClose(s: string, j: number, to: number, delim: string): number {
  while (j < to) {
    const c = s[j];
    if (c === '\n') return -1;
    if (c === '`') {
      const k = codeClose(s, j, to);
      j = k > 0 ? k + 1 : j + 1;
      continue;
    }
    if (c === '~' && s[j + 1] === '~') {
      if (delim === '~~') return j;
      const k = findClose(s, j + 2, to, '~~');
      j = k > j + 2 ? k + 2 : j + 2;
      continue;
    }
    if (c === '*') {
      const run = starRun(s, j);
      if (delim[0] === '*') {
        const n = delim.length;
        // A run of the closer's length or longer closes it (its first n stars);
        // a single star inside **…** or a double inside *…* opens a nested span.
        if (run >= n && !(n === 1 && run === 2)) return j;
        const inner = run === 2 ? '**' : '*';
        const k = findClose(s, j + inner.length, to, inner);
        j = k > j + inner.length ? k + inner.length : j + run;
        continue;
      }
      j += run;
      continue;
    }
    j++;
  }
  return -1;
}

/** The outermost emphasis spans of s[from, to). Mask mathematics before calling. */
export function emphasisSpans(s: string, from = 0, to = s.length): EmphasisSpan[] {
  const out: EmphasisSpan[] = [];
  let i = from;
  while (i < to) {
    const c = s[i];
    if (c === '`') {
      const k = codeClose(s, i, to);
      if (k > 0) {
        out.push({ start: i, end: k + 1, open: 1, kind: 'code' });
        i = k + 1;
      } else i++;
      continue;
    }
    if (c === '~' && s[i + 1] === '~') {
      const k = findClose(s, i + 2, to, '~~');
      if (k > i + 2) {
        out.push({ start: i, end: k + 2, open: 2, kind: 'del' });
        i = k + 2;
      } else i += 2;
      continue;
    }
    if (c === '*') {
      const run = starRun(s, i);
      let done = false;
      // Longest opener first: ***x*** then **x** then *x*.
      for (let n = Math.min(run, 3); n >= 1 && !done; n--) {
        const k = findClose(s, i + n, to, '*'.repeat(n));
        if (k > i + n) {
          out.push({ start: i, end: k + n, open: n, kind: STAR_KIND[n] });
          i = k + n;
          done = true;
        }
      }
      if (!done) i += run;
      continue;
    }
    i++;
  }
  return out;
}
