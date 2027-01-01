'use strict';

/**
 * Takes turns with other programs through DunneTurnstile (github.com/aacloudguy/dunneturnstile),
 * when it is there. Without it everything runs as if this file did not exist.
 *
 * There are two lanes, because there are two computers with their own service:
 *   model    the computer the language model runs on, for requests to a local model
 *   reading  this computer, for the sidecar's models (search, source check, OCR, read aloud)
 * When the model runs on this computer too, both use the reading lane: one card, one claim.
 *
 * A claim is kept for a turn of a few minutes and covers every call made in it. When the turn is
 * over it is extended if nobody waits, else given back and asked for again at the end of the
 * line. It is also given back after a few seconds without a call. So a claim is only ever given
 * back between two calls, and never held while DunneLens waits for the other lane for long.
 *
 * When the owner stops DunneLens there, that is a pause, not an error: calls wait until resume()
 * is called for the user. (As an error it would have made features fall back to poorer results.)
 *
 * Another computer is asked over https only, and its certificate is checked before anything is
 * sent (turnstileLink.js; DunneTurnstile 0.2 and later). It knows DunneLens by a token of its own,
 * which DunneLens gets for a 12-digit code that the owner makes there (pair()).
 *
 * A service that does not let DunneLens in stops the work as well (user decision 2026-12-27):
 * going on without a turn would push into someone else's. That is a service that asks for a code,
 * one that shows another certificate than the one kept with the token, and one from before 0.2.
 * The work goes on by itself once a code is entered, turns are switched off, or the service lets
 * it in. (The state is still called `needs_token`; `why` says which of these it is.)
 *
 * Off until enable(), which only the running app calls: tests and tools never make claims.
 */

const { AsyncLocalStorage } = require('async_hooks');
const crypto = require('crypto');
const os = require('os');
const { offTheClock } = require('./modelCallQueue');
const link = require('./turnstileLink');

const PORT = 7790;
const DEFAULT_MINUTES = 5;
const QUICK_MINUTES = 2;

/** Times, in ms; tests shorten them. */
const T = {
  probe: 1500, // how long the service may take to say it is there
  absent: 5 * 60_000, // how long "not there" is believed
  request: 10_000,
  poll: 50_000, // long polls: the service answers at once when something changes
  retry: 2000,
  lost: 60_000, // unreachable this long: carry on without it
  idle: 10_000,
  askAgain: 30_000, // not let in: how often to try whether that is still so
  tooMany: 60_000, // after too many wrong tokens or codes from this address
  stopCheck: 500,
};

class StoppedWaiting extends Error {
  constructor() {
    super('cancelled while waiting for a turn');
    this.code = 'STOPPED_WAITING';
  }
}

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** Set while something the user is waiting for runs: such a claim is short, so it can slip in sooner. */
const quickWork = new AsyncLocalStorage();
/** An AbortSignal while work runs that can be cancelled: a call still waiting for a turn then gives up. */
const stopSignal = new AsyncLocalStorage();

let enabled = false;
let onChange = () => {}; // a wait or a pause began, moved up the line or ended
const lanes = {};
const newKey = () => `dunnelens-${crypto.randomBytes(2).toString('hex')}`;

function settings() {
  try {
    return require('../settings/settingsService').get()?.turnstile || {};
  } catch {
    return {};
  }
}

const isOn = () => enabled && process.env.DUNNELENS_TURNSTILE !== 'off' && settings().enabled !== false;

function turnMinutes() {
  const m = Number(settings().minutes);
  return Number.isFinite(m) && m >= 1 ? Math.min(60, m) : DEFAULT_MINUTES;
}

const origin = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/**
 * Names and addresses of a home or office network, where DunneTurnstile answers: no other is ever
 * asked. (Give it a parsed URL's hostname: "134744072" has no dot, but is a public address.)
 */
function isNearby(host) {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '::1' || h.endsWith('.local') || !/[.:]/.test(h)
    || /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)\d/.test(h)
    || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h);
}

/**
 * The address a service is asked at, or null for one outside the home network: http for this
 * computer, https for every other, whatever was typed (an address saved before DunneTurnstile 0.2
 * says http). Port 7790 unless another is given.
 */
