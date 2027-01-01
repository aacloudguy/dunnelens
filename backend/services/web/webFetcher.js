/**
 * Web Fetcher for DunneLens
 * Respects access boundaries, handles HTTP status codes gracefully,
 * and enforces security constraints (SSRF protection, content-type checks, timeout control).
 */

'use strict';

const dns = require('node:dns');
const net = require('node:net');

/**
 * Validates whether an IPv4 address string belongs to private, loopback, link-local,
 * or reserved blocks.
 * @param {string} ip - Dotted quad IPv4 address
 * @returns {boolean}
 */
function isRestrictedIpv4(ip) {
  const parts = ip.split('.').map((p) => parseInt(p, 10));
  if (parts.length !== 4 || parts.some((p) => isNaN(p) || p < 0 || p > 255)) {
    return true;
  }
  const [b0, b1, b2, b3] = parts;

  // 0.0.0.0/8 (broadcast / current network)
  if (b0 === 0) return true;

  // 127.0.0.0/8 (loopback)
  if (b0 === 127) return true;

  // 10.0.0.0/8 (Class A private)
  if (b0 === 10) return true;

  // 172.16.0.0/12 (Class B private: 172.16.0.0 - 172.31.255.255)
  if (b0 === 172 && b1 >= 16 && b1 <= 31) return true;

  // 192.168.0.0/16 (Class C private)
  if (b0 === 192 && b1 === 168) return true;

  // 169.254.0.0/16 (link-local / AWS & cloud metadata service)
  if (b0 === 169 && b1 === 254) return true;

  // 100.64.0.0/10 (carrier-grade NAT: 100.64.0.0 - 100.127.255.255)
  if (b0 === 100 && b1 >= 64 && b1 <= 127) return true;

  // 192.0.0.0/24 (IETF protocol assignments)
  if (b0 === 192 && b1 === 0 && b2 === 0) return true;

  // 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24 (TEST-NET-1, 2, 3)
  if (b0 === 192 && b1 === 0 && b2 === 2) return true;
  if (b0 === 198 && b1 === 51 && b2 === 100) return true;
  if (b0 === 203 && b1 === 0 && b2 === 113) return true;

  // 224.0.0.0/4 (multicast)
  if (b0 >= 224 && b0 <= 239) return true;

  // 240.0.0.0/4 (reserved / future use)
  if (b0 >= 240) return true;

  // 255.255.255.255 (broadcast)
  if (b0 === 255 && b1 === 255 && b2 === 255 && b3 === 255) return true;

  return false;
}

/** The 8 groups of an IPv6 address, also when it ends in a dotted IPv4 address; null if it is none. */
function ipv6Groups(address) {
  let text = address.split('%')[0];
  const dotted = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted[2].split('.').map(Number);
    text = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  if (!net.isIPv6(text)) return null;
  const [head, tail] = text.split('::');
  const groups = (part) => (part ? part.split(':').map((g) => parseInt(g, 16)) : []);
  if (tail === undefined) return groups(head);
  const [first, last] = [groups(head), groups(tail)];
  return [...first, ...Array(8 - first.length - last.length).fill(0), ...last];
}

/** Private, link-local and special IPv6 addresses, and those that carry a restricted IPv4 address. */
function isRestrictedIpv6(address) {
  const g = ipv6Groups(address);
  if (!g) return true; // not an address after all: never fetched
  const ipv4 = (high, low) => isRestrictedIpv4(`${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`);
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7, unique local
  if ((g[0] & 0xff80) === 0xfe80) return true; // fe80::/10 link-local and fec0::/10, the old site-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d), which :: and ::1 look like too.
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return ipv4(g[6], g[7]);
  if (g[0] === 0x64 && g[1] === 0xff9b) return g[2] === 1 || ipv4(g[6], g[7]); // NAT64; 64:ff9b:1::/48 is for local use
  if (g[0] === 0x2002) return ipv4(g[1], g[2]); // 6to4
  return false;
}

/**
 * Validates whether a hostname is a local domain, private IP, IPv6 loopback,
 * IPv6 ULA/link-local, or IPv4-mapped IPv6 address.
 * @param {string} rawHostname
 * @returns {boolean}
 */
function isRestrictedHost(rawHostname) {
  if (!rawHostname || typeof rawHostname !== 'string') return true;
  let hostname = rawHostname.toLowerCase().trim();

  // Strip enclosing brackets for IPv6 literals
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    hostname = hostname.slice(1, -1);
  }

  // Localhost aliases and private domain suffixes
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.lan') ||
    hostname.endsWith('.home.arpa')
  ) {
    return true;
  }

  if (hostname.includes(':')) return isRestrictedIpv6(hostname);

  // Canonical IPv4 check
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) {
    return isRestrictedIpv4(hostname);
  }

  return false;
}

