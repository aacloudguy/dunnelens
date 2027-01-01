'use strict';

/**
 * Request guards for the local API. Order matters; see installSecurity().
 *
 * 1. hostGuard    — Host header must name the loopback interface (defeats DNS rebinding).
 * 2. originGuard  — a request carrying an Origin header must come from an allowed origin.
 *                   Browsers always send Origin on cross-origin POSTs, so this blocks CSRF
 *                   even for "simple" form and multipart posts that skip CORS preflight.
 * 3. tokenAuth    — when DUNNELENS_TOKEN is set (the desktop shell always sets it), every
 *                   request except GET /api/health needs `Authorization: Bearer <token>`.
 *                   EventSource cannot send headers, so SSE requests (Accept:
 *                   text/event-stream) may pass the token as `?t=<token>` instead.
 * 4. bodyTypeGuard — requests with a body must be JSON, or multipart on upload routes only.
 */

const crypto = require('crypto');

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

const ALLOWED_ORIGIN_PATTERNS = [
  /^https?:\/\/localhost(:\d+)?$/,
  /^https?:\/\/127\.0\.0\.1(:\d+)?$/,
  /^https?:\/\/\[::1\](:\d+)?$/,
  /^tauri:\/\/localhost$/,
  /^https?:\/\/tauri\.localhost$/,
];

// Routes that legitimately receive multipart/form-data file uploads.
const MULTIPART_ROUTES = [
  /^\/api\/books\/import$/,
  /^\/api\/books\/[^/]+\/append-source$/,
  /^\/api\/import\/queue\/files$/,
];

function deny(res, status, error, code) {
  return res.status(status).json({ error, code });
}

function hostnameOf(hostHeader) {
  if (!hostHeader) return '';
  const h = String(hostHeader).trim().toLowerCase();
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    return end === -1 ? h : h.slice(0, end + 1);
  }
  const colon = h.lastIndexOf(':');
  return colon === -1 ? h : h.slice(0, colon);
}

function isAllowedOrigin(origin) {
  return ALLOWED_ORIGIN_PATTERNS.some((re) => re.test(origin));
}

function hostGuard(req, res, next) {
  if (!LOOPBACK_HOSTS.has(hostnameOf(req.headers.host))) {
    return deny(res, 403, 'Forbidden host', 'FORBIDDEN_HOST');
  }
  return next();
}

function originGuard(req, res, next) {
  const origin = req.headers.origin;
  // "null" is sent by sandboxed iframes and file:// pages: never trusted.
  if (origin !== undefined && !isAllowedOrigin(origin)) {
    return deny(res, 403, 'Forbidden origin', 'FORBIDDEN_ORIGIN');
  }
  return next();
}

function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

function createTokenAuth(getToken = () => process.env.DUNNELENS_TOKEN) {
  return function tokenAuth(req, res, next) {
    const token = getToken();
    if (!token) return next(); // dev/test mode: no token configured
    if (req.method === 'OPTIONS') return next(); // CORS preflight never carries credentials
    if (req.method === 'GET' && req.path === '/api/health') return next();

    const header = req.headers.authorization || '';
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    if (match && safeEqual(match[1], token)) return next();

    const wantsSse = String(req.headers.accept || '').includes('text/event-stream');
    if (wantsSse && req.method === 'GET' && typeof req.query?.t === 'string' && safeEqual(req.query.t, token)) {
      return next();
    }
    return deny(res, 401, 'Unauthorized', 'UNAUTHORIZED');
  };
}

function hasBody(req) {
  const len = req.headers['content-length'];
  if (len !== undefined) return Number(len) > 0;
  return req.headers['transfer-encoding'] !== undefined;
}

function bodyTypeGuard(req, res, next) {
  if (!hasBody(req)) return next();
  const type = String(req.headers['content-type'] || '').toLowerCase();
  if (type.startsWith('application/json')) return next();
  if (type.startsWith('multipart/form-data') && MULTIPART_ROUTES.some((re) => re.test(req.path))) {
    return next();
  }
  return deny(res, 415, 'Unsupported content type: send application/json', 'UNSUPPORTED_MEDIA_TYPE');
}

function installSecurity(app) {
  app.use(hostGuard);
  app.use(originGuard);
  app.use(createTokenAuth());
  app.use(bodyTypeGuard);
}

module.exports = {
  installSecurity,
  hostGuard,
  originGuard,
  createTokenAuth,
  bodyTypeGuard,
  isAllowedOrigin,
  hostnameOf,
  ALLOWED_ORIGIN_PATTERNS,
};