function serviceOrigin(address) {
  try {
    const url = new URL(String(address).trim());
    if (!/^https?:$/.test(url.protocol) || !isNearby(url.hostname)) return null;
    const scheme = link.isLoopback(url.hostname) ? url.protocol : 'https:';
    return `${scheme}//${url.hostname}:${url.port || PORT}`;
  } catch {
    return null;
  }
}

/** The service on the model's computer: the address given in Settings, else port 7790 there. */
function modelServiceUrl(modelUrl, saved = settings()) {
  if (saved.modelUrl) return serviceOrigin(saved.modelUrl);
  try {
    return serviceOrigin(`http://${new URL(modelUrl).hostname}`);
  } catch {
    return null;
  }
}

/**
 * What DunneLens is known by at an address: { token, pin }, or null. The token it got there for a
 * code, else the one the environment gives for that address. For another computer a token counts
 * only with the fingerprint of the certificate it was given under (pin), and is sent only after
 * the computer has shown that certificate again.
 */
function deviceFor(base) {
  const pinned = (token, url, fingerprint) => {
    if (!token || origin(url) !== base) return null;
    const pin = link.parseFingerprint(fingerprint);
    return pin || base.startsWith('http://') ? { token, pin } : null;
  };
  const { token, tokenUrl, tokenFingerprint } = settings();
  return pinned(token, tokenUrl, tokenFingerprint)
    || pinned(process.env.DUNNETURNSTILE_TOKEN, process.env.DUNNETURNSTILE_URL, process.env.DUNNETURNSTILE_FINGERPRINT);
}

const tokenFor = (base) => deviceFor(base)?.token || null;

