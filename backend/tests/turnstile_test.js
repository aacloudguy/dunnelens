'use strict';
/**
 * Turns through DunneTurnstile (services/ai/turnstile.js), against a small stand-in for the
 * service on a free port. No sidecar, model, network or real DunneTurnstile is used.
 */
const http = require('node:http');
const https = require('node:https');
const assert = require('node:assert/strict');
const { test, beforeEach, afterEach, after } = require('node:test');

delete process.env.DUNNELENS_TURNSTILE; // `npm test` turns it off
delete process.env.DUNNETURNSTILE_CLAIMS;
delete process.env.DUNNETURNSTILE_TOKEN;
delete process.env.DUNNETURNSTILE_URL;
delete process.env.DUNNETURNSTILE_FINGERPRINT;

const turnstile = require('../services/ai/turnstile');
const { withCallTimeout } = require('../services/ai/modelCallQueue');
const link = require('../services/ai/turnstileLink');
const { selfSignedCert } = require('./helpers/selfSignedCert');
const { Lane, T, isNearby, modelServiceUrl, tokenFor, pairAt } = turnstile._test;
const saved = { ...T };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, what, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) assert.fail(`timed out: ${what}`);
    await sleep(5);
  }
};

/**
 * Grants one claim at a time, first come first served, like a computer with one GPU.
 * With `tls` it is another computer's: HTTPS with a certificate of its own, and codes for tokens.
 */
class FakeService {
  constructor({ token = null, tls = false } = {}) {
    this.token = token;
    this.tls = tls ? selfSignedCert() : null;
    this.fingerprint = this.tls?.fingerprint;
    this.claims = [];
    this.log = [];
    this.holds = new Set();
    this.n = 0;
    this.server = this.tls
      ? https.createServer({ key: this.tls.key, cert: this.tls.cert, minVersion: 'TLSv1.3' }, (req, res) => this.handle(req, res))
      : http.createServer((req, res) => this.handle(req, res));
  }
  async start() {
    await new Promise((r) => { this.server.listen(0, '127.0.0.1', r); });
    this.url = `${this.tls ? 'https' : 'http'}://127.0.0.1:${this.server.address().port}`;
    return this;
  }
  /** As "Add a device" does: a code that works once and that only this certificate fits. */
  newCode(first = '123456') {
    this.code = first + link.codeCheck(first, this.fingerprint);
    return this.code;
  }
  stop() {
    this.server.closeAllConnections();
    return new Promise((r) => { this.server.close(r); });
  }
  other() {
    const c = { id: `other-${++this.n}`, key: 'other', state: 'waiting' };
    this.claims.push(c);
    this.step();
    return { ...c, release: () => { this.claims = this.claims.filter((x) => x.id !== c.id); this.step(); }, active: () => c.state === 'active' };
  }
  step() {
    if (this.claims[0]) this.claims[0].state = 'active';
    for (const wake of [...this.holds]) wake();
  }
  stopMine(reason) {
    const c = this.claims.find((x) => x.key !== 'other');
    c.stop = reason;
    this.step();
  }
  count(path) { return this.log.filter((l) => l.path === path).length; }
  async handle(req, res) {
    let body = '';
    for await (const part of req) body += part;
    const url = new URL(req.url, 'http://x');
    const f = Object.fromEntries(new URLSearchParams(req.method === 'GET' ? url.search : body));
    const send = (status, o) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    this.log.push({ path: url.pathname, f, token: req.headers['x-dunneturnstile-token'] });
    if (url.pathname === '/pair') {
      if (this.pairAnswer) return send(this.pairAnswer, { error: 'no' });
      if (!this.code) return send(410, { error: 'there is no code now' });
      if (f.code !== this.code) return send(403, { error: 'that is not the code' });
      this.code = null;
      this.token = 'sk-test-0000-device';
      return send(200, { token: this.token, server: 'TOWER.local', device: f.name });
    }
    if (this.tooMany) return send(429, { error: 'too many wrong tries from this address' });
    if (this.token && req.headers['x-dunneturnstile-token'] !== this.token) return send(401, { error: 'this computer asks for a token: set DUNNETURNSTILE_TOKEN' });
    const find = () => this.claims.find((c) => c.id === f.id);
    const view = (c) => ({ id: c.id, state: c.state, ...(c.state === 'waiting' ? { position: this.claims.indexOf(c), message: 'WAITING: do not start yet. Someone has the GPU.' } : {}) });
    const hold = async (done) => {
      const end = Date.now() + Number(f.timeout || 0) * 1000;
      while (!done() && Date.now() < end && !res.destroyed) {
        await new Promise((r) => {
          const wake = () => { this.holds.delete(wake); clearTimeout(t); r(); };
          const t = setTimeout(wake, 20);
          this.holds.add(wake);
        });
      }
    };
    if (url.pathname === '/status') return send(200, { cores: 8, server: this.name, claims: this.claims });
    if (url.pathname === '/claim') {
      if (this.refuse) return send(this.refuse, { error: this.refuseError || 'that can never be granted' });
      if (this.keyTaken) { // another device has a claim under that key
        this.keyTaken = false;
        return send(409, { error: 'another device uses that key' });
      }
      const mine = this.claims.find((x) => x.key === f.key); // as the real one does
      if (mine) return send(409, { error: 'that key has a claim', existing_id: mine.id });
      const c = { id: `c${++this.n}`, key: f.key, state: 'waiting', minutes: Number(f.minutes) };
      this.claims.push(c);
      this.step();
      return send(200, view(c));
    }
    if (!find()) return send(404, { error: 'no such claim' });
    if (this.notYours && url.pathname === this.notYours) {
      this.notYours = null;
      this.claims = this.claims.filter((c) => c.id !== f.id);
      return send(403, { error: 'that claim is another device\'s' });
    }
    if (url.pathname === '/wait') {
      await hold(() => !find() || find().state === 'active');
      return find() ? send(200, view(find())) : send(404, { error: 'gone' });
    }
    if (url.pathname === '/beat') {
      await hold(() => !find() || find().stop);
      return find() ? send(200, { id: f.id, stop: Boolean(find().stop), notice: find().stop }) : send(404, { error: 'gone' });
    }
    if (url.pathname === '/extend') return send(200, view(find()));
    if (url.pathname === '/release') {
      this.claims = this.claims.filter((c) => c.id !== f.id);
      this.step();
      return send(200, {});
    }
    return send(404, {});
  }
}

