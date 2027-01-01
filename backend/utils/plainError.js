'use strict';
/**
 * Error text for readers. Clients deep in the stack name the "Python sidecar" (logs and tests
 * rely on that wording); the import queue and API responses show it said plainly instead: the
 * sidecar is "the reading models", and the fix is to try again or restart DunneLens.
 */

const RESTART = 'Restart DunneLens, then try again.';
const RETRY = 'Try again; if it keeps failing, restart DunneLens.';

// [pattern, plain text]; the first match wins.
const KNOWN = [
  [/returned no usable text/i,
    'This PDF has little or no selectable text, and reading its scanned pages found none either. It may be blank, damaged, or in a form that cannot be read.'],
  [/little or no selectable text.*(attempted but is unavailable|unavailable)/i,
    `This PDF has little or no selectable text, so its scanned pages need reading, but the reading models are not running. ${RESTART}`],
  [/^OCR .*unavailable/i, `The reading models are not running, so the scanned pages could not be read. ${RESTART}`],
  [/^OCR processing failed/i, `Reading the scanned pages failed. ${RETRY}`],
  [/\b(DOCX|RTF) parsing requires the sidecar/i, (m) => `The reading models are not running, so this ${m[1].toUpperCase()} file could not be read. ${RESTART}`],
  [/^Sidecar parsing failed/i, `This file could not be read. ${RETRY}`],
  [/^Sidecar TTS returned/i, `Read aloud failed. ${RETRY}`],
  [/device stayed busy/i, 'The reading models were busy for too long. Try again in a moment.'],
  [/(via the Python sidecar|sidecar).*(unavailable|not running)/i, `The reading models are not running. ${RESTART}`],
  [/failed in sidecar/i, `The reading models could not process this text. ${RETRY}`],
  [/sidecar/i, `The reading models ran into a problem. ${RETRY}`],
];

function plainError(message) {
  if (typeof message !== 'string' || !/sidecar/i.test(message)) return message;
  for (const [re, plain] of KNOWN) {
    const m = message.match(re);
    if (m) return typeof plain === 'function' ? plain(m) : plain;
  }
  return message;
}

/**
 * A fault in the program or the database ("Cannot read properties of undefined", "no such
 * column", "fetch failed"): its text says nothing to a reader. Errors with a status were
 * raised on purpose, for the person who asked.
 */
function isInternal(err) {
  if (!err || typeof err !== 'object' || err.status || err.statusCode) return false;
  return ['TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'SqliteError'].includes(err.name)
    || /^SQLITE_/.test(String(err.code || ''));
}

/**
 * The text an API response may carry for a caught error: plain wording (above), with keys,
 * tokens, emails and the home directory masked (utils/redact). Routes use this instead of
 * sending err.message raw. A fault in the program itself is answered with `fallback` and
 * logged here with its stack; the log keeps every original (console output is redacted too).
 */
function publicError(err, fallback = 'Something went wrong. Try again.') {
  if (isInternal(err)) {
    console.error('[Fault]', err);
    return fallback;
  }
  const message = typeof err === 'string' ? err : err && err.message;
  if (typeof message !== 'string' || !message.trim()) return fallback;
  const { redact } = require('./redact');
  return redact(plainError(message));
}

module.exports = { plainError, publicError };