/** Text from a service or from another program, to show: without control characters. */
const words = (v) => String(v || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim();

const certificateChanged = () => Object.assign(new Error('the computer shows another certificate than the one kept with its token'), { code: 'CERT_CHANGED' });

/** DunneLens itself was started under a claim there ("dunneturnstile run"): a second one would wait for the first. */
const alreadyClaimed = (base) => (process.env.DUNNETURNSTILE_CLAIMS || '').split(/\s+/).some((c) => c.startsWith(`${base}#`));

class Lane {
  /**
   * @param {object} o
   * @param {string} o.name
   * @param {() => string|null} o.base the service's address now
   * @param {object} o.needs form fields of the claim: cpu, ram, gpu
   * @param {string} o.work what the owner reads; never a book's title
   * @param {(othersWait: boolean) => Promise<void>} o.free takes the models out of memory
   */
  constructor(o) {
    Object.assign(this, o);
    this.key = newKey();
    this.lease = null; // { id, base, until, minutes, stopped, abort }
    this.inUse = 0;
    this.wanted = 0; // callers waiting; at 0 the place in line is given up
    this.gate = Promise.resolve(); // one caller at a time asks for, ends or extends a claim
    // { base, state: 'present'|'absent'|'needs_token', at, server: its computer's name,
    //   why: for needs_token, 'code'|'too_many'|'certificate'|'outdated',
    //   refusal: for absent, why the service there can never grant a claim }
    this.known = null;
    this.waiting = null; // what the page shows: { since, position, reason }
    this.inLine = null; // { id, base } of a claim that waits
    this.tokenAskedAt = null; // since when work stands still for want of a token
    this.pausedBy = null; // the owner's reason
    this.pausedAt = null;
    this.resumed = null; // { promise, resolve } while paused
    this.waitedMs = 0;
    this.enteringSince = null;
    this.idleTimer = null;
    this.drained = [];
  }

  /**
   * Runs fn(signal) during a turn. The signal aborts when the owner stops DunneLens; a call that
   * fails because of that is made again after resume().
   */
  async run(fn) {
    if (!isOn() && !this.lease) return fn(undefined);
    for (;;) {
      const lease = await this._enter(Boolean(quickWork.getStore()));
      if (!lease) return fn(undefined);
      try {
        return await fn(lease.abort.signal);
      } catch (err) {
        if (!lease.abort.signal.aborted) throw err;
      } finally {
        this._leave();
      }
    }
  }

  /** Waits for a turn and counts the caller in. Null: no service, go ahead. */
  _enter(quick) {
    clearTimeout(this.idleTimer);
    const signal = stopSignal.getStore();
    if (signal?.aborted) throw new StoppedWaiting();
    let left = false;
    this.wanted += 1;
    const mine = this.gate.then(async () => {
      if (left) return null;
      this.enteringSince = Date.now();
      try {
        const lease = await this._turn(quick);
        if (left) {
          if (lease && this.inUse === 0) this._releaseWhenIdle();
          return null;
        }
        if (lease) this.inUse += 1;
        return lease;
      } finally {
        if (!left) this.wanted -= 1;
        this.waitedMs += Date.now() - this.enteringSince;
        this.enteringSince = null;
      }
    });
    this.gate = mine.then(() => {}, () => {});
    if (!signal) return offTheClock(mine);
    let leave;
    const stopped = new Promise((_, reject) => {
      leave = () => {
        left = true;
        this.wanted -= 1;
        reject(new StoppedWaiting());
      };
      signal.addEventListener('abort', leave, { once: true });
    });
    return offTheClock(Promise.race([mine, stopped])).finally(() => signal.removeEventListener('abort', leave));
  }

  /** Time spent waiting for turns so far, the present wait included. */
  waited() {
    return this.waitedMs + (this.enteringSince === null ? 0 : Date.now() - this.enteringSince);
  }

  _leave() {
    this.inUse -= 1;
    if (this.inUse > 0) return;
    for (const go of this.drained.splice(0)) go();
    if (this.lease?.stopped) this._exclusive(() => this._release(true));
    else this._releaseWhenIdle();
  }

  _releaseWhenIdle() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this._exclusive(async () => {
      if (this.inUse === 0) await this._release(await this._othersWait());
    }), T.idle);
    this.idleTimer.unref();
  }

  _exclusive(fn) {
    this.gate = this.gate.then(fn).catch((err) => console.warn(`[Turnstile] ${this.name}: ${err.message}`));
    return this.gate;
  }

  _whenDrained() {
    return this.inUse === 0 ? Promise.resolve() : new Promise((r) => { this.drained.push(r); });
  }

  /** The claim to work under, or null when there is no service to ask. */
  async _turn(quick) {
    for (;;) {
      if (this.wanted === 0) return null; // everyone who asked has given up
      if (this.pausedBy !== null) {
        await this._whenDrained();
        await this._release(true);
        await this.resumed.promise;
      }
      const base = isOn() ? this.base() : null;
      if (this.lease && this.lease.base !== base) { // switched off, or another computer now
        await this._whenDrained();
        await this._release(false);
      }
      if (!base || alreadyClaimed(base)) return null;
      const { lease } = this;
      if (lease && Date.now() < lease.until) return lease;
      if (lease) {
        await this._whenDrained();
        if (this.lease !== lease || lease.stopped) continue;
        if (!(await this._othersWait()) && await this._extend(lease, turnMinutes())) return lease;
        await this._release(true);
        continue;
      }
      const found = await this._look(base);
      if (found === 'needs_token') {
        await this._awaitToken(base);
        continue;
      }
      if (found !== 'present') return null;
      const got = await this._claim(base, quick ? Math.min(QUICK_MINUTES, turnMinutes()) : turnMinutes());
      if (got !== 'again') return got;
    }
  }

  /** Stands still until the service lets DunneLens in, or something else changes: _turn then looks again. */
  async _awaitToken(base) {
    this.tokenAskedAt ??= Date.now();
    onChange();
    let asked = Date.now();
    try {
      // forget(), when the settings change, clears `known`.
      while (this.wanted > 0 && this.pausedBy === null && isOn() && this.base() === base && this.known?.state === 'needs_token') {
        await sleep(T.stopCheck);
        if (Date.now() - asked < (this.known.why === 'too_many' ? Math.max(T.askAgain, T.tooMany) : T.askAgain)) continue;
        await this._look(base, { again: true });
        asked = Date.now();
      }
    } finally {
      this.tokenAskedAt = null;
      onChange();
    }
  }

  /**
   * One request to the service. Throws when it can't be reached, and with code CERT_CHANGED when
   * it shows another certificate than the one kept with the token: nothing was sent then.
   * Without a token any certificate will do, since nothing of the user's is sent.
   */
  _ask(base, path, fields, { ms = T.request, method = 'POST' } = {}) {
    const device = deviceFor(base);
    return link.request(base, {
      method,
      path,
      fields,
      ms,
      token: device?.token,
      check: (shown) => {
        if (device?.pin && !shown.equals(device.pin)) throw certificateChanged();
      },
    });
  }

  _notLetIn(base, why) {
    this.known = { base, state: 'needs_token', why, at: Date.now(), server: this.known?.base === base ? this.known.server : null };
  }

  /** Whether the service is there: 'present', 'absent' or 'needs_token'. */
  async _look(base, { again = false } = {}) {
    const { known } = this;
    if (!again && known && known.base === base && (known.state === 'present' || Date.now() - known.at < T.absent)) return known.state;
    let state = 'absent';
    let server = null;
    let why = null;
    try {
      const { status, body } = await this._ask(base, '/status', null, { ms: T.probe, method: 'GET' });
      if (status === 200 && Array.isArray(body.claims) && 'cores' in body) {
        state = 'present';
        server = words(body.server).replace(/\.local$/i, '').slice(0, 60) || null;
      }
      else if (status === 401 && /DUNNETURNSTILE/i.test(String(body.error || ''))) why = 'code';
      else if (status === 429 && typeof body.error === 'string') why = 'too_many';
    } catch (err) {
      if (err.code === 'CERT_CHANGED') why = 'certificate';
      // No TLS there, but plain http answers: a DunneTurnstile from before 0.2, which must be updated.
      else if (err.noTls && await link.answersAsOldVersion(base, T.probe)) why = 'outdated';
      // else nothing answers there
    }
    if (why) state = 'needs_token';
    if (state !== 'absent' && !(known?.base === base && known.state === state && known.why === why)) {
      console.log(`[Turnstile] ${this.name}: DunneTurnstile found at ${base}${why ? `, but it does not let DunneLens in (${why}); waiting` : ''}.`);
    }
    this.known = { base, state, why, at: Date.now(), server: server || (why && known?.base === base ? known.server : null) };
    return state;
  }

  /** Waits in line. Returns the claim, null to go on without the service, or 'again'. */
  async _claim(base, minutes) {
    let unreachableSince = null;
    let id = null;
    let seen = 0;
    try {
      for (;;) {
        // Paused by the owner, given up by everyone, switched off or pointed elsewhere while waiting.
        if (this.wanted === 0 || this.pausedBy !== null || !isOn() || this.base() !== base) {
          if (id) await this._giveBack(base, id);
          return 'again';
        }
        let answer;
        try {
          answer = id
            ? await this._ask(base, '/wait', { id, seen, timeout: Math.ceil(T.poll / 1000) }, { ms: T.poll + T.request, method: 'GET' })
            : await this._ask(base, '/claim', { key: `${this.key}-${this.name}`, work: this.work, details: 'Nothing is lost if this is stopped: DunneLens pauses and goes on when its user says so.', minutes, heartbeat: 1, ...this.needs });
          unreachableSince = null;
        } catch (err) {
          if (err.code === 'CERT_CHANGED') {
            this._notLetIn(base, 'certificate');
            return 'again';
          }
          unreachableSince ??= Date.now();
          if (Date.now() - unreachableSince >= T.lost) return this._lost(base);
          await sleep(T.retry);
          continue;
        }
        const { status, body } = answer;
        if (status === 200 && body.state === 'active') {
          if (this.pausedBy !== null) { // closing, or stopped, while the answer was on its way
            await this._giveBack(base, body.id);
            return 'again';
          }
          const lease = { id: body.id, base, minutes, until: Date.now() + minutes * 60_000, stopped: false, abort: new AbortController(), seen: body.notices || 0 };
          this.lease = lease;
          this._listen(lease);
          return lease;
        }
        if (status === 200) {
          id = body.id;
          this.inLine = { id, base };
          seen = body.notices || 0;
          const before = this.waiting;
          this.waiting = {
            since: before?.since || Date.now(),
            position: body.position || null,
            reason: words(body.message).replace(/^WAITING: do not start yet\.\s*/, '').slice(0, 200),
          };
          if (before?.position !== this.waiting.position) onChange();
        } else if (status === 409 && body.existing_id && !id) {
          // Ours, from a claim whose answer never arrived: the key belongs to this process alone.
          id = body.existing_id;
        } else if (status === 404 && id) {
          id = null; // it expired in line (asleep, for example), or the owner took it out
          if (body.by_owner) this._pause(words(body.error));
        } else if (status === 403 && id) {
          id = null; // not ours: ask for one of our own
          this.inLine = null;
        } else if (status === 409 && !body.existing_id) {
          this.key = newKey(); // another device has a claim under that key
        } else if (status === 503) {
          await sleep(T.retry);
        } else if (status === 401) { // the owner removed this device there
          this._notLetIn(base, 'code');
          return 'again';
        } else if (status === 400) {
          // It can never grant this. The work is the user's: go on without, and say so in Settings.
          const refusal = words(body.error).slice(0, 200) || 'it can never be granted';
          console.warn(`[Turnstile] ${this.name}: no turn at ${base} (${refusal}); working without turns.`);
          this.known = { base, state: 'absent', at: Date.now(), refusal };
          return null;
        } else {
          // Refused for now (429: too many claims or wrong tries). The computer is shared, so
          // nothing starts there without a turn: stand still, say why, and ask again.
          await this._refusedForNow(base, words(body.error).slice(0, 200) || `it answered HTTP ${status}`);
        }
      }
    } finally {
      const waited = this.waiting !== null;
      this.waiting = null;
      this.inLine = null;
      if (waited) onChange();
    }
  }

  /** Stands still for a while before a claim is asked for again, or until nobody wants it any more. */
  async _refusedForNow(base, reason) {
    const before = this.waiting;
    this.waiting = { since: before?.since || Date.now(), position: null, reason };
    if (before?.reason !== reason || before.position !== null) onChange();
    const end = Date.now() + T.askAgain;
    while (Date.now() < end && this.wanted > 0 && this.pausedBy === null && isOn() && this.base() === base) {
      await sleep(Math.min(T.stopCheck, T.askAgain));
    }
  }

  /** Keeps the claim alive, and hears it when the owner wants it back. */
  async _listen(lease) {
    let failedSince = null;
    while (this.lease === lease) {
      try {
        const { status, body } = await this._ask(lease.base, '/beat', { id: lease.id, seen: lease.seen, timeout: Math.ceil(T.poll / 1000) }, { ms: T.poll + T.request });
        if (this.lease !== lease) return;
        failedSince = null;
        if ((status === 404 && !body.by_owner) || status === 403) { // expired while this computer slept, or not ours
          this.lease = null;
          return;
        }
        if (status === 401) { // the owner removed this device: the call at work ends, the next one waits for a code
          this._shutOut(lease, 'code');
          return;
        }
        if (status === 429) { // too many wrong tries from this address: refused is not the same as gone
          this._shutOut(lease, 'too_many');
          return;
        }
        if (body.stop || status === 404) {
          lease.stopped = true;
          this._pause(words(body.notice || body.error));
          lease.abort.abort();
          if (this.inUse === 0) this._exclusive(() => this._release(true));
          return;
        }
        if (status !== 200) throw new Error(`HTTP ${status}`);
        lease.seen = body.notices || lease.seen;
        // One long call (OCR of a whole book) runs past the turn: keep the forecast for others true.
        if (this.inUse > 0 && Date.now() > lease.until) await this._extend(lease, 2, { keepTurn: true });
      } catch (err) {
        if (this.lease !== lease) return;
        if (err.code === 'CERT_CHANGED') {
          this._shutOut(lease, 'certificate');
          return;
        }
        failedSince ??= Date.now();
        if (Date.now() - failedSince >= T.lost) {
          this.lease = null;
          this._lost(lease.base);
          return;
        }
        await sleep(T.retry);
      }
    }
  }

  /** No longer let in during a turn: the call at work may end, then the claim goes and the next call waits. */
  _shutOut(lease, why) {
    this._notLetIn(lease.base, why);
    // The claim ends by itself without heartbeats; the models must be gone by then.
    this._exclusive(async () => {
      await this._whenDrained();
      if (this.lease === lease) await this._release(true);
    });
  }

  _lost(base) {
    console.warn(`[Turnstile] ${this.name}: ${base} stopped answering; working without turns.`);
    this.known = { base, state: 'absent', at: Date.now() };
    return null;
  }

  async _othersWait() {
    const { lease } = this;
    if (!lease) return false;
    try {
      const { body } = await this._ask(lease.base, '/status', null, { method: 'GET' });
      return (body.claims || []).some((c) => c.state === 'waiting' && c.id !== lease.id);
    } catch {
      return false;
    }
  }

  async _extend(lease, minutes, { keepTurn = false } = {}) {
    try {
      const { status } = await this._ask(lease.base, '/extend', { id: lease.id, minutes });
      if (status === 200 && !keepTurn) lease.until = Date.now() + minutes * 60_000;
      return status === 200;
    } catch {
      return false;
    }
  }

  async _release(othersWait) {
    const { lease } = this;
    if (!lease) return;
    // Out of memory first: the next in line may start the moment the claim is gone.
    await this.free(othersWait).catch((err) => console.warn(`[Turnstile] ${this.name}: ${err.message}`));
    this.lease = null;
    await this._giveBack(lease.base, lease.id);
  }

  async _giveBack(base, id) {
    try {
      await this._ask(base, '/release', { id });
    } catch { /* without heartbeats it ends by itself within minutes */ }
  }

  _pause(reason) {
    if (this.pausedBy !== null) return;
    this.pausedBy = String(reason || 'stopped by the owner').slice(0, 300);
    this.pausedAt = Date.now();
    this.resumed = {};
    this.resumed.promise = new Promise((r) => { this.resumed.resolve = r; });
    console.warn(`[Turnstile] ${this.name}: paused (${this.pausedBy}).`);
    onChange();
  }

  /** Nothing more starts, and nothing is left behind at the service. */
  async quit() {
    const held = this.lease || this.inLine;
    this._pause('DunneLens is closing');
    this.lease = null;
    this.inLine = null;
    if (held) await this._giveBack(held.base, held.id);
  }

  resume() {
    if (this.pausedBy === null) return;
    this.pausedBy = null;
    this.resumed.resolve();
    onChange();
  }

  /** The computer, in the user's words. */
  place() {
    const base = this.base();
    if (base === lanes.reading.base()) return 'this computer';
    // The name the service gives itself: through a tunnel its address looks like this computer's.
    if (this.known?.base === base && this.known.server) return this.known.server;
    try {
      if (isThisComputer(base)) return 'this computer';
      return new URL(base).hostname;
    } catch {
      return 'the shared computer';
    }
  }

  /** Calls stand still because the service does not let DunneLens in. (Not for the moment after a code was entered.) */
  _notLetInNow() {
    return this.tokenAskedAt !== null && this.known?.state === 'needs_token';
  }

  /** Why calls stand still, in words, or null when they do not. */
  hold() {
    if (this.pausedBy !== null) {
      return { state: 'paused', text: `Paused on ${this.place()} by its owner`, reason: this.pausedBy, since: new Date(this.pausedAt).toISOString() };
    }
    if (this.wanted === 0) return null;
    if (this._notLetInNow()) {
      const why = this.known?.why || 'code';
      const [what, reason] = NOT_LET_IN[why];
      return { state: 'needs_token', why, text: `Stopped: ${this.place()} ${what}`, reason, since: new Date(this.tokenAskedAt).toISOString() };
    }
    if (!this.waiting) return null;
    const { position, reason, since } = this.waiting;
    return {
      state: 'waiting',
      text: `Waiting for a turn on ${this.place()}${position ? `, ${ordinal(position)} in line` : ''}`,
      reason,
      since: new Date(since).toISOString(),
    };
  }

  /** Asks again whether the service is there, for the Settings page. */
  async check() {
    const base = isOn() ? this.base() : null;
    if (!base || this.lease || this.inLine) return;
    await this._look(base, { again: true });
  }

  state() {
    const base = isOn() ? this.base() : null;
    return {
      service: base,
      place: this.place(),
      found: base && this.known?.base === base ? this.known.state : null,
      why: base && this.known?.base === base ? this.known.why || null : null,
      refusal: base && this.known?.base === base ? this.known.refusal || null : null,
      state: this.pausedBy !== null ? 'paused' : this._notLetInNow() ? 'needs_token' : this.waiting ? 'waiting' : this.lease ? 'active' : 'idle',
      hold: this.hold(),
    };
  }
}