/**
 * Resolves a hostname via DNS and verifies that none of its resolved addresses
 * point to loopback, private, link-local, or cloud metadata ranges.
 * Protects against DNS rebinding and wildcard domain SSRF.
 *
 * @param {string} hostname
 * @returns {Promise<void>}
 */
async function validateHostnameDns(hostname) {
  if (!hostname || typeof hostname !== 'string') return;
  // If hostname is already a literal IP, isRestrictedHost/isRestrictedIpv4 already evaluated it
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname) || hostname.includes(':')) {
    return;
  }

  let addresses;
  try {
    addresses = await dns.promises.lookup(hostname, { all: true });
  } catch (err) {
    // Fail closed: an unresolvable host is never fetched.
    throw new Error(`Could not resolve "${hostname}" (${err.code || 'DNS error'}).`);
  }

  for (const record of addresses) {
    const ip = record.address;
    if (record.family === 4) {
      if (isRestrictedIpv4(ip)) {
        throw new Error(`Access to hostname "${hostname}" is restricted because it resolves to private/local network address "${ip}".`);
      }
    } else if (record.family === 6) {
      if (isRestrictedHost(ip)) {
        throw new Error(`Access to hostname "${hostname}" is restricted because it resolves to private/local network address "${ip}".`);
      }
    }
  }
}

const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const iconv = require('iconv-lite');

const MAX_BODY_BYTES = 10 * 1024 * 1024; // 10 MB of decoded HTML is far beyond any article
const TOTAL_TIMEOUT_MS = 60000;

/**
 * Labels browsers read as another encoding (WHATWG Encoding Standard): a page that says
 * ISO-8859-1 or US-ASCII is decoded as windows-1252, so its curly quotes and dashes
 * (0x80-0x9f) are not turned into control characters.
 */
const WHATWG_ALIASES = new Map([
  ...['ansi_x3.4-1968', 'ascii', 'cp819', 'csisolatin1', 'ibm819', 'iso-8859-1', 'iso-ir-100', 'iso8859-1',
    'iso88591', 'iso_8859-1', 'iso_8859-1:1987', 'l1', 'latin1', 'us-ascii'].map((l) => [l, 'windows-1252']),
  ...['csisolatin5', 'iso-8859-9', 'iso-ir-148', 'iso8859-9', 'iso88599', 'iso_8859-9', 'iso_8859-9:1989', 'l5', 'latin5']
    .map((l) => [l, 'windows-1254']),
  ...['dos-874', 'iso-8859-11', 'iso8859-11', 'iso885911', 'tis-620'].map((l) => [l, 'windows-874']),
]);

/**
 * Turns a page's bytes into text in the encoding the page declares: a BOM, then the
 * Content-Type charset, then a <meta charset> or http-equiv tag near the top; UTF-8 when
 * none is given or iconv does not know the name.
 */
function decodeBody(buf, contentType) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8');
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return iconv.decode(buf.subarray(2), 'utf16le');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return iconv.decode(buf.subarray(2), 'utf16be');
  let charset = (/charset\s*=\s*["']?([\w.:-]+)/i.exec(String(contentType || '')) || [])[1];
  if (charset && /^utf-?16(le)?$/i.test(charset)) return iconv.decode(buf, 'utf16le');
  if (charset && /^utf-?16be$/i.test(charset)) return iconv.decode(buf, 'utf16be');
  if (!charset) {
    const head = buf.subarray(0, 4096).toString('latin1');
    charset = (/<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head) || [])[1];
    // A <meta> that says UTF-16 was readable as ASCII, so the page is not UTF-16 (HTML spec).
    if (charset && /^utf-?16/i.test(charset)) charset = 'utf-8';
  }
  charset = charset ? charset.toLowerCase() : 'utf-8';
  charset = WHATWG_ALIASES.get(charset) || charset;
  if (charset === 'utf-8' || charset === 'utf8' || !iconv.encodingExists(charset)) return buf.toString('utf8');
  return iconv.decode(buf, charset);
}

function addressIsRestricted(address, family) {
  return family === 4 || family === 'IPv4' ? isRestrictedIpv4(address) : isRestrictedHost(address);
}

/**
 * DNS lookup used for the actual connection. Every resolved address is checked, and the
 * socket connects to the address checked here, so a DNS answer that changes between a
 * validation step and the connection (DNS rebinding) cannot reach a private address.
 */
function guardedLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: options.family || 4 }];
    if (list.length === 0) return callback(new Error(`No addresses for ${hostname}`));
    for (const a of list) {
      if (addressIsRestricted(a.address, a.family)) {
        const e = new Error(`Access to hostname "${hostname}" is restricted because it resolves to private/local network address "${a.address}".`);
        e.code = 'ERESTRICTED';
        return callback(e);
      }
    }
    if (options.all) return callback(null, list);
    return callback(null, list[0].address, list[0].family);
  });
}

/**
 * GET with no automatic redirects, a connection pinned through guardedLookup,
 * a timeout, and a cap on the decoded body size.
 */
function pinnedGet(url, { headers = {}, timeoutMs = 12000, totalTimeoutMs = TOTAL_TIMEOUT_MS, maxBytes = MAX_BODY_BYTES, lookup = guardedLookup } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    // timeoutMs is an idle limit (no bytes for that long); a server that sends a byte every
    // few seconds would never trip it, so the whole request also has a total limit.
    let totalTimer = null;
    const settle = (fn) => (v) => { clearTimeout(totalTimer); fn(v); };
    resolve = settle(resolve);
    reject = settle(reject);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, {
      method: 'GET',
      headers: { ...headers, 'Accept-Encoding': 'gzip, deflate, br' },
      lookup,
      timeout: timeoutMs,
    }, (res) => {
      const status = res.statusCode || 0;
      const resHeaders = { get: (name) => {
        const v = res.headers[String(name).toLowerCase()];
        return Array.isArray(v) ? v.join(', ') : (v === undefined ? null : v);
      } };
      if (status >= 300 && status < 400) {
        res.resume();
        return resolve({ status, ok: false, headers: resHeaders, text: async () => '' });
      }
      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBytes) {
        res.destroy();
        return reject(new Error(`The webpage is too large (${declared} bytes; limit ${maxBytes}).`));
      }
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      let stream = res;
      if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      const chunks = [];
      let total = 0;
      stream.on('data', (c) => {
        total += c.length;
        if (total > maxBytes) {
          res.destroy();
          stream.destroy();
          reject(new Error(`The webpage is too large (more than ${maxBytes} bytes).`));
          return;
        }
        chunks.push(c);
      });
      stream.on('error', reject);
      stream.on('end', () => {
        const body = decodeBody(Buffer.concat(chunks), res.headers['content-type']);
        resolve({ status, ok: status >= 200 && status < 300, headers: resHeaders, text: async () => body });
      });
    });
    req.on('timeout', () => {
      const e = new Error('timeout');
      e.name = 'TimeoutError';
      req.destroy(e);
    });
    req.on('error', reject);
    totalTimer = setTimeout(() => {
      const e = new Error('timeout');
      e.name = 'TimeoutError';
      req.destroy(e);
      reject(e);
    }, totalTimeoutMs);
    req.end();
  });
}

class WebFetcher {
  constructor() {
    this.timeoutMs = 12000;
  }

  /**
   * Fetches an accessible web source safely
   * @param {string} rawUrl
   * @returns {Promise<{ success: boolean, url: string, finalUrl: string, statusCode: number, html: string, contentType: string }>}
   */
  async fetch(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') {
      throw new Error('A valid web URL is required.');
    }

    const trimmedUrl = rawUrl.trim();

