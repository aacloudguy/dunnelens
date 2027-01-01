'use strict';
const { findMathSpans } = require('../../../utils/mathSpans');

/** `fn` over the text on one line, but not over formulas in it: they are LaTeX in both formats. */
function mapText(text, fn) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  let out = '';
  let from = 0;
  for (const m of findMathSpans(t)) {
    out += fn(t.slice(from, m.start)) + t.slice(m.start, m.end);
    from = m.end;
  }
  return out + fn(t.slice(from));
}

module.exports = { mapText };
