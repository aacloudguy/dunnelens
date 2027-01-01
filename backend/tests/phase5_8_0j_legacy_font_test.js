/**
 * phase5_8_0j_legacy_font_test.js
 *
 * Tests for the legacy font PUA normalizer (F23 partial fix).
 */

'use strict';

const {
  normalizeLegacyGlyphs,
  countUnreadable,
  UNMAPPED_PLACEHOLDER,
  isLegacyPua,
} = require('../services/ingestion/legacyFontNormalizer');

let passed = 0, failed = 0;

function assert(name, condition) {
  if (condition) { console.log('[PASS] ' + name); passed++; }
  else { console.log('[FAIL] ' + name); failed++; }
}

// T1 — the pieces of tall brackets are the same pieces in Unicode (Adobe F8EB-F8FE)
const pieces = { F8EB: '⎛', F8EC: '⎜', F8ED: '⎝', F8F6: '⎞', F8F7: '⎟', F8F8: '⎠', F8EE: '⎡', F8F0: '⎣', F8F9: '⎤', F8FB: '⎦', F8F1: '⎧', F8F2: '⎨', F8F3: '⎩' };
for (const [code, piece] of Object.entries(pieces)) {
  assert(`T1 ${code} -> ${piece}`, normalizeLegacyGlyphs(String.fromCodePoint(parseInt(code, 16))) === piece);
}

// T7 — what nobody can read is said, and counted
assert('T7 control codes and U+FFFD -> placeholder', normalizeLegacyGlyphs('-\x1f\x1e a\uFFFD') === `-${UNMAPPED_PLACEHOLDER.repeat(2)} a${UNMAPPED_PLACEHOLDER}`);
assert('T7 white space stays', normalizeLegacyGlyphs('a\tb\nc\r\u00A0') === 'a\tb\nc\r\u00A0');
assert('T7 counted', countUnreadable('-\x1f\x1e a\uFFFD \uF04C \uF8EB\t') === 4 && countUnreadable('') === 0);

// T8 — pass-through for non-PUA text
assert('T8 ASCII unchanged', normalizeLegacyGlyphs('hello world') === 'hello world');
assert('T9 real math unicode unchanged', normalizeLegacyGlyphs('x \u2264 y') === 'x \u2264 y');

// T10 — null/undefined safety
assert('T10 null returns null', normalizeLegacyGlyphs(null) === null);
assert('T11 undefined returns undefined', normalizeLegacyGlyphs(undefined) === undefined);

// T12 — unmapped PUA gets placeholder
const unmapped = '\uF04C';
assert('T12 unmapped PUA -> placeholder', normalizeLegacyGlyphs(unmapped) === UNMAPPED_PLACEHOLDER);

// T13 — mixed mapped + unmapped
const mixed = 'a\uF8EBb\uF04Cc\uF8F6d';
assert('T13 mixed output', normalizeLegacyGlyphs(mixed) === 'a⎛b' + UNMAPPED_PLACEHOLDER + 'c⎞d');

// T14 — isLegacyPua bounds
assert('T14 isLegacyPua F8EB true', isLegacyPua('\uF8EB') === true);
assert('T15 isLegacyPua F04C true', isLegacyPua('\uF04C') === true);
assert('T16 isLegacyPua ASCII false', isLegacyPua('a') === false);
assert('T17 isLegacyPua real unicode false', isLegacyPua('\u2264') === false);

// T19 — idempotency: normalize twice = normalize once
const once = normalizeLegacyGlyphs('\uF8ECx\uF8F7');
const twice = normalizeLegacyGlyphs(once);
assert('T19 idempotent', once === twice);

// T20 — realistic ML PDF matrix line
const line = 'A = \uF8EC1 0; 0 1\uF8F7';
assert('T20 realistic matrix identity', normalizeLegacyGlyphs(line) === 'A = ⎜1 0; 0 1⎟');

console.log(`\nTests passed: ${passed}, failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