/** Why a service does not let DunneLens in: what the computer does, and what that means. */
const NOT_LET_IN = {
  code: ['asks for a code', 'another program may be using its graphics card'],
  too_many: ['got too many wrong codes', 'DunneLens asks again in a minute'],
  certificate: ['shows another certificate', 'its DunneTurnstile was set up again, or something on the network answers in its place; nothing was sent'],
  outdated: ['has an older DunneTurnstile', 'update DunneTurnstile on that computer to version 0.2 or later'],
};

const isThisComputer = (url) => /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(new URL(url).hostname);
const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;

const aiService = () => require('./aiService');
const localModel = () => aiService().localModel();
/**
 * An address in Settings says the model runs elsewhere, whatever its own address looks like:
 * through a tunnel, another computer's Ollama answers on this one.
 */
const modelIsHere = () => localModel().isHere && (!settings().modelUrl || origin(settings().modelUrl) === lanes.reading.base());
const modelLane = () => (modelIsHere() ? lanes.reading : lanes.model);

lanes.model = new Lane({
  name: 'model',
  base: () => modelServiceUrl(localModel().provider.baseUrl),
  // The model's memory is the graphics card's; the computer itself has little to do.
  needs: { gpu: 1, cpu: 1, ram: 1 },
  work: 'DunneLens: language model',
  // Loaded again in seconds, so always: it would fill the card for whoever comes next.
  free: async () => { await localModel().provider.unload(); },
});

