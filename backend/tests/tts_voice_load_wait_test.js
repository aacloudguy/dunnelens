'use strict';
/**
 * Read aloud's first sentence waits for the voice to load (ttsClient.waitForVoice), so a cold
 * load from a slow disk no longer runs into the 30 s synthesis limit ("This operation was aborted").
 * A mock sidecar follows lifecycle.py: warm loads an UNLOADED model and returns at once (ok:false)
 * while another load is running; status never blocks.
 *
 * W1 a voice already LOADING is polled until LOADED; the synthesis limit (shorter than the load)
 *    counts only the synthesis
 * W2 an UNLOADED voice is warmed; three sentences at once all play, one load
 * W3 a load that fails returns at once, and the synthesis call reports the reason (MODEL_NOT_INSTALLED)
 * W4 a load that never finishes ends with TTS_MODEL_LOAD_TIMEOUT (503), not an abort
 * W5 the listener leaving (signal) stops the wait at once, without a synthesis call
 * W6 an unreachable sidecar does not wait: the synthesis call reports it
 * W8 a cold sidecar whose first status reply is slower than the check's 1.5 s (it was importing
 *    torch on its event loop) is warmed and waited for, not taken for unreachable: before, the
 *    sentence went straight to synthesis and failed after 30 s with "This operation was aborted"
 * W9 a sidecar whose status calls all time out is given up on after a silence limit, not
 *    polled for the whole 10-minute load limit (TTS_SIDECAR_UNRESPONSIVE)
 * W7 getStatus passes on how long the load has run and the typical load time on this machine
 *    (the Reader's "Loading the voice" line); includeCache:false skips the cache walk
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-tts-wait-'));
process.env.STORAGE_DIR = tmp;
const ttsClient = require('../services/ai/ttsClient');

function wav() {
  const b = Buffer.alloc(44 + 4800);
  b.write('RIFF', 0);
  b.write('WAVE', 8);
  return b;
}

/** A mock sidecar: `state` is the voice's lifecycle state; `loadMs` how long a warm takes. */
function mockSidecar() {
  const m = { state: 'UNLOADED', loadMs: 0, loadFails: false, warmLoads: 0, synthCalls: 0, slowStatusCalls: 0 };
  m.server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/v1/lifecycle/status') {
      if (m.slowStatusCalls > 0) {
        m.slowStatusCalls--;
        return void setTimeout(() => json(200, { models: { tts: { state: m.state } } }), 2500);
      }
      return json(200, { models: { tts: { state: m.state } } });
    }
    if (url.pathname === '/v1/lifecycle/warm') {
      if (m.state === 'LOADED') return json(200, { ok: true });
      if (m.state === 'LOADING') return json(200, { ok: false }); // lifecycle.py: never waits on a load
      m.state = 'LOADING';
      m.warmLoads++;
      if (m.loadMs === Infinity) return; // a load that never ends; the caller's timeout ends the request
      setTimeout(() => {
        if (m.loadFails) {
          m.state = 'UNLOADED';
          return json(500, { error: 'load failed' });
        }
        m.state = 'LOADED';
        json(200, { ok: true });
      }, m.loadMs);
      return;
    }
    if (url.pathname === '/v1/tts/status') {
      return json(200, {
        ready: m.state === 'LOADED',
        modelState: m.state,
        installed: true,
        loadingSeconds: m.state === 'LOADING' ? 42.5 : null,
        typicalLoadSeconds: 187,
        loadCount: 3,
      });
    }
    if (url.pathname === '/v1/tts/synthesize') {
      m.synthCalls++;
      req.resume();
      req.on('end', () => {
        if (m.state !== 'LOADED') return json(404, { code: 'MODEL_NOT_INSTALLED', message: 'Kokoro weights not found' });
        res.writeHead(200, { 'Content-Type': 'audio/wav' });
        res.end(wav());
      });
      return;
    }
    json(404, {});
  });
  return m;
}