const services = [];
const lanes = [];
async function service(o) {
  const s = await new FakeService(o).start();
  services.push(s);
  return s;
}
function lane(base, extra = {}) {
  const freed = [];
  const l = new Lane({ name: 'test', base: () => base, needs: { gpu: 1, cpu: 1 }, work: 'test work', free: async (w) => { freed.push(w); }, ...extra });
  l.freed = freed;
  lanes.push(l);
  return l;
}

beforeEach(() => {
  Object.assign(T, saved, { idle: 60, retry: 10, lost: 150, probe: 500 });
  turnstile.enable();
});
afterEach(async () => {
  for (const k of ['TOKEN', 'URL', 'FINGERPRINT']) delete process.env[`DUNNETURNSTILE_${k}`];
  for (const l of lanes.splice(0)) { l.resume(); clearTimeout(l.idleTimer); l.lease = null; }
  for (const s of services.splice(0)) await s.stop();
});
after(() => turnstile.releaseAll());

test('without the service the work simply runs, and it is not looked for again at once', async () => {
  const s = await service();
  const url = s.url;
  await s.stop();
  const l = lane(url);
  assert.equal(await l.run(async () => 'done'), 'done');
  assert.equal(l.state().found, 'absent');
  const t0 = Date.now();
  await l.run(async () => {});
  assert.ok(Date.now() - t0 < 50);
});

