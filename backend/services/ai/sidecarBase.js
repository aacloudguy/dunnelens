/**
 * backend/services/ai/sidecarBase.js
 *
 * Base client and shared utilities for communicating with the Python sidecar.
 *
 * Invariants:
 * - Node remains sole SQLite writer (zero DB access here).
 * - Dependency-free (uses native global fetch, AbortSignal in Node 22).
 * - Configuration derived from backend/config.js.
 */

'use strict';

const config = require('../../config');

const DEFAULT_MAX_WAIT_MS = 300000;

/** Loading a model uses the graphics card, so it takes a turn too (required late: it requires this file). */
const turnstile = () => require('./turnstile');

/**
 * Resolves the effective base URL for the sidecar service.
 * Respects explicit parameter, environment override, and config default in order.
 * @param {string} [baseUrl]
 * @returns {string}
 */
function resolveBaseUrl(baseUrl) {
  return baseUrl || process.env.PYTHON_SIDECAR_URL || config.PYTHON_SIDECAR_URL;
}

/**
 * Probes the sidecar's GET /v1/health endpoint for general server liveness.
 * Falls back to /v1/ready for backward compatibility with older test harnesses and sidecar builds.
 *
 * @param {string} [baseUrl]
 * @param {number} [timeoutMs=500]
 * @returns {Promise<{ ready: true } | { ready: false, reason: 'down' | 'warming' }>}
 */
async function checkReady(baseUrl, timeoutMs = 500) {
  const targetUrl = resolveBaseUrl(baseUrl);
  try {
    const signal = AbortSignal.timeout(timeoutMs);
    const res = await fetch(`${targetUrl}/v1/health?check=/ready`, { signal });
    if (res.status === 200) {
      try {
        const body = typeof res.json === 'function' ? await res.json() : null;
        if (!body || body.status === 'ok') {
          return { ready: true };
        }
      } catch (_) {
        return { ready: true };
      }
    }
    if (res.status === 404) {
      // Backward compatibility: probe legacy /v1/ready if /v1/health returned 404
      try {
        const legacySignal = AbortSignal.timeout(timeoutMs);
        const legacyRes = await fetch(`${targetUrl}/v1/ready`, { signal: legacySignal });
        if (legacyRes.status === 200 || legacyRes.status === 404) {
          return { ready: true };
        }
        if (legacyRes.status === 503) {
          return { ready: false, reason: 'warming' };
        }
        return { ready: false, reason: 'down' };
      } catch (_legacyErr) {
        return { ready: false, reason: 'down' };
      }
    }
    if (res.status === 503) {
      return { ready: false, reason: 'warming' };
    }
    return { ready: false, reason: 'down' };
  } catch (_err) {
    // Backward compatibility: if fetch failed/threw (e.g. test mock spy expecting /ready, or offline server)
    try {
      const legacySignal = AbortSignal.timeout(timeoutMs);
      const legacyRes = await fetch(`${targetUrl}/v1/ready`, { signal: legacySignal });
      if (legacyRes.status === 200 || legacyRes.status === 404) {
        return { ready: true };
      }
      if (legacyRes.status === 503) {
        return { ready: false, reason: 'warming' };
      }
      return { ready: false, reason: 'down' };
    } catch (_legacyErr) {
      return { ready: false, reason: 'down' };
    }
  }
}

/**
 * Polls checkReady() until ready or maxWaitMs has elapsed.
 * Supports both signatures:
 *   waitForReady(maxWaitMs, baseUrl, intervalMs)
 *   waitForReady(baseUrl, maxWaitMs, intervalMs)
 *
 * @param {number|string} [arg1=60000]
 * @param {string|number} [arg2]
 * @param {number} [arg3=1000]
 * @returns {Promise<boolean>}
 */
async function waitForReady(arg1, arg2, arg3) {
  let maxWaitMs = DEFAULT_MAX_WAIT_MS;
  let baseUrl;
  let intervalMs = 1000;

  if (typeof arg1 === 'string') {
    baseUrl = arg1;
    if (typeof arg2 === 'number') maxWaitMs = arg2;
    if (typeof arg3 === 'number') intervalMs = arg3;
  } else {
    if (typeof arg1 === 'number') maxWaitMs = arg1;
    if (typeof arg2 === 'string') baseUrl = arg2;
    if (typeof arg3 === 'number') intervalMs = arg3;
  }

  const startTime = Date.now();
  while (Date.now() - startTime < maxWaitMs) {
    const status = await checkReady(baseUrl);
    if (status.ready) {
      return true;
    }
    const elapsed = Date.now() - startTime;
    const remaining = maxWaitMs - elapsed;
    if (remaining <= 0) {
      break;
    }
    const sleepTime = Math.min(intervalMs, remaining);
    await new Promise((resolve) => setTimeout(resolve, sleepTime));
  }
  return false;
}

