/**
 * backend/services/backgroundWork.js
 *
 * Registry of fire-and-forget work that still uses the sidecar and the LLM
 * after an import task reports "completed" (today: the circular synopsis
 * refresh in editorialService). The import queue waits for it before starting
 * the next book. Without that, the next book's embedding batches queued behind
 * the previous book's reranks and embeds, timed out, and failed the import.
 */

'use strict';

const pending = new Map(); // id -> label
let nextId = 1;
let idleWaiters = [];

function settle(id) {
  pending.delete(id);
  if (pending.size === 0) {
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve(true);
  }
}

/**
 * Tracks a promise until it settles. Returns the same promise, so callers can
 * keep their own `.catch()`.
 *
 * @template T
 * @param {string} label short description for logs
 * @param {Promise<T>} promise
 * @returns {Promise<T>}
 */
function track(label, promise) {
  const id = nextId++;
  pending.set(id, label);
  Promise.resolve(promise).then(() => settle(id), () => settle(id));
  return promise;
}

/** @returns {number} */
function pendingCount() {
  return pending.size;
}

/** @returns {string[]} */
function pendingLabels() {
  return [...pending.values()];
}

/**
 * Resolves true once nothing is pending, or false after `maxWaitMs` so one
 * stuck job can't hold the queue forever.
 *
 * @param {number} [maxWaitMs=1800000]
 * @returns {Promise<boolean>}
 */
function whenIdle(maxWaitMs = 30 * 60 * 1000) {
  if (pending.size === 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      idleWaiters = idleWaiters.filter((w) => w !== done);
      resolve(false);
    }, maxWaitMs);
    function done(value) {
      clearTimeout(timer);
      resolve(value);
    }
    idleWaiters.push(done);
  });
}

module.exports = { track, pendingCount, pendingLabels, whenIdle };