lanes.reading = new Lane({
  name: 'reading',
  base: () => `http://127.0.0.1:${PORT}`,
  needs: { gpu: 1, cpu: 2, ram: 2 },
  work: 'DunneLens: search, source check, reading of scans or read aloud',
  // These take up to 100 s to load from a slow disk, so only for someone who waits. Otherwise
  // they stay for as long as Settings says (models.unloadAfter).
  free: async (othersWait) => {
    if (aiService().usesLocalModel() && modelIsHere()) await localModel().provider.unload();
    if (!othersWait) return;
    const { unloadModel } = require('./sidecarBase');
    for (const m of ['reranker', 'embed', 'tts']) await unloadModel(m);
  },
});

/** A request to a local language model. */
const forModel = (fn) => modelLane().run(fn);
/** A request to the sidecar that uses one of its models. Wrap single requests, never one inside another. */
const forReading = (fn) => lanes.reading.run(fn);

/**
 * Elapsed ms since now, without the time spent waiting for turns: for loops with a time budget of
 * their own, which would otherwise give up, and fall back to a poorer result, while in line.
 */
function stopwatch() {
  const t0 = Date.now();
  const w0 = waitedMs();
  return () => Math.max(0, Date.now() - t0 - (waitedMs() - w0));
}

/** All time spent waiting for turns, on both computers. */
const waitedMs = () => Object.values(lanes).reduce((n, l) => n + l.waited(), 0);

