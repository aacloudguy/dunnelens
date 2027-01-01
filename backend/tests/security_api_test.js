'use strict';

/**
 * Phase 1 API hardening: token auth, Host/Origin guards, JSON-only bodies, removed dev
 * endpoints, saved-key binding in test-connection, cover path confinement, EPUB limits,
 * and the web fetcher's body cap. All keys and data are dummies; no external network.
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const TOKEN = 'a'.repeat(64);
process.env.SETTINGS_FILE_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dl-sec-')), 'settings.json');

const app = require('../server');
const settingsService = require('../services/settings/settingsService');
const { resolveInside, sanitizeCoverPath } = require('../utils/safePaths');
const { assertSafeArchive } = require('../services/ingestion/parsers/epubParser');
const webFetcher = require('../services/web/webFetcher');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

function request(port, { method = 'GET', urlPath = '/api/health', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

(async () => {
  console.log('=== security_api_test.js ===');
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const auth = { Authorization: `Bearer ${TOKEN}` };

  try {
    process.env.DUNNELENS_TOKEN = TOKEN;

    await test('token required on API routes; health exempt', async () => {
      assert.strictEqual((await request(port, { urlPath: '/api/health' })).status, 200);
      assert.strictEqual((await request(port, { urlPath: '/api/settings' })).status, 401);
      assert.strictEqual((await request(port, { urlPath: '/api/settings', headers: { Authorization: 'Bearer wrong' } })).status, 401);
      assert.strictEqual((await request(port, { urlPath: '/api/settings', headers: auth })).status, 200);
    });

    await test('SSE may pass the token as ?t= only with Accept: text/event-stream', async () => {
      const plain = await request(port, { urlPath: `/api/settings?t=${TOKEN}` });
      assert.strictEqual(plain.status, 401);
    });

    await test('CORS preflight is not blocked by token auth', async () => {
      const r = await request(port, {
        method: 'OPTIONS', urlPath: '/api/settings',
        headers: { Origin: 'tauri://localhost', 'Access-Control-Request-Method': 'PUT' },
      });
      assert.ok(r.status === 204 || r.status === 200, `preflight status ${r.status}`);
    });

    await test('non-loopback Host is rejected (DNS rebinding)', async () => {
      const r = await request(port, { urlPath: '/api/health', headers: { Host: 'evil.example.com' } });
      assert.strictEqual(r.status, 403);
    });

    await test('foreign Origin is rejected even with a simple form post', async () => {
      const r = await request(port, {
        method: 'POST', urlPath: '/api/settings/reset',
        headers: { ...auth, Origin: 'https://evil.example.com', 'Content-Type': 'text/plain', 'Content-Length': 2 },
        body: 'x=',
      });
      assert.strictEqual(r.status, 403);
    });

    await test('form-encoded and text bodies are refused (415)', async () => {
      for (const type of ['application/x-www-form-urlencoded', 'text/plain', 'multipart/form-data; boundary=x']) {
        const r = await request(port, {
          method: 'PUT', urlPath: '/api/settings',
          headers: { ...auth, 'Content-Type': type, 'Content-Length': 5 },
          body: 'a=b&c',
        });
        assert.strictEqual(r.status, 415, `${type} -> ${r.status}`);
      }
    });

    await test('removed endpoints are gone', async () => {
      const reset = await request(port, { method: 'POST', urlPath: '/api/dev/reset', headers: auth });
      assert.strictEqual(reset.status, 404);
      const legacy = await request(port, {
        method: 'POST', urlPath: '/generate-summary',
        headers: { ...auth, 'Content-Type': 'application/json', 'Content-Length': 2 }, body: '{}',
      });
      assert.strictEqual(legacy.status, 404);
    });

    await test('test-connection never sends the saved key to a caller-supplied URL', async () => {
      // A listener standing in for an attacker-chosen host records any Authorization header.
      let seenAuth = null;
      const trap = http.createServer((req, res) => {
        seenAuth = req.headers.authorization || seenAuth;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"data":[]}');
      });
      await new Promise((r) => trap.listen(0, '127.0.0.1', r));
      const trapUrl = `http://127.0.0.1:${trap.address().port}/v1`;
      try {
        settingsService.update({ local: { baseUrl: 'http://127.0.0.1:11434/v1', apiKey: 'sk-test-0000-saved-local' } });
        const payload = JSON.stringify({ provider: 'local', baseUrl: trapUrl });
        const r = await request(port, {
          method: 'POST', urlPath: '/api/settings/test-connection',
          headers: { ...auth, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
          body: payload,
        });
        assert.strictEqual(r.status, 200);
        assert.strictEqual(seenAuth, null, 'saved key must not reach a different URL');
        // Sending the masked key back must not unlock it for a foreign URL either.
        const masked = settingsService.maskSecret('sk-test-0000-saved-local');
        const p2 = JSON.stringify({ provider: 'local', baseUrl: trapUrl, apiKey: masked });
        await request(port, {
          method: 'POST', urlPath: '/api/settings/test-connection',
          headers: { ...auth, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(p2) },
          body: p2,
        });
        assert.strictEqual(seenAuth, null, 'masked key must not unlock the saved key for another URL');
      } finally {
        trap.close();
      }
    });

    await test('settings responses never contain a full key', async () => {
      settingsService.update({ openrouter: { apiKey: 'sk-test-0000-openrouter-secret' } });
      const r = await request(port, { urlPath: '/api/settings', headers: auth });
      assert.ok(!r.body.includes('sk-test-0000-openrouter-secret'));
      assert.ok(!r.body.includes('sk-test-0000-saved-local'));
    });

    await test('settings.json is owner-only (POSIX)', async () => {
      if (process.platform === 'win32') return;
      await new Promise((r) => setTimeout(r, 300)); // saves are async
      const mode = fs.statSync(process.env.SETTINGS_FILE_PATH).mode & 0o777;
      assert.strictEqual(mode, 0o600, `mode ${mode.toString(8)}`);
    });
  } finally {
    delete process.env.DUNNELENS_TOKEN;
    server.close();
  }

  await test('auth is off when no token is configured (dev/test mode)', async () => {
    const s2 = http.createServer(app);
    await new Promise((r) => s2.listen(0, '127.0.0.1', r));
    try {
      assert.strictEqual((await request(s2.address().port, { urlPath: '/api/settings' })).status, 200);
    } finally {
      s2.close();
    }
  });

  await test('cover paths: only covers/<file> or data:image survive', async () => {
    assert.strictEqual(sanitizeCoverPath('covers/abc-1.png'), 'covers/abc-1.png');
    assert.strictEqual(sanitizeCoverPath('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');
    for (const bad of ['/etc/passwd', '../../x', 'covers/../../x', 'C:\\Windows\\win.ini', 'covers/a/b.png', 'file:///x', 42, null]) {
      assert.strictEqual(sanitizeCoverPath(bad), '', String(bad));
    }
    const base = path.join(os.tmpdir(), 'dl-base');
    assert.strictEqual(resolveInside(base, '../x'), null);
    assert.strictEqual(resolveInside(base, '/abs'), null);
    assert.strictEqual(resolveInside(base, 'ok.png'), path.join(base, 'ok.png'));
  });

  await test('EPUB zip-bomb limits', async () => {
    const entry = (name, size, compressedSize) => ({ entryName: name, header: { size, compressedSize } });
    assert.doesNotThrow(() => assertSafeArchive([entry('a.xhtml', 50_000, 10_000)]));
    assert.throws(() => assertSafeArchive([entry('bomb.xhtml', 90 * 1024 * 1024, 1000)]), /compression ratio/);
    assert.throws(() => assertSafeArchive([entry('huge.bin', 200 * 1024 * 1024, 150 * 1024 * 1024)]), /too large/);
    assert.throws(() => assertSafeArchive(Array.from({ length: 10001 }, (_, i) => entry(`f${i}`, 1, 1))), /too many/);
  });

  await test('web fetcher refuses private addresses at connect time and caps bodies', async () => {
    await new Promise((resolve, reject) => {
      webFetcher.guardedLookup('localhost', {}, (err) => {
        try { assert.ok(err && err.code === 'ERESTRICTED'); resolve(); } catch (e) { reject(e); }
      });
    });
    const big = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('x'.repeat(2048));
    });
    await new Promise((r) => big.listen(0, '127.0.0.1', r));
    try {
      const permissive = (host, opts, cb) => (opts.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4));
      await assert.rejects(
        webFetcher.pinnedGet(`http://127.0.0.1:${big.address().port}/`, { maxBytes: 1024, lookup: permissive }),
        /too large/,
      );
      const ok = await webFetcher.pinnedGet(`http://127.0.0.1:${big.address().port}/`, { maxBytes: 4096, lookup: permissive });
      assert.strictEqual((await ok.text()).length, 2048);
    } finally {
      big.close();
    }
  });

  console.log(`Passed: ${passed}\nFailed: 0`);
  process.exit(0);
})().catch((err) => {
  console.error('❌ SECURITY API TEST FAILED:', err);
  process.exit(1);
});
