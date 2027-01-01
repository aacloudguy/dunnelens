'use strict';
/**
 * The Read aloud bar's words while the voice loads (frontend/src/lib/voiceLoad.ts, loaded through
 * Node's type stripping). UI standard §13: what is happening, a time that keeps moving, and an
 * estimate from this computer's own loads, or "no estimate yet" without them.
 *
 * V1 not loading (ready, synthesising, or status unknown): "Preparing the voice…", no numbers
 * V2 loading with no history: time so far + "first load on this computer; no estimate yet"
 * V3 loading with history: time so far + time left, in 5 s steps under a minute, minutes above
 * V4 loading past the usual time: says so, never a negative or zero "left"
 * V5 the time so far keeps moving between status answers (sinceAnswerSeconds)
 * V6 formatElapsed: seconds, then minutes and seconds
 */

const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

async function run() {
  console.log('=== voice_load_text_test.js ===');
  const file = path.join(__dirname, '..', '..', 'frontend', 'src', 'lib', 'voiceLoad.ts');
  const { describeVoiceLoad, formatElapsed } = await import(pathToFileURL(file).href);

  console.log('V1: not loading');
  for (const status of [
    null,
    { modelState: 'LOADED', loadingSeconds: null, typicalLoadSeconds: 187 },
    { modelState: 'UNLOADED', loadingSeconds: null, typicalLoadSeconds: null },
    { modelState: 'DOWN' },
    { modelState: 'LOADING', loadingSeconds: null, typicalLoadSeconds: 187 }, // older sidecar
  ]) {
    assert.deepEqual(describeVoiceLoad(status), { label: 'Preparing the voice…', detail: null, title: null });
  }
  console.log('  PASS');

  console.log('V2: first load, no estimate');
  const first = describeVoiceLoad({ modelState: 'LOADING', loadingSeconds: 12.4, typicalLoadSeconds: null });
  assert.equal(first.label, 'Loading the voice');
  assert.equal(first.detail, '12 s so far · first load on this computer; no estimate yet');
  assert.match(first.title, /few minutes/);
  console.log('  PASS');

  console.log('V3: time left from this computer\'s loads');
  const t = (loadingSeconds, typicalLoadSeconds) =>
    describeVoiceLoad({ modelState: 'LOADING', loadingSeconds, typicalLoadSeconds }).detail;
  assert.equal(t(10, 187), '10 s so far · about 3 min left');
  assert.equal(t(70, 187), '1 min 10 s so far · about 2 min left');
  assert.equal(t(150, 187), '2 min 30 s so far · about 40 s left');
  assert.equal(t(185, 187), '3 min 5 s so far · about 5 s left');
  assert.equal(t(3, 20), '3 s so far · about 20 s left');
  assert.equal(
    describeVoiceLoad({ modelState: 'LOADING', loadingSeconds: 10, typicalLoadSeconds: 187 }).title,
    'Loading the voice usually takes about 3 min on this computer.'
  );
  console.log('  PASS');

  console.log('V4: longer than usual');
  assert.equal(t(187, 187), '3 min 7 s so far · longer than the usual 3 min');
  assert.equal(t(400, 187), '6 min 40 s so far · longer than the usual 3 min');
  assert.match(describeVoiceLoad({ modelState: 'LOADING', loadingSeconds: 400, typicalLoadSeconds: 187 }).title, /slow disk/);
  console.log('  PASS');

  console.log('V5: the time moves between answers');
  const status = { modelState: 'LOADING', loadingSeconds: 50, typicalLoadSeconds: 187 };
  assert.equal(describeVoiceLoad(status, 0).detail, '50 s so far · about 2 min left');
  assert.equal(describeVoiceLoad(status, 15).detail, '1 min 5 s so far · about 2 min left');
  assert.equal(describeVoiceLoad(status, -3).detail, '50 s so far · about 2 min left');
  console.log('  PASS');

  console.log('V6: formatElapsed');
  assert.equal(formatElapsed(0), '0 s');
  assert.equal(formatElapsed(59.9), '59 s');
  assert.equal(formatElapsed(60), '1 min');
  assert.equal(formatElapsed(125), '2 min 5 s');
  console.log('  PASS');

  console.log('=== voice_load_text_test.js: all passed ===');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