/**
 * Runs work that can be cancelled: fn gets a function that makes its calls which still wait for a
 * turn give up with an error. Only for work whose results are thrown away when cancelled, since
 * features may store a poorer result after an error.
 */
function stoppable(fn) {
  const stop = new AbortController();
  return stopSignal.run(stop.signal, () => fn(() => stop.abort()));
}

/**
 * Waits until the language model can be used, before work that should not start and then stand
 * still. False when shouldStop() says so first; nothing has been started then.
 */
async function modelTurnComes(shouldStop = () => false) {
  if (!isOn() || !aiService().usesLocalModel()) return !shouldStop();
  return stoppable(async (stop) => {
    const watch = setInterval(() => { if (shouldStop()) stop(); }, T.stopCheck);
    try {
      await forModel(async () => {});
      return !shouldStop();
    } catch (err) {
      if (err.code === 'STOPPED_WAITING') return false;
      throw err;
    } finally {
      clearInterval(watch);
    }
  });
}

/** Settings changed: another address or token may give another answer. */
function forget() {
  for (const lane of Object.values(lanes)) lane.known = null;
}

const refused = (kind, message) => Object.assign(new Error(message), { code: 'PAIR_REFUSED', kind });

/** What the owner of the other computer sees this device as. */
const deviceName = () => `DunneLens on ${words(os.hostname()).replace(/\.local$/i, '') || 'a computer'}`.slice(0, 60);