    // 1. URL syntax validation
    let parsedUrl;
    try {
      parsedUrl = new URL(trimmedUrl);
    } catch {
      throw new Error(`Invalid URL format: "${trimmedUrl}". Must start with http:// or https://`);
    }

    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error(`Unsupported protocol: ${parsedUrl.protocol}. Only http:// and https:// are supported.`);
    }

    // 2. Security & SSRF Protection on initial host
    if (isRestrictedHost(parsedUrl.hostname)) {
      throw new Error(`Access to local or private network address "${parsedUrl.hostname}" is restricted for security.`);
    }
    await validateHostnameDns(parsedUrl.hostname);

    // 3. Wikipedia endpoint optimization
    // Wikipedia provides a dedicated semantic HTML endpoint that delivers high-quality content without nav/ads
    let fetchUrl = trimmedUrl;
    const wikiMatch = trimmedUrl.match(/^https?:\/\/([a-z]+)\.wikipedia\.org\/wiki\/([^#?]+)/i);
    if (wikiMatch) {
      const lang = wikiMatch[1];
      const title = wikiMatch[2];
      const restUrl = `https://${lang}.wikipedia.org/api/rest_v1/page/html/${title}`;
      try {
        const restResult = await this.executeFetch(restUrl);
        if (restResult.success) {
          return {
            ...restResult,
            url: trimmedUrl, // preserve user's canonical URL
          };
        }
      } catch {
        // Fall back to standard fetch below
      }
    }

    return this.executeFetch(fetchUrl);
  }

  async executeFetch(initialUrl) {
    let currentUrl = initialUrl;
    let redirectCount = 0;
    const MAX_REDIRECTS = 5;

    while (redirectCount <= MAX_REDIRECTS) {
      let parsed;
      try {
        parsed = new URL(currentUrl);
      } catch {
        throw new Error(`Invalid URL format: "${currentUrl}"`);
      }

      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`Unsupported protocol: ${parsed.protocol}. Only http:// and https:// are supported.`);
      }

      if (isRestrictedHost(parsed.hostname)) {
        throw new Error(`Access to local or private network address "${parsed.hostname}" is restricted for security.`);
      }
      await validateHostnameDns(parsed.hostname);

      let res;
      try {
        res = await pinnedGet(currentUrl, {
          headers: {
            'User-Agent': 'DunneLens/1.0 (Mozilla/5.0; Personal Research & Knowledge Acquisition)',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.7',
            'Accept-Language': 'en-US,en;q=0.9',
            'Cache-Control': 'no-cache',
          },
          timeoutMs: this.timeoutMs,
        });
      } catch (err) {
        if (err.name === 'TimeoutError' || err.name === 'AbortError') {
          throw new Error(`Connection timed out while reaching ${currentUrl}. The web server took too long to respond.`);
        }
        if (err.code === 'ERESTRICTED' || /too large/.test(err.message)) throw err;
        throw new Error(`Failed to reach ${currentUrl}: ${err.message}`);
      }

      // Handle HTTP redirects securely
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers.get('location');
        if (!location) {
          throw new Error(`Redirect status ${res.status} received without Location header from ${currentUrl}`);
        }
        redirectCount++;
        if (redirectCount > MAX_REDIRECTS) {
          throw new Error(`Too many redirects (exceeded limit of ${MAX_REDIRECTS}) while reaching ${initialUrl}`);
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      // 4. HTTP Status Code Boundary Handling
      if (!res.ok) {
        if (res.status === 401) {
          throw new Error(`Access restricted (401 Unauthorized): "${currentUrl}" requires login credentials or membership.`);
        }
        if (res.status === 403) {
          throw new Error(`Access forbidden (403 Forbidden): The website at "${currentUrl}" restricts automated access.`);
        }
        if (res.status === 404) {
          throw new Error(`Page not found (404): The requested webpage address does not exist.`);
        }
        if (res.status === 429) {
          throw new Error(`Rate limited (429): The destination website has temporarily limited access. Please wait a moment.`);
        }
        if (res.status >= 500) {
          throw new Error(`Destination server error (${res.status}): The remote website is experiencing issues.`);
        }
        throw new Error(`HTTP Error ${res.status}: Unable to fetch webpage.`);
      }

      // 5. Content-Type Validation
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('application/pdf')) {
        throw new Error('This web link points directly to a PDF file. Please use the "Import File" tab to upload or process PDFs.');
      }
      if (contentType.includes('application/epub+zip')) {
        throw new Error('This web link points directly to an EPUB file. Please use the "Import File" tab to process EPUBs.');
      }
      if (
        !contentType.includes('text/html') &&
        !contentType.includes('text/plain') &&
        !contentType.includes('application/xhtml+xml') &&
        !contentType.includes('text/xml')
      ) {
        throw new Error(`Unsupported content type "${contentType}". DunneLens acquires readable HTML web content.`);
      }

      const html = await res.text();
      if (!html || html.trim() === '') {
        throw new Error('The retrieved webpage was empty.');
      }

      // 6. Paywall & Login Detection in content
      const lowerHtml = html.toLowerCase();
      if (
        lowerHtml.includes('name="paywall" content="true"') ||
        lowerHtml.includes('article:content_tier" content="locked"') ||
        (lowerHtml.includes('this article is exclusive to subscribers') && html.length < 5000) ||
        (lowerHtml.includes('sign in to read the full story') && html.length < 4000)
      ) {
        throw new Error('Access boundary: This webpage appears to be behind a paywall or subscriber gate.');
      }

      return {
        success: true,
        url: initialUrl,
        finalUrl: currentUrl,
        statusCode: res.status,
        contentType,
        html,
      };
    }

    throw new Error(`Too many redirects while reaching ${initialUrl}`);
  }
}

const defaultFetcher = new WebFetcher();
defaultFetcher.isRestrictedHost = isRestrictedHost;
defaultFetcher.isRestrictedIpv4 = isRestrictedIpv4;
defaultFetcher.guardedLookup = guardedLookup;
defaultFetcher.pinnedGet = pinnedGet;
defaultFetcher.MAX_BODY_BYTES = MAX_BODY_BYTES;
defaultFetcher.decodeBody = decodeBody;

module.exports = defaultFetcher;