test('something else on the port is not taken for the service', async () => {
  const web = http.createServer((q, r) => { r.end('<html>hello</html>'); });
  await new Promise((r) => { web.listen(0, '127.0.0.1', r); });
  const l = lane(`http://127.0.0.1:${web.address().port}`);
  assert.equal(await l.run(async () => 1), 1);
  assert.equal(l.state().found, 'absent');
  web.closeAllConnections();
  web.close();
});

test('calls close together share one claim; it is given back when idle, models out of memory first', async () => {
  const s = await service();
  const l = lane(s.url);
  for (let i = 0; i < 4; i++) await l.run(async () => { assert.equal(s.claims.length, 1); });
  assert.equal(s.count('/claim'), 1);
  assert.equal(s.log.find((x) => x.path === '/claim').f.heartbeat, '1');
  await until(() => s.claims.length === 0, 'release when idle');
  assert.deepEqual(l.freed, [false]);
});

test('waits in line, shows its place, and the caller\'s time limit does not run meanwhile', async () => {
  const s = await service();
  const other = s.other();
  const l = lane(s.url);
  const work = withCallTimeout(100, 'too slow', () => l.run(async () => 'mine'));
  await until(() => l.state().state === 'waiting', 'waiting');
  assert.match(l.hold().text, /^Waiting for a turn on this computer, 1st in line$/);
  assert.equal(l.hold().reason, 'Someone has the GPU.');
  await sleep(200);
  other.release();
  assert.equal(await work, 'mine');
  assert.ok(l.waited() >= 200);
});

test('a finished turn is extended when nobody waits, and given up to someone who does', async () => {
  const s = await service();
  const l = lane(s.url);
  await l.run(async () => {});
  l.lease.until = 0;
  await l.run(async () => {});
  assert.equal(s.count('/extend'), 1);
  assert.equal(s.count('/claim'), 1);

  const other = s.other();
  l.lease.until = 0;
  let ran = false;
  const next = l.run(async () => { ran = true; });
  await until(() => other.active(), 'the other one gets its turn');
  assert.deepEqual(l.freed, [true]);
  await sleep(50);
  assert.equal(ran, false);
  other.release();
  await next;
  assert.equal(s.count('/claim'), 2);
});

test('a turn never ends under a call that is still running', async () => {
  const s = await service();
  const l = lane(s.url);
  let finish;
  const long = l.run(() => new Promise((r) => { finish = r; }));
  await until(() => finish, 'started');
  const other = s.other();
  l.lease.until = 0;
  const next = l.run(async () => 'next');
  await sleep(100);
  assert.equal(other.active(), false);
  finish();
  await long;
  await until(() => other.active(), 'handed over between calls');
  other.release();
  assert.equal(await next, 'next');
});