/**
 * Swaps a 12-digit code for this device's token at `base`. The code is checked against the
 * computer's certificate first, inside the handshake: if it does not fit, nothing is sent.
 * Throws PAIR_REFUSED with a `kind` and words for the user.
 * @returns {Promise<{ token: string, fingerprint: string, url: string, server: string|null }>}
 */
async function pairAt(base, typed) {
  const code = String(typed || '').replace(/\D/g, '');
  if (code.length !== 12) throw refused('shape', 'A code has 12 digits.');
  if (!base) throw refused('not_home', 'DunneTurnstile answers only on your own network, so there is no computer to add this one to.');
  if (!base.startsWith('https://')) throw refused('here', 'This computer needs no code: only another computer asks for one.');
  const place = new URL(base).hostname;
  let shown = null;
  let answer;
  try {
    answer = await link.request(base, {
      method: 'POST',
      path: '/pair',
      fields: { code, name: deviceName() },
      ms: T.request,
      check: (fingerprint) => {
        if (!link.codeFits(code, fingerprint)) throw Object.assign(new Error('the code does not fit the certificate'), { code: 'CODE_MISFIT' });
        shown = fingerprint;
      },
    });
  } catch (err) {
    if (err.code === 'CODE_MISFIT') {
      throw refused('misfit', `That code does not fit ${place}, so nothing was sent. Most often a digit is mistyped. If not, something on the network answers in that computer’s place.`);
    }
    if (err.noTls && await link.answersAsOldVersion(base, T.probe)) {
      throw refused('outdated', `${place} has an older DunneTurnstile, which has no such codes. Update DunneTurnstile on that computer to version 0.2 or later.`);
    }
    throw refused('no_answer', `${place} does not answer. Check that the computer is on and that DunneTurnstile runs there.`);
  }
  const { status, body } = answer;
  if (status === 200 && typeof body.token === 'string' && /^[\x21-\x7e]{8,400}$/.test(body.token)) {
    return { token: body.token, fingerprint: shown.toString('hex'), url: base, server: words(body.server).replace(/\.local$/i, '').slice(0, 60) || null };
  }
  if (status === 403) throw refused('wrong', 'That is not the code. After 5 wrong tries a code ends, and its owner must make a new one.');
  if (status === 410) throw refused('ended', 'There is no code now, or it has ended: a code works once, for 10 minutes. Make a new one on that computer.');
  if (status === 409) throw refused('full', `${place} knows too many devices: its owner must remove one there first.`);
  if (status === 429) throw refused('too_many', 'Too many wrong tries from this computer. Wait a minute, then try again.');
  throw refused('other', `${place} did not take the code (HTTP ${status}${body.error ? `: ${words(body.error).slice(0, 200)}` : ''}).`);
}

