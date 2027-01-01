'use strict';
/**
 * Word diff of what DunneLens wrote and the reader's edit (docs/LENS_EDITING_AND_ANNOTATIONS.md).
 * Copy of `wordDiff` in frontend/src/lib/lensBlocks.ts, so exports mark the same words the Reader
 * underlines; backend/tests/lens_blocks_layout_test.js checks that the two agree. Change both.
 */

/**
 * Words and the white space after each, so joining the tokens gives the text back exactly. A
 * token never cuts one of `atoms` ([start, end) of each formula): a formula is one word.
 */
function tokens(s, atoms = []) {
  const out = [];
  const re = /\S+\s*|\s+/g;
  let m;
  let cur = '';
  let curStart = 0;
  while ((m = re.exec(s))) {
    if (!cur) curStart = m.index;
    cur += m[0];
    const end = curStart + cur.trimEnd().length;
    // Inside a formula that goes on past this word: keep going.
    if (atoms.some(([a, b]) => a < end && b > end)) continue;
    out.push(cur);
    cur = '';
  }
  if (cur) out.push(cur);
  return out;
}

/** Longer texts are compared as one replacement (the table below grows with the product). */
const MAX_DIFF_TOKENS = 1500;

/**
 * @param {string} before  what DunneLens wrote (plain text)
 * @param {string} after   the edited text (plain text)
 * @param {{before?: Array<[number, number]>, after?: Array<[number, number]>}} [atoms]
 * @returns {{ops: Array<{type: 'same'|'ins'|'del', text: string}>, inserted: Array<[number, number]>}}
 */
function wordDiff(before, after, atoms = {}) {
  const a = tokens(before, atoms.before);
  const b = tokens(after, atoms.after);
  const ops = [];
  const push = (type, text) => {
    const last = ops[ops.length - 1];
    if (last && last.type === type) last.text += text;
    else ops.push({ type, text });
  };
  if (a.length * b.length > MAX_DIFF_TOKENS * MAX_DIFF_TOKENS / 4 || a.length > MAX_DIFF_TOKENS || b.length > MAX_DIFF_TOKENS) {
    if (before) push('del', before);
    if (after) push('ins', after);
  } else {
    const key = (t) => t.trimEnd();
    // lcs[i][j]: longest common run of a[i..] and b[j..].
    const lcs = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) {
        lcs[i][j] = key(a[i]) === key(b[j]) ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      if (key(a[i]) === key(b[j])) { push('same', b[j]); i += 1; j += 1; }
      else if (lcs[i + 1][j] >= lcs[i][j + 1]) { push('del', a[i]); i += 1; }
      else { push('ins', b[j]); j += 1; }
    }
    while (i < a.length) push('del', a[i++]);
    while (j < b.length) push('ins', b[j++]);
  }
  // New ranges in `after`, without trailing white space.
  const inserted = [];
  let at = 0;
  for (const op of ops) {
    if (op.type === 'del') continue;
    if (op.type === 'ins') {
      const word = op.text.trimEnd();
      if (word) inserted.push([at, at + word.length]);
    }
    at += op.text.length;
  }
  return { ops, inserted };
}

module.exports = { wordDiff };