test('the owner\'s stop is a pause: the call is given up, nothing fails, and it runs again after resume', async () => {
  const s = await service();
  const l = lane(s.url);
  let tries = 0;
  const work = l.run((signal) => {
    tries += 1;
    if (tries > 1) return Promise.resolve('finished');
    return new Promise((_, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted'))); });
  });
  await until(() => tries === 1, 'started');
  s.stopMine('I need the card');
  await until(() => s.claims.length === 0, 'released');
  assert.equal(l.state().state, 'paused');
  assert.equal(l.hold().reason, 'I need the card');
  const queued = l.run(async () => 'later');
  await sleep(150);
  assert.equal(tries, 1);
  assert.equal(s.count('/claim'), 1, 'does not ask again by itself');
  l.resume();
  assert.equal(await work, 'finished');
  assert.equal(await queued, 'later');
});

test('closing the app gives back a claim, and a place in line, and starts nothing more', async () => {
  const s = await service();
  const holder = lane(s.url);
  await holder.run(async () => {});
  await holder.quit();
  assert.equal(s.claims.length, 0);

  const other = s.other();
  const waiter = lane(s.url);
  let ran = false;
  waiter.run(async () => { ran = true; });
  await until(() => waiter.state().state === 'waiting', 'waiting');
  await waiter.quit();
  assert.deepEqual(s.claims.map((c) => c.id), [other.id]);
  other.release();
  await sleep(60);
  assert.equal(ran, false);
  assert.equal(s.claims.length, 0);
});

test('a failed call is the caller\'s error, and the claim is still given back', async () => {
  const s = await service();
  const l = lane(s.url);
  await assert.rejects(l.run(async () => { throw new Error('model broke'); }), /model broke/);
  await until(() => s.claims.length === 0, 'release after a failure');
});

test('a service that goes away while waiting does not hold the work up for ever', async () => {
  const s = await service();
  s.other();
  const l = lane(s.url);
  const work = l.run(async () => 'went on');
  await until(() => l.state().state === 'waiting', 'waiting');
  await s.stop();
  assert.equal(await work, 'went on');
});

test('a claim that can never be granted does not stop the work', async () => {
  const s = await service();
  s.refuse = 400;
  const l = lane(s.url);
  assert.equal(await l.run(async () => 'ok'), 'ok');
  assert.equal(l.state().refusal, 'that can never be granted', 'Settings can say why');
});

// Only a 400 ("it can never be granted as asked") lets the work go on without a turn. Every other
// refusal comes from a computer that is shared: going ahead would push into someone else's work.
for (const [status, error] of [[429, 'too many claims at once'], [500, 'something broke'], [403, 'not yours']]) {
  test(`a claim refused with ${status} waits; nothing runs without a turn`, { timeout: 10_000 }, async () => {
    Object.assign(T, { stopCheck: 5, askAgain: 40, lost: 60_000 });
    const s = await service();
    Object.assign(s, { refuse: status, refuseError: error });
    const l = lane(s.url);
    let ran = false;
    const work = l.run(async () => { ran = true; return s.claims.length; });
    await until(() => l.hold(), 'says that it waits');
    assert.equal(l.hold().state, 'waiting');
    assert.equal(l.hold().reason, error);
    await sleep(120);
    assert.equal(ran, false, 'nothing runs without a turn');
    assert.ok(s.count('/claim') > 1, 'asks again');
    s.refuse = null;
    assert.equal(await work, 1, 'goes on by itself, under a claim');
    assert.equal(l.hold(), null);
  });
}

test('a refused claim can be cancelled while it waits to ask again', { timeout: 10_000 }, async () => {
  Object.assign(T, { stopCheck: 5, askAgain: 60_000 });
  const s = await service();
  s.refuse = 429;
  const l = lane(s.url);
  let stop;
  const work = turnstile.stoppable((give) => { stop = give; return l.run(async () => assert.fail('must not run')); });
  await until(() => l.hold(), 'waiting');
  stop();
  await assert.rejects(work, { code: 'STOPPED_WAITING' });
  await until(() => l.waiting === null, 'the wait ends');
});

test('a key that another device uses is changed, and the work gets its turn', { timeout: 10_000 }, async () => {
  const s = await service();
  s.keyTaken = true;
  assert.equal(await lane(s.url).run(async () => s.claims.length), 1);
  const keys = s.log.filter((x) => x.path === '/claim').map((x) => x.f.key);
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
});

test('a claim in line that turns out to be another device\'s is dropped and asked for again', { timeout: 10_000 }, async () => {
  const s = await service();
  const them = s.other();
  s.notYours = '/wait';
  const l = lane(s.url);
  const work = l.run(async () => s.claims.length);
  await until(() => s.count('/claim') === 2, 'claims again');
  them.release();
  assert.equal(await work, 1);
});

test('too many wrong tries during a turn: the call ends, the next one waits', { timeout: 10_000 }, async () => {
  Object.assign(T, { stopCheck: 5, askAgain: 40, tooMany: 40, poll: 200 });
  const s = await service();
  const l = lane(s.url);
  assert.equal(await l.run(async () => {
    s.tooMany = true;
    s.step();
    await until(() => l.known.why === 'too_many');
    return 'whole';
  }), 'whole');
  let ran = false;
  const next = l.run(async () => { ran = true; });
  await until(() => l.hold());
  await sleep(200); // longer than `lost`: refused is not the same as gone
  assert.equal(ran, false);
  s.tooMany = false;
  await next;
  assert.equal(ran, true);
});

test('always optional: switched off, nothing is asked and the work runs at once', async () => {
  const s = await service();
  s.other(); // someone has the computer
  process.env.DUNNELENS_TURNSTILE = 'off';
  try {
    assert.equal(await lane(s.url).run(async () => 'ran'), 'ran');
  } finally {
    delete process.env.DUNNELENS_TURNSTILE;
  }
  const settingsService = require('../services/settings/settingsService');
  const { get } = settingsService;
  settingsService.get = () => ({ turnstile: { enabled: false } });
  try {
    assert.equal(await lane(s.url).run(async () => 'ran'), 'ran');
  } finally {
    settingsService.get = get;
  }
  assert.equal(s.log.length, 0, 'not one request');
});

test('a missing token stops the work until there is one; a token goes only to its own address', { timeout: 10_000 }, async () => {
  Object.assign(T, { stopCheck: 5, askAgain: 40 });
  const s = await service({ token: 'sk-test-0000' });
  const l = lane(s.url);
  let ran = false;
  const work = l.run(async () => { ran = true; return s.claims.length; });
  await until(() => l.hold());
  assert.equal(l.state().found, 'needs_token');
  assert.equal(l.state().state, 'needs_token');
  assert.match(l.hold().text, /^Stopped: .* asks for a code$/);
  assert.equal(l.hold().why, 'code');
  process.env.DUNNETURNSTILE_TOKEN = 'sk-test-0000';
  process.env.DUNNETURNSTILE_URL = 'http://192.0.2.1:7790';
  assert.equal(tokenFor(s.url), null);
  await new Promise((r) => { setTimeout(r, 120); });
  assert.equal(ran, false, 'nothing runs without a turn');
  assert.equal(s.count('/claim'), 0);
  assert.ok(l.waited() >= 100, 'the time counts as waiting');
  process.env.DUNNETURNSTILE_URL = s.url;
  assert.equal(await work, 1, 'it goes on by itself, under a claim');
  assert.equal(l.hold(), null);
  delete process.env.DUNNETURNSTILE_TOKEN;
  delete process.env.DUNNETURNSTILE_URL;
});

test('without a token: work can be cancelled, and goes on when the service leaves', { timeout: 10_000 }, async () => {
  Object.assign(T, { stopCheck: 5, askAgain: 40 });
  const s = await service({ token: 'sk-test-0000' });
  const l = lane(s.url);
  let stop;
  let ran = false;
  const cancelled = turnstile.stoppable((give) => { stop = give; return l.run(async () => { ran = true; }); });
  await until(() => l.hold());
  stop();
  await assert.rejects(cancelled, { code: 'STOPPED_WAITING' });
  await until(() => l.hold() === null);
  assert.equal(ran, false);
  const work = l.run(async () => 'ok');
  await until(() => l.hold());
  await s.stop();
  assert.equal(await work, 'ok');
});

test('a token that is changed during a turn: the call ends, the next one waits', { timeout: 10_000 }, async () => {
  Object.assign(T, { stopCheck: 5, askAgain: 40 });
  const s = await service();
  const l = lane(s.url);
  assert.equal(await l.run(async () => {
    s.token = 'sk-test-0001';
    s.step();
    await until(() => l.known.state === 'needs_token');
    return 'whole';
  }), 'whole');
  let ran = false;
  const next = l.run(async () => { ran = true; });
  await until(() => l.hold());
  assert.equal(ran, false);
  assert.deepEqual(l.freed, [true], 'models out of memory');
  s.token = null;
  await next;
  assert.equal(ran, true);
});

test('started under a claim there already, it makes no second one', async () => {
  const s = await service();
  process.env.DUNNETURNSTILE_CLAIMS = `${s.url}#abc#gpus=1`;
  await lane(s.url).run(async () => {});
  assert.equal(s.log.length, 0);
  delete process.env.DUNNETURNSTILE_CLAIMS;
});

test('something the user waits for asks for a short turn', async () => {
  const s = await service();
  const minutes = async (wrap) => {
    await wrap(() => lane(s.url).run(async () => {}));
    s.claims = [];
    return s.log.filter((x) => x.path === '/claim').at(-1).f.minutes;
  };
  assert.equal(await minutes((f) => f()), '5');
  assert.equal(await minutes((f) => turnstile.quickly(f)), '2');
  assert.equal(await minutes((f) => turnstile.quickly(() => turnstile.atLength(f))), '5');
});

test('only computers nearby are asked without an address in Settings', () => {
  for (const h of ['localhost', '127.0.0.1', '192.168.1.20', '192.168.1.4', '172.20.0.2', 'studio', 'studio.local', '[fd00::1]']) assert.equal(isNearby(h), true, h);
  for (const h of ['api.example.com', '8.8.8.8', '172.40.0.1', '10.example.com']) assert.equal(isNearby(h), false, h);
  for (const h of ['100.64.0.1', '100.127.9.9', '[fe80::1]']) assert.equal(isNearby(h), true, h);
  for (const h of ['100.63.0.1', '100.128.0.1']) assert.equal(isNearby(h), false, h);
  assert.equal(modelServiceUrl('http://192.168.1.20:11434', {}), 'https://192.168.1.20:7790', 'another computer: https');
  assert.equal(modelServiceUrl('http://localhost:11434', {}), 'http://localhost:7790', 'this computer: http');
  assert.equal(modelServiceUrl('https://api.example.com/v1', {}), null);
  assert.equal(modelServiceUrl('http://x', { modelUrl: 'http://192.168.1.20:7790' }), 'https://192.168.1.20:7790', 'an address saved before 0.2');
  assert.equal(turnstile.serviceOrigin('http://134744072:7790'), null, 'a number without a dot is a public address');
});

/** What `pair()` saves in the settings, given here as the environment does. */
function keep(url, token, fingerprint) {
  Object.assign(process.env, { DUNNETURNSTILE_URL: url, DUNNETURNSTILE_TOKEN: token, DUNNETURNSTILE_FINGERPRINT: fingerprint.toString('hex') });
}

test('a code is checked against the certificate as the guide says', () => {
  const print = Buffer.from('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'hex');
  assert.equal(link.codeCheck('123456', print), '869200');
  assert.equal(link.codeFits('123456869200', print), true);
  assert.equal(link.codeFits('123456869201', print), false);
  assert.equal(link.parseFingerprint('zz'), null);
});

test('another computer: asked over https, nothing runs without a code, and with it the work goes on by itself', { timeout: 10_000 }, async () => {
  Object.assign(T, { stopCheck: 5, askAgain: 40 });
  const s = await service({ tls: true, token: 'sk-test-0000-nobody-has-this' });
  const l = lane(s.url);
  let ran = false;
  const work = l.run(async () => { ran = true; return 'done'; });
  await until(() => l.hold());
  assert.equal(l.hold().why, 'code');
  await sleep(100);
  assert.equal(ran, false, 'nothing runs without a turn');
  assert.equal(s.count('/claim'), 0);

  await assert.rejects(pairAt(s.url, '1234'), { kind: 'shape' });
  await assert.rejects(pairAt(s.url, s.newCode().replace(/^123456/, '654321')), { kind: 'misfit' });
  assert.equal(s.count('/pair'), 0, 'a code that does not fit the certificate is never sent');
  await assert.rejects(pairAt(s.url, `654321${link.codeCheck('654321', s.fingerprint)}`), { kind: 'wrong' });
  assert.equal(ran, false);

  const device = await pairAt(s.url, ' 1234 5686 '.slice(0, 5) + s.code.slice(4, 8) + ' ' + s.code.slice(8)); // as people type it
  assert.deepEqual([device.token, device.url, device.server, device.fingerprint], ['sk-test-0000-device', s.url, 'TOWER', s.fingerprint.toString('hex')]);
  const sent = s.log.filter((x) => x.path === '/pair').at(-1);
  assert.match(sent.f.name, /^DunneLens on ./);
  assert.ok(s.log.every((x) => !x.token), 'no token was sent so far');
  await assert.rejects(pairAt(s.url, `123456${link.codeCheck('123456', s.fingerprint)}`), { kind: 'ended' }, 'a code works once');

  keep(device.url, device.token, s.fingerprint);
  assert.equal(await work, 'done', 'it goes on by itself, under a claim');
  assert.equal(s.count('/claim'), 1);
  assert.equal(s.log.find((x) => x.path === '/claim').token, 'sk-test-0000-device');
  assert.equal(l.hold(), null);
});

test('the refusals of a code have their own words', async () => {
  const s = await service({ tls: true });
  for (const [status, kind] of [[409, 'full'], [429, 'too_many'], [500, 'other']]) {
    s.pairAnswer = status;
    await assert.rejects(pairAt(s.url, s.newCode()), { code: 'PAIR_REFUSED', kind });
  }
  await assert.rejects(pairAt(null, '123456123456'), { kind: 'not_home' });
  await assert.rejects(pairAt('http://127.0.0.1:7790', '123456123456'), { kind: 'here' });
  const url = s.url;
  await s.stop();
  await assert.rejects(pairAt(url, '123456123456'), { kind: 'no_answer' });
});

test('a computer that shows another certificate gets nothing: neither a code nor the token', { timeout: 10_000 }, async () => {
  Object.assign(T, { stopCheck: 5, askAgain: 40 });
  const first = await service({ tls: true });
  const between = await service({ tls: true }); // answers in the first one's place
  await assert.rejects(pairAt(between.url, first.newCode()), { kind: 'misfit' });
  keep(between.url, 'sk-test-0000-device', first.fingerprint);
  const l = lane(between.url);
  let ran = false;
  let stop;
  const work = turnstile.stoppable((give) => { stop = give; return l.run(async () => { ran = true; }); });
  await until(() => l.hold());
  assert.equal(l.hold().why, 'certificate');
  assert.match(l.hold().text, /shows another certificate$/);
  await sleep(100);
  assert.equal(ran, false);
  assert.equal(between.log.length, 0, 'no request reached it at all');
  stop();
  await assert.rejects(work, { code: 'STOPPED_WAITING' });
});

test('a certificate that changes during a turn: the call ends, the next one waits', { timeout: 10_000 }, async () => {
  Object.assign(T, { stopCheck: 5, askAgain: 40, poll: 300 }); // the check is made at the next heartbeat
  const s = await service({ tls: true, token: 'sk-test-0000-device' });
  keep(s.url, 'sk-test-0000-device', s.fingerprint);
  const l = lane(s.url);
  assert.equal(await l.run(async () => {
    process.env.DUNNETURNSTILE_FINGERPRINT = 'ab'.repeat(32); // as if the computer now showed another one
    s.step();
    await until(() => l.known.why === 'certificate');
    return 'whole';
  }), 'whole');
  const before = s.log.length;
  let ran = false;
  const next = l.run(async () => { ran = true; });
  await until(() => l.hold());
  assert.equal(ran, false);
  assert.deepEqual(l.freed, [true], 'models out of memory');
  assert.equal(s.log.length, before, 'nothing more was sent');
  keep(s.url, 'sk-test-0000-device', s.fingerprint);
  await next;
  assert.equal(ran, true);
});

test('another computer is never asked over plain http; one from before 0.2 stops the work and gets no token', { timeout: 10_000 }, async () => {
  Object.assign(T, { stopCheck: 5, askAgain: 40 });
  await assert.rejects(link.request('http://10.255.255.1:7790', { path: '/status', token: 'sk-test-0000', ms: 5000 }), { code: 'PLAIN_HTTP' });
  const old = await service({ token: 'sk-test-0000-old' }); // plain http, as before 0.2
  const base = old.url.replace('http:', 'https:');
  keep(base, 'sk-test-0000-old', Buffer.alloc(32, 1));
  const l = lane(base);
  let ran = false;
  let stop;
  const work = turnstile.stoppable((give) => { stop = give; return l.run(async () => { ran = true; }); });
  await until(() => l.hold());
  assert.equal(l.hold().why, 'outdated');
  await sleep(100);
  assert.equal(ran, false);
  assert.ok(old.log.length > 0 && old.log.every((x) => x.path === '/status' && !x.token), 'only asked whether it is there, without the token');
  await assert.rejects(pairAt(base, '123456123456'), { kind: 'outdated' });
  assert.ok(old.log.every((x) => x.path === '/status'), 'and the code was not sent');
  stop();
  await assert.rejects(work, { code: 'STOPPED_WAITING' });
});

test('too many wrong tries: the work stands still, and is asked again later', { timeout: 10_000 }, async () => {
  Object.assign(T, { stopCheck: 5, askAgain: 40, tooMany: 40 });
  const s = await service({ tls: true });
  s.tooMany = true;
  const l = lane(s.url);
  const work = l.run(async () => 'ok');
  await until(() => l.hold());
  assert.equal(l.hold().why, 'too_many');
  s.tooMany = false;
  assert.equal(await work, 'ok');
});

test('time waiting for a turn is not counted by a stopwatch', async () => {
  const real = turnstile.stopwatch();
  await sleep(30);
  assert.ok(real() >= 25);
});

test('work that is cancelled leaves the line, and others keep their place in it', async () => {
  const s = await service();
  const them = s.other();
  const l = lane(s.url);
  let stop;
  const cancelled = turnstile.stoppable((give) => { stop = give; return l.run(async () => 'ran'); });
  const other = l.run(async () => 'ran');
  await until(() => l.waiting, 'in line');
  stop();
  await assert.rejects(cancelled, /cancelled while waiting/);
  assert.match(l.hold().text, /^Waiting for a turn on this computer/);
  them.release();
  assert.equal(await other, 'ran');
});

test('when everyone has given up, the place in line goes too', async () => {
  const s = await service();
  const them = s.other();
  const l = lane(s.url);
  let stop;
  const cancelled = turnstile.stoppable((give) => { stop = give; return l.run(async () => assert.fail('must not run')); });
  await until(() => l.waiting, 'in line');
  stop();
  await assert.rejects(cancelled, /cancelled/);
  assert.equal(l.hold(), null);
  them.release(); // wakes the long poll with a grant nobody wants
  await until(() => s.claims.length === 0, 'given back');
  assert.equal(await l.run(async () => 'later'), 'later');
});

test('a cancel while paused does not wait for resume', async () => {
  const s = await service();
  const l = lane(s.url);
  await l.run(async () => {});
  l._pause('game night');
  assert.equal(l.hold().state, 'paused');
  let stop;
  const p = turnstile.stoppable((give) => { stop = give; return l.run(async () => 'ran'); });
  await sleep(20);
  stop();
  await assert.rejects(p, /cancelled/);
  l.resume();
  assert.equal(await l.run(async () => 'ran'), 'ran');
});

test('it names the computer as the service does, and Settings may ask again and again', async () => {
  const s = await service();
  s.name = 'STUDIO.local';
  const l = lane(s.url);
  assert.equal(l.place(), 'this computer');
  const lines = [];
  const { log } = console;
  console.log = (line) => lines.push(line);
  try {
    await l.check();
    await l.check();
  } finally {
    console.log = log;
  }
  assert.equal(l.place(), 'STUDIO');
  assert.equal(s.count('/status'), 2);
  assert.equal(lines.length, 1, 'said once in the log');
});