/**
 * Adds this device to the language model's computer with a code from there, and keeps the token
 * with the certificate's fingerprint and the address. Waiting calls go on by themselves.
 */
async function pair(code) {
  if (!aiService().usesLocalModel() || modelIsHere()) throw refused('here', 'This computer needs no code: only another computer asks for one.');
  const device = await pairAt(lanes.model.base(), code);
  // Saved before anything asks again: forget() runs with the save, and the next look has the token.
  require('../settings/settingsService').keepTurnstileDevice(device);
  lanes.model.known = null;
  await lanes.model.check();
  return status();
}

/** For Settings: what is there, asked afresh when `check` is set. */
async function status({ check = false } = {}) {
  if (check) await Promise.all(Object.values(lanes).map((l) => l.check()));
  return {
    model: { ...lanes.model.state(), used: aiService().usesLocalModel(), here: modelIsHere() },
    reading: lanes.reading.state(),
  };
}

/** What stands still now, a pause first. */
/** Those the user has to do something about come first. */
const holds = () => Object.values(lanes).map((l) => l.hold()).filter(Boolean)
  .sort((a, b) => Number(a.state === 'waiting') - Number(b.state === 'waiting'));

/** Quitting: gives back what is held and the places in line, without waiting for models to unload. */
async function releaseAll() {
  await Promise.all(Object.values(lanes).map((lane) => lane.quit()));
}

module.exports = {
  forModel,
  forReading,
  quickly: (fn) => quickWork.run(true, fn),
  atLength: (fn) => quickWork.run(false, fn),
  enable: () => { enabled = true; },
  resume: () => Object.values(lanes).forEach((l) => l.resume()),
  /** Total time calls to the model have waited for a turn, to keep it out of time estimates. */
  modelWaitedMs: () => modelLane().waited(),
  waitedMs,
  stopwatch,
  stoppable,
  modelTurnComes,
  modelServiceUrl,
  serviceOrigin,
  pair,
  forget,
  status,
  holds,
  setOnChange: (fn) => { onChange = fn; },
  releaseAll,
  _test: { Lane, T, isNearby, modelServiceUrl, tokenFor, pairAt, lane: (name) => lanes[name] },
};