async function run() {
  console.log('=== tts_voice_load_wait_test.js ===');
  const m = mockSidecar();
  await new Promise((r) => m.server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${m.server.address().port}`;
  let n = 0;
  const say = (opts = {}) => ttsClient.synthesizeSentence({ text: `Sentence ${++n}.`, baseUrl, timeoutMs: 300, ...opts });

  try {
    console.log('W1: a voice already loading is waited for');
    m.state = 'LOADING';
    setTimeout(() => { m.state = 'LOADED'; }, 1200);
    let t0 = Date.now();
    const r1 = await say();
    assert.equal(r1.cached, false);
    assert.ok(Date.now() - t0 >= 1100, 'waited for the load');
    assert.ok(fs.existsSync(r1.filePath));
    console.log('  PASS');

    console.log('W2: an unloaded voice is warmed once for three sentences');
    m.state = 'UNLOADED';
    m.loadMs = 900;
    m.warmLoads = 0;
    const all = await Promise.all([say(), say(), say()]);
    assert.equal(all.length, 3);
    assert.equal(m.warmLoads, 1);
    console.log('  PASS');

    console.log('W3: a failed load is reported at once by the synthesis call');
    m.state = 'UNLOADED';
    m.loadMs = 100;
    m.loadFails = true;
    t0 = Date.now();
    await assert.rejects(say(), (err) => err.code === 'MODEL_NOT_INSTALLED');
    assert.ok(Date.now() - t0 < 2000);
    m.loadFails = false;
    console.log('  PASS');

    console.log('W4: a load that never ends times out with its own code');
    m.state = 'UNLOADED';
    m.loadMs = Infinity;
    m.synthCalls = 0;
    await assert.rejects(say({ loadWaitMs: 700 }), (err) => err.code === 'TTS_MODEL_LOAD_TIMEOUT' && err.status === 503);
    assert.equal(m.synthCalls, 0);
    console.log('  PASS');

    console.log('W5: the listener leaving stops the wait');
    m.state = 'LOADING';
    const gone = new AbortController();
    setTimeout(() => gone.abort(), 200);
    t0 = Date.now();
    await assert.rejects(say({ signal: gone.signal }), (err) => err.name === 'AbortError');
    assert.ok(Date.now() - t0 < 1500);
    assert.equal(m.synthCalls, 0);
    console.log('  PASS');

    console.log('W6: an unreachable sidecar is not waited for');
    t0 = Date.now();
    await assert.rejects(say({ baseUrl: 'http://127.0.0.1:9' }));
    assert.ok(Date.now() - t0 < 3000);
    console.log('  PASS');

    console.log('W8: a slow first status reply on a cold sidecar is not taken for unreachable');
    m.state = 'UNLOADED';
    m.loadMs = 800;
    m.warmLoads = 0;
    m.synthCalls = 0;
    m.slowStatusCalls = 1;
    const r8 = await say();
    assert.equal(r8.cached, false);
    assert.equal(m.warmLoads, 1, 'the voice was warmed');
    assert.equal(m.synthCalls, 1, 'synthesis ran once, after the load');
    console.log('  PASS');

    console.log('W9: a sidecar that stops answering status is not waited for the whole load limit');
    m.state = 'LOADING';
    m.synthCalls = 0;
    m.slowStatusCalls = 1000;
    t0 = Date.now();
    await assert.rejects(
      ttsClient.waitForVoice(baseUrl, { maxWaitMs: 60000, silenceMs: 2000 }),
      (err) => err.code === 'TTS_SIDECAR_UNRESPONSIVE' && err.status === 503,
    );
    assert.ok(Date.now() - t0 < 15000, `gave up after ${Date.now() - t0} ms`);
    m.slowStatusCalls = 0;
    console.log('  PASS');

    console.log('W7: status reports the load time so far and the usual one');
    m.state = 'LOADING';
    const light = await ttsClient.getStatus({ baseUrl, includeCache: false });
    assert.equal(light.modelState, 'LOADING');
    assert.equal(light.loadingSeconds, 42.5);
    assert.equal(light.typicalLoadSeconds, 187);
    assert.equal(light.loadCount, 3);
    assert.equal(light.cache, undefined, 'includeCache:false leaves out the cache walk');
    const full = await ttsClient.getStatus({ baseUrl });
    assert.equal(typeof full.cache.totalFiles, 'number');
    m.state = 'LOADED';
    assert.equal((await ttsClient.getStatus({ baseUrl, includeCache: false })).loadingSeconds, null);
    console.log('  PASS');
  } finally {
    m.server.closeAllConnections();
    m.server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('=== tts_voice_load_wait_test.js: all passed ===');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
