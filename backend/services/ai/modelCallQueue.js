'use strict';

/**
 * One queue for every request to a local language model (chapters, synopsis, classification,
 * source checks, questions), used by aiService's wrapped provider.summarize().
 *
 * A local server usually answers one request at a time. Two requests sent together share the
 * graphics card, or wait inside the server while their time limits run. Here the second one
 * waits before it is sent, so its time limit covers only its own answer.
 *
 * Callers that race a call against their own timer use withCallTimeout(): that clock stops
 * while the call is queued, so waiting behind another request is never a timeout.
 */

const { AsyncLocalStorage } = require('async_hooks');

const clocks = new AsyncLocalStorage();

class ModelCallQueue {
  /** @param {() => number} limit how many requests may run at once; read before each start */
  constructor(limit) {
    this.limit = limit;
    this.active = 0;
    this.waiting = [];
  }

  /** Runs fn when its turn comes, first come first served. */
  async run(fn) {
    if (this.active >= this._limit() || this.waiting.length > 0) {
      const clock = clocks.getStore();
      if (clock) clock.stop();
      // _next() counts this call as active before it resolves, so no other call can slip in.
      await new Promise((resolve) => {
        this.waiting.push(resolve);
        this._next();
      });
      if (clock) clock.start();
    } else {
      this.active += 1;
    }
    try {
      return await fn();
    } finally {
      this.active -= 1;
      this._next();
    }
  }

  _limit() {
    return Math.max(1, Number(this.limit()) || 1);
  }

  _next() {
    while (this.waiting.length > 0 && this.active < this._limit()) {
      this.active += 1;
      this.waiting.shift()();
    }
  }
}

/**
 * Runs fn and rejects with `message` if it takes longer than `ms`, not counting time its
 * model call spends in the queue. The clock starts at once, so it also covers a call that
 * never reaches the queue (cloud providers).
 */
async function withCallTimeout(ms, message, fn) {
  let timer = null;
  let done = false;
  // Time left on the clock: a stop keeps what was used, so a call that queues after part of
  // its time has run gets the rest, not a fresh `ms`.
  let remaining = ms;
  let startedAt = 0;
  let expire;
  const expired = new Promise((_, reject) => { expire = () => reject(new Error(message)); });
  const clock = {
    start() {
      if (done || timer !== null) return;
      startedAt = Date.now();
      timer = setTimeout(expire, Math.max(0, remaining));
    },
    stop() {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
      remaining -= Date.now() - startedAt;
    },
  };
  clock.start();
  try {
    return await Promise.race([clocks.run(clock, async () => fn()), expired]);
  } finally {
    done = true;
    clock.stop();
  }
}

/** Waits for `promise` with the caller's withCallTimeout() clock stopped (turnstile.js). */
async function offTheClock(promise) {
  const clock = clocks.getStore();
  if (!clock) return promise;
  clock.stop();
  try {
    return await promise;
  } finally {
    clock.start();
  }
}

/** True when a model call failed because no answer came in time. */
function isTimeoutError(err) {
  if (!err) return false;
  const msg = String(err.message || '').toLowerCase();
  return msg.includes('timeout') || msg.includes('timed out') ||
    err.code === 'ETIMEDOUT' || err.code === 'ESOCKETTIMEDOUT' || err.name === 'TimeoutError';
}

module.exports = { ModelCallQueue, withCallTimeout, offTheClock, isTimeoutError };
