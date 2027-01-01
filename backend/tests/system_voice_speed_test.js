'use strict';
/**
 * Read aloud speed on the tablet and phone reader's Apple voice (frontend/src/lib/speechRate.ts,
 * loaded through Node's type stripping). WebKit maps the Web Speech rate onto Apple's 0..1 scale,
 * which is not linear, so passing the Speed setting straight through made 2x sound like 4x.
 *
 * S1 normal speed stays rate 1 everywhere
 * S2 off Apple WebKit (Android's own engine is linear) the setting goes through unchanged
 * S3 on Apple WebKit, each setting gives an Apple rate whose measured speed matches it (within 5%)
 * S4 the old pass-through was far off at 1.5x and 2x (the bug)
 * S5 rates rise with the setting and stay in range for odd input
 */

const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

// Apple rate -> measured speed (AVSpeechSynthesizer.write, en-US voice, macOS, 2026-12-13).
const MEASURED = [[0.25, 0.77], [0.5, 1.0], [0.55, 1.29], [0.6, 1.59], [0.65, 1.83], [0.7, 2.11], [0.75, 2.49], [1.0, 4.02]];
function speedAt(appleRate) {
  for (let i = 1; i < MEASURED.length; i += 1) {
    const [r1, s1] = MEASURED[i];
    if (appleRate <= r1) {
      const [r0, s0] = MEASURED[i - 1];
      return s0 + ((appleRate - r0) / (r1 - r0)) * (s1 - s0);
    }
  }
  return MEASURED[MEASURED.length - 1][1];
}
// WebKit's own mapping (PlatformSpeechSynthesizerCocoa.mm, mapSpeechRateToPlatformRate).
const webkitToApple = (rate) => (rate < 1 ? rate * 0.5 : 0.5 + (rate - 1) * 0.5);

async function run() {
  console.log('=== system_voice_speed_test.js ===');
  const file = path.join(__dirname, '..', '..', 'frontend', 'src', 'lib', 'speechRate.ts');
  const { webSpeechRate } = await import(pathToFileURL(file).href);
  const settings = [0.75, 1, 1.25, 1.5, 1.75, 2];

  console.log('S1: normal speed');
  assert.equal(webSpeechRate(1, true), 1);
  assert.equal(webSpeechRate(1, false), 1);
  console.log('  PASS');

  console.log('S2: not Apple WebKit');
  for (const s of settings) assert.equal(webSpeechRate(s, false), s);
  console.log('  PASS');

  console.log('S3: Apple WebKit speaks at the chosen speed');
  for (const s of settings.filter((x) => x >= 1)) {
    const heard = speedAt(webkitToApple(webSpeechRate(s, true)));
    assert.ok(Math.abs(heard - s) / s < 0.05, `setting ${s}x is heard at ${heard.toFixed(2)}x`);
  }
  // Below normal, Apple's voice slows in steps: 0.75x lands on the 0.77x step, not the 0.91x one.
  assert.ok(speedAt(webkitToApple(webSpeechRate(0.75, true))) <= 0.8);
  console.log('  PASS');

  console.log('S4: the old pass-through was far off');
  assert.ok(speedAt(webkitToApple(2)) > 3.9);
  assert.ok(speedAt(webkitToApple(1.5)) > 2.4);
  console.log('  PASS');

  console.log('S5: rising and in range');
  let prev = 0;
  for (const s of [0.5, ...settings, 3, 5]) {
    const r = webSpeechRate(s, true);
    assert.ok(r > prev, `rate for ${s}x rises`);
    assert.ok(r >= 0.1 && r <= 2, `rate ${r} for ${s}x in range`);
    prev = r;
  }
  for (const bad of [NaN, -1, 0, Infinity]) {
    const r = webSpeechRate(bad, true);
    assert.ok(Number.isFinite(r) && r >= 0.1 && r <= 2, `rate for ${bad} in range`);
  }
  console.log('  PASS');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
