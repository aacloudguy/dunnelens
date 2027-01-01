'use strict';
/**
 * Import fixes (review session 44, chunk 3).
 *
 * T1 a UTF-16 text file without a BOM (little- and big-endian) is decoded, not read as UTF-8
 *    with a NUL beside every letter
 * T2 a web page is decoded in the charset it declares (Content-Type, then <meta>)
 * T3 a server that keeps sending a byte now and then cannot hold a web fetch open forever:
 *    the fetch also has a total time limit
 * T4 "Largest file to import" applies to the next upload without a restart
 *
 * The DOCX and RTF half of this chunk is sidecars/python/tests/test_parse_docx_rtf.py.
 */

const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const http = require('node:http');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-import-fixes-'));
process.env.SETTINGS_FILE_PATH = path.join(tmp, 'settings.json');

const assert = require('node:assert/strict');
const iconv = require('iconv-lite');
const { decodeTextBuffer } = require('../services/ingestion/parsers/textParser');
const webFetcher = require('../services/web/webFetcher');
const settingsService = require('../services/settings/settingsService');

const listen = (handler) => new Promise((resolve) => {
  const s = http.createServer(handler);
  s.listen(0, '127.0.0.1', () => resolve(s));
});
const loopback = (hostname, options, cb) => (options.all
  ? cb(null, [{ address: '127.0.0.1', family: 4 }])
  : cb(null, '127.0.0.1', 4));

(async () => {
  let failed = 0;
  const test = async (name, fn) => {
    try {
      await fn();
      console.log(`  ✓ ${name}`);
    } catch (err) {
      failed++;
      console.error(`  ✗ ${name}\n    ${err.stack}`);
    }
  };

  console.log('=== IMPORT FIXES ===');

  await test('T1 UTF-16 without a BOM is decoded', () => {
    // Plain ASCII is the case that went wrong: its zero bytes are valid UTF-8.
    for (const text of ['The quiet harbour at dawn.\nSecond line.', 'The quiet harbour, café and all.']) {
      const le = iconv.encode(text, 'utf16le');
      const be = iconv.encode(text, 'utf16be');
      assert.equal(le[0] === 0xff && le[1] === 0xfe, false, 'fixture must have no BOM');
      assert.equal(decodeTextBuffer(le, { originalFilename: 'le.txt' }), text);
      assert.equal(decodeTextBuffer(be, { originalFilename: 'be.txt' }), text);
    }
    // Ordinary 8-bit text is not mistaken for UTF-16.
    assert.equal(decodeTextBuffer(Buffer.from('plain ascii text', 'utf8')), 'plain ascii text');
  });

  await test('T2 web pages are decoded in their declared charset', async () => {
    const pages = {
      '/header': { type: 'text/html; charset=windows-1252', body: iconv.encode('<html><body><p>Café crème — naïve</p></body></html>', 'windows-1252') },
      '/meta': { type: 'text/html', body: iconv.encode('<html><head><meta charset="Shift_JIS"></head><body><p>日本語の本</p></body></html>', 'shiftjis') },
      '/plain': { type: 'text/html', body: Buffer.from('<html><body><p>Ünïcode</p></body></html>', 'utf8') },
      // Says Latin-1 but has windows-1252 quotes and dashes, as browsers expect (WHATWG).
      '/latin1': { type: 'text/html; charset=ISO-8859-1', body: iconv.encode('<html><body><p>“Quoted” – café</p></body></html>', 'windows-1252') },
      '/ascii': { type: 'text/html', body: iconv.encode('<html><head><meta charset="us-ascii"></head><body><p>it’s</p></body></html>', 'windows-1252') },
    };
    const server = await listen((req, res) => {
      const p = pages[req.url];
      res.writeHead(200, { 'Content-Type': p.type });
      res.end(p.body);
    });
    const base = `http://example.test:${server.address().port}`;
    try {
      const get = async (u) => (await webFetcher.pinnedGet(base + u, { lookup: loopback })).text();
      assert.match(await get('/header'), /Café crème — naïve/);
      assert.match(await get('/meta'), /日本語の本/);
      assert.match(await get('/plain'), /Ünïcode/);
      assert.match(await get('/latin1'), /“Quoted” – café/);
      assert.match(await get('/ascii'), /it’s/);
    } finally {
      server.close();
    }
  });

  await test('T3 a slow drip cannot outlast the total time limit', async () => {
    let timer;
    const server = await listen((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      timer = setInterval(() => res.write('.'), 100);
    });
    const started = Date.now();
    try {
      let guard;
      const fetching = webFetcher.pinnedGet(`http://example.test:${server.address().port}/`, {
        lookup: loopback, timeoutMs: 1000, totalTimeoutMs: 1500,
      });
      const stuck = new Promise((resolve) => { guard = setTimeout(() => resolve('still running'), 5000); });
      const outcome = await Promise.race([fetching.then(() => 'finished', (e) => e), stuck]);
      clearTimeout(guard);
      assert.equal(outcome?.name, 'TimeoutError', `expected a timeout, got ${outcome}`);
      assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
    } finally {
      clearInterval(timer);
      server.closeAllConnections();
      server.close();
    }
  });

  await test('T4 the import size cap applies without a restart', async () => {
    // The real upload route; the queue is stubbed so nothing is imported.
    const importQueueService = require('../services/ingestion/importQueueService');
    const realEnqueue = importQueueService.enqueueFile;
    let received = null;
    importQueueService.enqueueFile = async ({ file }) => { received = file.size; return { id: 'stub' }; };
    const app = require('../server');
    const server = await listen(app);
    const base = `http://127.0.0.1:${server.address().port}`;
    const size = 60 * 1024 * 1024;
    const send = () => {
      const form = new FormData();
      // Unique bytes each run, so the duplicate check never answers instead.
      const body = Buffer.alloc(size, 0x61);
      body.write(`${Date.now()}-${Math.random()}`);
      form.append('files', new Blob([body]), 'big.txt');
      return fetch(`${base}/api/import/queue/files`, { method: 'POST', body: form });
    };
    try {
      settingsService.update({ importMaxSizeMB: 50 });
      let res = await send();
      assert.equal(res.status, 400);
      assert.equal((await res.json()).code, 'LIMIT_FILE_SIZE');
      assert.equal(received, null);

      settingsService.update({ importMaxSizeMB: 100 });
      res = await send();
      assert.equal(res.status, 201, 'the raised cap must apply to the next upload');
      assert.equal(received, size);
    } finally {
      importQueueService.enqueueFile = realEnqueue;
      server.close();
    }
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  if (failed) {
    console.error(`\n${failed} test(s) failed`);
    process.exit(1);
  }
  console.log('\nAll import fix tests passed.');
  process.exit(0);
})();
