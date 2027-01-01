'use strict';

/**
 * Log redaction. Strips API keys, bearer tokens, credential-looking key/value pairs,
 * email addresses and the user's home directory from text before it is logged or
 * returned in an error message.
 *
 *   redact(text)                  -> redacted string
 *   registerSecret(value)         -> also redact this exact value (e.g. a saved API key)
 *   scrubSecret(message, secret)  -> redact one known secret (raw, trimmed, URL-encoded)
 *   installConsoleRedaction()     -> route console.* output through redact()
 */

const os = require('os');
const util = require('util');

const MASK = '[REDACTED]';

const PATTERNS = [
  // Provider keys: OpenAI/OpenRouter/Anthropic style, Google, Hugging Face, GitHub, AWS.
  [/\bsk-[A-Za-z0-9_-]{16,}/g, MASK],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, MASK],
  [/\bhf_[A-Za-z0-9]{30,}\b/g, MASK],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}\b/g, MASK],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, MASK],
  // Authorization headers.
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${MASK}`],
  // key=value / "key": "value" pairs whose key names a credential.
  [/((?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|passwd|x-api-key)["']?\s*[:=]\s*["']?)[^\s"',;&}]+/gi, `$1${MASK}`],
  // Email addresses.
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, '[email]'],
];

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

let homePattern = null;
function buildHomePattern() {
  const home = os.homedir();
  if (!home || home.length < 3) return null;
  // Match both separator styles, case-insensitively on Windows.
  const variants = new Set([home, home.replace(/\\/g, '/'), home.replace(/\//g, '\\')]);
  const flags = process.platform === 'win32' ? 'gi' : 'g';
  return new RegExp([...variants].map(escapeRegExp).join('|'), flags);
}

const registered = new Set();

function registerSecret(value) {
  if (typeof value !== 'string') return;
  const v = value.trim();
  if (v.length >= 6) registered.add(v);
}

function scrubSecret(message, secret) {
  if (!secret || typeof message !== 'string') return message;
  const raw = String(secret);
  if (!raw) return message;
  let result = message.split(raw).join(MASK);
  const trimmed = raw.trim();
  if (trimmed && trimmed !== raw) {
    result = result.split(trimmed).join(MASK);
  }
  try {
    const encoded = encodeURIComponent(trimmed || raw);
    if (encoded && encoded !== raw && encoded !== trimmed) {
      result = result.split(encoded).join(MASK);
    }
  } catch (_) {}
  return result;
}

function redact(text) {
  if (typeof text !== 'string' || text.length === 0) return text;
  let out = text;
  for (const secret of registered) out = scrubSecret(out, secret);
  for (const [re, replacement] of PATTERNS) out = out.replace(re, replacement);
  if (homePattern === null) homePattern = buildHomePattern() || false;
  if (homePattern) out = out.replace(homePattern, '~');
  return out;
}

let installed = false;
function installConsoleRedaction() {
  if (installed) return;
  installed = true;
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace']) {
    const original = console[method].bind(console);
    console[method] = (...args) => original(redact(util.format(...args)));
  }
}

module.exports = { redact, registerSecret, scrubSecret, installConsoleRedaction, MASK };
