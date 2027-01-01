'use strict';

// Log redaction: keys, bearer tokens, credential pairs, emails and the home directory
// must never reach logs. All values here are dummies.
const assert = require('assert');
const os = require('os');
const path = require('path');
const { redact, registerSecret, scrubSecret, installConsoleRedaction, MASK } = require('../utils/redact');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log('=== security_redaction_test.js ===');

test('masks provider-style API keys', () => {
  const out = redact('key sk-test-0000aaaa1111bbbb2222 and sk-or-v1-' + 'a'.repeat(64));
  assert.ok(!out.includes('sk-test-0000aaaa'), out);
  assert.ok(!out.includes('sk-or-v1-aaaa'), out);
  assert.strictEqual(out.split(MASK).length - 1, 2);
});

test('masks Google and Hugging Face tokens', () => {
  const out = redact(`g=AIza${'0'.repeat(35)} h=hf_${'x'.repeat(34)}`);
  assert.ok(!/AIza0|hf_x/.test(out), out);
});

test('masks Authorization headers', () => {
  const out = redact('Authorization: Bearer abc.def.ghi-123456');
  assert.strictEqual(out, `Authorization: Bearer ${MASK}`);
});

test('masks credential key/value pairs in JSON and query strings', () => {
  const json = redact('{"apiKey":"dummy-value-123","model":"m"}');
  assert.ok(!json.includes('dummy-value-123'), json);
  assert.ok(json.includes('"model":"m"'), json);
  const qs = redact('https://host.invalid/x?api_key=dummy999&page=2');
  assert.ok(!qs.includes('dummy999') && qs.includes('page=2'), qs);
});

test('masks email addresses', () => {
  assert.strictEqual(redact('contact jane.doe@example.org now'), 'contact [email] now');
});

test('replaces the home directory with ~', () => {
  const p = path.join(os.homedir(), 'Library', 'books', 'a.pdf');
  const out = redact(`opened ${p}`);
  assert.ok(!out.includes(os.homedir()), out);
  assert.ok(out.startsWith('opened ~'), out);
});

test('registered secrets are masked even without a recognisable shape', () => {
  registerSecret('plainword-secret-xyz');
  assert.strictEqual(redact('v plainword-secret-xyz!'), `v ${MASK}!`);
});

test('scrubSecret masks raw, trimmed and URL-encoded forms', () => {
  const secret = ' a/b+c=d ';
  const msg = `raw ${secret} enc ${encodeURIComponent(secret.trim())}`;
  const out = scrubSecret(msg, secret);
  assert.ok(!out.includes('a/b+c=d') && !out.includes(encodeURIComponent('a/b+c=d')), out);
});

test('leaves ordinary text untouched', () => {
  const s = 'Imported 3 chapters (12,345 words) in 80ms';
  assert.strictEqual(redact(s), s);
});

test('installConsoleRedaction filters console output', () => {
  const original = console.log;
  let captured = '';
  console.log = (msg) => { captured = msg; };
  try {
    installConsoleRedaction();
    console.log('token %s', 'sk-test-0000aaaa1111bbbb2222');
  } finally {
    // installConsoleRedaction wrapped our stub; restore the real console for the summary.
    console.log = original;
  }
  assert.strictEqual(captured, `token ${MASK}`);
});

console.log(`Passed: ${passed}\nFailed: 0`);
