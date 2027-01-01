'use strict';

/**
 * Adds `Authorization: Bearer $DUNNELENS_TOKEN` to every fetch() addressed to the Python
 * sidecar's origin. Requests to any other origin are left untouched, so the token can
 * never leak to an external host. Installed once by server.js.
 */

const config = require('../config');

function sidecarOrigin() {
  const raw = process.env.PYTHON_SIDECAR_URL || config.PYTHON_SIDECAR_URL;
  try {
    return new URL(raw).origin;
  } catch (_) {
    return null;
  }
}

function urlOf(input) {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input && typeof input.url === 'string') return input.url;
  return '';
}

function shouldAuthorize(input) {
  const origin = sidecarOrigin();
  if (!origin) return false;
  try {
    return new URL(urlOf(input)).origin === origin;
  } catch (_) {
    return false;
  }
}

let installed = false;
function installSidecarAuth() {
  if (installed || typeof globalThis.fetch !== 'function') return;
  installed = true;
  const baseFetch = globalThis.fetch;
  globalThis.fetch = function fetchWithSidecarAuth(input, init = {}) {
    const token = process.env.DUNNELENS_TOKEN;
    if (!token || !shouldAuthorize(input)) return baseFetch(input, init);
    const headers = new Headers(init.headers || (input && input.headers) || undefined);
    if (!headers.has('authorization')) headers.set('authorization', `Bearer ${token}`);
    return baseFetch(input, { ...init, headers });
  };
}

module.exports = { installSidecarAuth, shouldAuthorize };
