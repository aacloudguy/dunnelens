'use strict';

/**
 * The only place that opens a connection to DunneTurnstile (turnstile.js decides what is asked).
 *
 * This computer's service is asked over http://. Every other computer over https:// and nothing
 * else (DunneTurnstile 0.2 and later): it shows a certificate it made itself, so the usual check
 * against public authorities can't work. Instead the caller's `check` gets the certificate's
 * fingerprint (SHA-256 of the leaf, DER) when the handshake has ended and before anything is
 * written; if it throws, nothing is sent. Protocol: DunneTurnstile's docs/IN_YOUR_PROGRAM.md.
 *
 * Node's fetch has no hook for that, and `checkServerIdentity` is not called for a certificate
 * that fails the usual check, so the handshake is made here and the request sent on its socket.
 * No proxy and no redirects (node:http does neither), TLS 1.3, a new handshake for every request.
 */

const crypto = require('crypto');
const http = require('http');
const net = require('net');
const tls = require('tls');

const TOKEN_HEADER = 'X-DunneTurnstile-Token';
const MAX_ANSWER = 1024 * 1024; // bytes; a status with many claims is a few thousand

const isLoopback = (host) => /^(?:localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)$/i.test(host);

const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });

/** The last 6 digits that belong to a code's first 6, for the computer with this certificate. */
function codeCheck(first, fingerprint) {
  const n = crypto.createHmac('sha256', Buffer.from(first, 'ascii')).update(fingerprint).digest().readUInt32BE(0);
  return String(n % 1_000_000).padStart(6, '0');
}

/** Whether a 12-digit code was made by the computer that shows this certificate. */
const codeFits = (code, fingerprint) => /^\d{12}$/.test(code) && codeCheck(code.slice(0, 6), fingerprint) === code.slice(6);

/** A fingerprint as kept in settings (64 hex characters) as bytes, or null. */
function parseFingerprint(v) {
  const hex = String(v || '').replace(/[:\s]/g, '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? Buffer.from(hex, 'hex') : null;
}

/** A TLS 1.3 connection whose certificate `check` has accepted. Nothing has been written on it. */
function checkedSocket(url, check, deadline) {
  return new Promise((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    let reached = false;
    const socket = tls.connect({
      host,
      port: Number(url.port) || 443,
      minVersion: 'TLSv1.3',
      // Replaced by `check` below, which is stricter: this one certificate and no other.
      rejectUnauthorized: false,
      ...(net.isIP(host) ? {} : { servername: host }),
    });
    const timer = setTimeout(() => socket.destroy(fail('ETIMEDOUT', 'no answer in time')), Math.max(1, deadline - Date.now()));
    socket.once('connect', () => { reached = true; });
    socket.once('error', (err) => {
      clearTimeout(timer);
      // Something listens there, but it does not speak TLS: perhaps a DunneTurnstile from before 0.2.
      if (reached && err.code !== 'ETIMEDOUT') err.noTls = true;
      reject(err);
    });
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      try {
        const cert = socket.getPeerX509Certificate();
        if (!cert) throw fail('NO_CERTIFICATE', 'the server showed no certificate');
        check(crypto.createHash('sha256').update(cert.raw).digest());
      } catch (err) {
        socket.destroy();
        reject(err);
        return;
      }
      resolve(socket);
    });
  });
}

/**
 * An agent whose one connection is the checked socket. (The `createConnection` option of a request
 * is ignored when it has an agent, and `agent: false` makes one: the request would then go out on
 * a new, plain connection.) If the socket is used up, the request fails; it never opens another.
 */
function onlyOn(socket) {
  const agent = new http.Agent({ keepAlive: false, maxSockets: 1 });
  let given = false;
  agent.createConnection = () => {
    if (given) throw fail('ECONNRESET', 'the checked connection is gone');
    given = true;
    return socket;
  };
  return agent;
}

function send(url, socket, { method, path, body, headers, deadline }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: url.hostname.replace(/^\[|\]$/g, ''),
      port: url.port || (socket ? 443 : 80),
      method,
      path,
      headers: { ...headers, Host: url.host, Connection: 'close' },
      agent: socket ? onlyOn(socket) : false,
    });
    const timer = setTimeout(() => req.destroy(fail('ETIMEDOUT', 'no answer in time')), Math.max(1, deadline - Date.now()));
    const end = (fn, v) => { clearTimeout(timer); fn(v); };
    req.once('error', (err) => end(reject, err));
    req.once('response', (res) => {
      const parts = [];
      let size = 0;
      res.on('data', (part) => {
        size += part.length;
        if (size > MAX_ANSWER) req.destroy(fail('TOO_LONG', 'the answer is too long'));
        else parts.push(part);
      });
      res.once('error', (err) => end(reject, err));
      res.once('end', () => {
        let parsed = {};
        try {
          parsed = JSON.parse(Buffer.concat(parts).toString('utf8'));
        } catch { /* not JSON: an empty answer */ }
        end(resolve, { status: res.statusCode, body: parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {} });
      });
    });
    req.end(body);
  });
}

function parts(method, path, fields) {
  const query = fields ? new URLSearchParams(fields).toString() : '';
  return method === 'GET'
    ? { method, path: `${path}${query ? `?${query}` : ''}`, headers: {} }
    : { method, path, body: query, headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(query) } };
}

/**
 * One request. Throws when the service can't be reached, when `check` refuses its certificate
 * (with that error; nothing was sent), or when `base` is another computer's over plain http.
 * @param {string} base origin, such as https://192.168.1.20:7790
 * @param {object} o
 * @param {'GET'|'POST'} [o.method]
 * @param {string} o.path
 * @param {object} [o.fields] query for GET, form for POST
 * @param {string} [o.token] sent only after `check` passed
 * @param {number} o.ms
 * @param {(fingerprint: Buffer) => void} [o.check] https only; throws to refuse
 * @returns {Promise<{ status: number, body: object }>}
 */
async function request(base, { method = 'GET', path, fields, token, ms, check = () => {} }) {
  const url = new URL(base);
  const deadline = Date.now() + ms;
  const what = parts(method, path, fields);
  if (token) what.headers[TOKEN_HEADER] = token;
  if (url.protocol === 'https:') return send(url, await checkedSocket(url, check, deadline), { ...what, deadline });
  if (url.protocol !== 'http:' || !isLoopback(url.hostname)) throw fail('PLAIN_HTTP', 'another computer is asked over https only');
  return send(url, null, { ...what, deadline });
}

/**
 * Whether plain http on an https address's port answers as a DunneTurnstile from before 0.2 did.
 * Only for an address where TLS failed (`err.noTls`). It takes no token and no fields, so it can
 * send nothing of the user's.
 */
async function answersAsOldVersion(base, ms) {
  try {
    const url = new URL(base);
    url.protocol = 'http:';
    const { status, body } = await send(url, null, { ...parts('GET', '/status'), deadline: Date.now() + ms });
    return (status === 200 && Array.isArray(body.claims)) || (status === 401 && /DUNNETURNSTILE/i.test(String(body.error || '')));
  } catch {
    return false;
  }
}

module.exports = { request, answersAsOldVersion, codeCheck, codeFits, parseFingerprint, isLoopback };