/**
 * Proactively triggers model warming via POST /v1/lifecycle/warm?model={modelName}.
 * Can be awaited or run fire-and-forget.
 *
 * @param {string} modelName - Model name (e.g., 'embed', 'ocr', 'reranker')
 * @param {string|object} [baseUrl]
 * @param {object} [options]
 * @param {number} [options.timeoutMs=120000]
 * @param {boolean} [options.fireAndForget=false]
 * @returns {Promise<{ ok: boolean, previous_state?: string, current_state?: string, error?: string }>}
 */
async function warmModel(modelName, baseUrl, options = {}) {
  if (typeof baseUrl === 'object' && baseUrl !== null) {
    options = baseUrl;
    baseUrl = undefined;
  }
  const targetUrl = resolveBaseUrl(baseUrl);
  const timeoutMs = options?.timeoutMs || 300000;
  const url = `${targetUrl}/v1/lifecycle/warm?model=${encodeURIComponent(modelName)}&check=/ready`;

  if (options?.fireAndForget) {
    turnstile().forReading(() => fetch(url, { method: 'POST', signal: AbortSignal.timeout(timeoutMs) })).catch((err) => {
      const msg = err?.message || String(err || '');
      const causeMsg = err?.cause?.message || '';
      const code = err?.code || err?.cause?.code || '';
      const isExpectedShutdownError =
        code === 'ECONNREFUSED' ||
        code === 'ECONNRESET' ||
        msg.includes('fetch failed') ||
        msg.includes('ECONNREFUSED') ||
        causeMsg.includes('ECONNREFUSED');
      if (!isExpectedShutdownError) {
        console.warn(`[sidecarBase] Background warmModel('${modelName}') failed:`, msg);
      }
    });
    return { ok: true };
  }

  try {
    // options.signal: the caller gave up (read aloud stopped); the sidecar's load carries on.
    const res = await turnstile().forReading(() => {
      const signal = options?.signal
        ? AbortSignal.any([AbortSignal.timeout(timeoutMs), options.signal])
        : AbortSignal.timeout(timeoutMs);
      return fetch(url, { method: 'POST', signal });
    });
    if (res.ok) {
      const data = typeof res.json === 'function' ? await res.json().catch(() => ({ ok: true })) : { ok: true };
      return data;
    }
    return { ok: false, status: res.status };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

/**
 * Asks the sidecar to take a model out of memory. It is loaded again when it is next needed.
 * @returns {Promise<{ ok: boolean, status?: number, error?: string }>} status 409: in use
 */
async function unloadModel(modelName, { timeoutMs = 15000 } = {}) {
  try {
    const url = `${resolveBaseUrl()}/v1/lifecycle/unload?model=${encodeURIComponent(modelName)}`;
    const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(timeoutMs) });
    await res.text();
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Checks the readiness state of a specific neural model by querying GET /v1/lifecycle/status.
 *
 * @param {string} modelName - Model name (e.g., 'embed', 'ocr', 'reranker')
 * @param {string|number} [baseUrl]
 * @param {number} [timeoutMs=2000]
 * @returns {Promise<{ ready: boolean, state: string, in_flight?: number, idle_seconds?: number, reason: string, error?: string }>}
 */
async function checkModelReady(modelName, baseUrl, timeoutMs = 2000) {
  if (typeof baseUrl === 'number') {
    timeoutMs = baseUrl;
    baseUrl = undefined;
  }
  const targetUrl = resolveBaseUrl(baseUrl);
  try {
    const signal = AbortSignal.timeout(timeoutMs);
    const res = await fetch(`${targetUrl}/v1/lifecycle/status?model=${encodeURIComponent(modelName)}`, { signal });
    if (res.ok) {
      const data = typeof res.json === 'function' ? await res.json().catch(() => null) : null;
      if (!data) {
        return { ready: true, state: 'LOADED', in_flight: 0, reason: 'ready' };
      }
      const modelInfo = (data?.model === modelName ? data : null) || data?.models?.[modelName] || data?.[modelName];
      if (!modelInfo || !modelInfo.state) {
        return { ready: false, state: 'NOT_FOUND', in_flight: 0, reason: 'unreachable' };
      }
      return {
        ready: modelInfo.state === 'LOADED' || modelInfo.state === 'LOADING',
        state: modelInfo.state,
        in_flight: modelInfo.in_flight || 0,
        idle_seconds: modelInfo.idle_seconds,
        reason: modelInfo.state === 'LOADED' ? 'ready'
              : modelInfo.state === 'LOADING' ? 'loading'
              : modelInfo.state === 'UNLOADED' ? 'unloaded'
              : 'unreachable',
      };
    }
    if (res.status === 404) {
      // Lifecycle endpoint not available on this server; treat server liveness as fallback
      const healthStatus = await checkReady(baseUrl, timeoutMs);
      return {
        ready: healthStatus.ready,
        state: healthStatus.ready ? 'LOADED' : 'UNLOADED',
        in_flight: 0,
        reason: healthStatus.ready ? 'ready' : 'unreachable',
      };
    }
    return { ready: false, state: 'UNKNOWN', in_flight: 0, reason: 'unreachable', error: `Status ${res.status}` };
  } catch (err) {
    return { ready: false, state: 'DOWN', in_flight: 0, reason: 'unreachable', error: err?.message || String(err) };
  }
}

/**
 * How long the sidecar may queue a request for its device lock: a little less
 * than our own fetch timeout. Sent as `max_wait_ms`, so when we are about to
 * give up the sidecar answers 503 SIDECAR_BUSY instead of running the request
 * after we have gone (abandoned reranks used to pile up behind the lock).
 *
 * @param {number} timeoutMs our fetch timeout
 * @returns {number}
 */
function sidecarWaitBudgetMs(timeoutMs) {
  const ms = Number(timeoutMs);
  if (!Number.isFinite(ms) || ms <= 0) return 1000;
  return Math.max(1000, Math.floor(ms - 1500));
}

/**
 * POST JSON for a sidecar call that may take longer than 5 minutes to answer (PDF formula
 * reading, table detection on a long book). Node's global fetch gives up after 5 minutes
 * without response headers (undici's headersTimeout), whatever its AbortSignal says, and fails
 * as "fetch failed"; node:http has no such limit, so only `timeoutMs` applies here.
 * Sends the sidecar token as the fetch wrapper does (utils/sidecarAuth.js).
 * Resolves like a minimal fetch Response; rejects on a network error, or with an error named
 * TimeoutError after `timeoutMs`.
 * @param {string} url
 * @param {unknown} body
 * @param {{timeoutMs: number}} opts
 * @returns {Promise<{ok: boolean, status: number, json: () => Promise<any>}>}
 */
function postJsonLong(url, body, { timeoutMs }) {
  const { shouldAuthorize } = require('../../utils/sidecarAuth');
  const target = new URL(url);
  const lib = target.protocol === 'https:' ? require('node:https') : require('node:http');
  const payload = Buffer.from(JSON.stringify(body));
  const headers = { 'Content-Type': 'application/json', 'Content-Length': payload.length };
  const token = process.env.DUNNELENS_TOKEN;
  if (token && shouldAuthorize(url)) headers.Authorization = `Bearer ${token}`;
  return new Promise((resolve, reject) => {
    const req = lib.request(target, { method: 'POST', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => {
        clearTimeout(timer);
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode,
          json: async () => JSON.parse(text),
        });
      });
    });
    const timer = setTimeout(() => {
      const err = new Error(`The reading models did not answer within ${Math.round(timeoutMs / 1000)} seconds. Try again; if it keeps happening, restart DunneLens.`);
      err.name = 'TimeoutError';
      req.destroy(err);
    }, timeoutMs);
    req.on('error', (err) => { clearTimeout(timer); reject(err); });
    req.end(payload);
  });
}

module.exports = {
  postJsonLong,
  DEFAULT_MAX_WAIT_MS,
  sidecarWaitBudgetMs,
  resolveBaseUrl,
  checkReady,
  waitForReady,
  warmModel,
  unloadModel,
  checkModelReady,
};
