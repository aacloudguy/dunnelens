'use strict';
/**
 * Error text for readers (utils/plainError, session 41): messages that name the Python sidecar
 * are said plainly in the import queue and API responses; other messages pass unchanged.
 */
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { plainError, publicError } = require('../utils/plainError');

const cases = [
  ['OCR via the Python sidecar is unavailable. Please ensure the sidecar is running (see docs) and retry.', /not running, so the scanned pages could not be read/],
  ['NLP via the Python sidecar is unavailable. Please ensure the sidecar is running.', /^The reading models are not running\. Restart DunneLens/],
  ['NLP reranker via the Python sidecar is unavailable.', /^The reading models are not running\./],
  ['Embedding computation failed in sidecar', /could not process this text/],
  ['RTF parsing requires the sidecar, which is currently unavailable. Please ensure the Python sidecar is running.', /this RTF file could not be read/],
  ['Sidecar parsing failed with status 500', /^This file could not be read\./],
  ['Embedding skipped: sidecar device stayed busy', /busy for too long/],
  ['This PDF document contains little or no selectable text. OCR via the Python sidecar returned no usable text. The document may be blank.', /found none either/],
  ['This PDF document contains little or no selectable text. It may be a scanned image or bitmap document. OCR via the Python sidecar was attempted but is unavailable — please ensure the sidecar is running and retry.', /reading models are not running/],
  ['some new sidecar failure', /ran into a problem/],
];

console.log('=== plain_error_test.js ===');
for (const [input, want] of cases) {
  const out = plainError(input);
  assert.match(out, want, `${input} -> ${out}`);
  assert.doesNotMatch(out, /sidecar|Python|NLP|OCR/i, `developer words left in: ${out}`);
}
assert.equal(plainError('Book not found'), 'Book not found');
assert.equal(plainError(undefined), undefined);
console.log(`  ${cases.length + 2} ok`);

// publicError: what routes send for a caught error (session 44): plain, with secrets and home masked.
const home = path.join(os.homedir(), 'Library', 'x.db');
const leaky = publicError(new Error(`SQLITE_CANTOPEN ${home} with key sk-test-00000000000000000000`));
assert.doesNotMatch(leaky, /sk-test-0000/);
assert.ok(!leaky.includes(os.homedir()), `home dir left in: ${leaky}`);
assert.match(publicError(new Error('Embedding computation failed in sidecar')), /could not process this text/);
assert.equal(publicError(new Error('Book not found')), 'Book not found');
assert.equal(publicError(null), 'Something went wrong. Try again.');
assert.equal(publicError(new Error(''), 'Internal Server Error'), 'Internal Server Error');
// A fault in the program itself is never quoted; an error raised on purpose (with a status) is.
let bug;
try { undefined.x(); } catch (e) { bug = e; }
assert.equal(publicError(bug, 'The page could not be imported.'), 'The page could not be imported.');
assert.equal(publicError(Object.assign(new Error('no such column: x'), { name: 'SqliteError', code: 'SQLITE_ERROR' })), 'Something went wrong. Try again.');
assert.equal(publicError(Object.assign(new RangeError('Choose 1 to 10.'), { status: 400 })), 'Choose 1 to 10.');
// No route sends a caught message raw with a fallback beside it (use publicError).
const fs = require('node:fs');
const routes = path.join(__dirname, '..', 'routes');
for (const f of fs.readdirSync(routes)) {
  assert.doesNotMatch(fs.readFileSync(path.join(routes, f), 'utf8'), /error: err\.message \|\| '/, `${f} sends a raw message`);
}
console.log('  publicError ok');
console.log('ALL plain_error_test.js TESTS PASSED');
