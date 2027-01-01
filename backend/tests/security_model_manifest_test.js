/**
 * backend/tests/security_model_manifest_test.js
 *
 * Model supply-chain guard (backend/config/models.json + services/resourceManager.js +
 * services/modelDownloadSecurity.js). No network: fetch is stubbed, and the one real HTTP
 * server used here must never receive a request.
 *
 * Validates:
 * - T1: every installable manifest file is https://huggingface.co/<repo>/resolve/<40-hex>/<path>
 *       with a 64-hex sha256 and a positive size; no r2.dev / unpinned entries remain
 * - T2: deprecated entries (paddleocr) are not installable and are refused
 * - T3: verified download through an allowlisted CDN redirect installs all files, leaves no
 *       staging/.part files, and records revision + hashes in manifest.lock.json
 * - T4: SHA-256 mismatch is refused and leaves no file (target, staging, .part)
 * - T5: oversize body (more bytes than pinned) is refused mid-stream and leaves no file
 * - T6: non-HF URL (r2.dev, local http server) is refused before any request is made
 * - T7: redirect to a non-allowlisted host or to plain http is refused, no file left
 * - T8: entry with sha256 null is refused before any request is made
 * - T9: a failed re-download does not damage an existing install directory
 * - T10: cancellation mid-stream throws AbortError and removes the staging dir
 * - T11: host allowlist unit checks
 */

'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { ResourceManager } = require('../services/resourceManager');
const sec = require('../services/modelDownloadSecurity');

const REV = 'a'.repeat(40);
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function fixtureModel(id, files, overrides = {}) {
  const repo = 'test-org/test-model';
  return {
    id,
    name: id,
    required: true,
    format: 'hf-files',
    repo,
    revision: REV,
    targetSubdir: `sentence_transformers/models--test--${id}`,
    sizeBytes: files.reduce((s, f) => s + f.body.length, 0),
    files: files.map((f) => ({
      path: f.path,
      size: f.size !== undefined ? f.size : f.body.length,
      sha256: f.sha256 !== undefined ? f.sha256 : sha(f.body),
      url: f.url || `https://huggingface.co/${repo}/resolve/${REV}/${f.path}`,
    })),
    ...overrides,
  };
}

/** Stub fetch: maps URL -> handler(url, init) returning a Response. Records calls. */
function makeFetch(routes) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    for (const [prefix, handler] of routes) {
      if (url.startsWith(prefix)) return handler(url, init);
    }
    return new Response('not found', { status: 404 });
  };
  impl.calls = calls;
  return impl;
}

function bytesResponse(buf, { contentLength = true } = {}) {
  const headers = { 'content-type': 'application/octet-stream' };
  if (contentLength) headers['content-length'] = String(buf.length);
  return new Response(buf, { status: 200, headers });
}

function redirect(location, status = 302) {
  return new Response(null, { status, headers: { location } });
}

function listFilesRecursive(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFilesRecursive(p));
    else out.push(p);
  }
  return out;
}

async function expectReject(promise, code, label) {
  let caught = null;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `${label}: expected rejection`);
  if (code) assert.strictEqual(caught.code, code, `${label}: expected code ${code}, got ${caught.code} (${caught.message})`);
  return caught;
}

async function run() {
  console.log('=== RUNNING SECURITY MODEL MANIFEST TEST SUITE ===');
  let passed = 0;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dunnelens_model_manifest_'));

  try {
    // ------------------------------------------------------------------
    console.log('[T1] Manifest entries are pinned HF URLs with sha256 + size...');
    const manifestPath = path.join(__dirname, '..', 'config', 'models.json');
    const raw = fs.readFileSync(manifestPath, 'utf8');
    assert.ok(!/r2\.dev/i.test(raw), 'manifest must not reference r2.dev');
    const manifest = JSON.parse(raw);
    const installable = manifest.models.filter((m) => !m.deprecated);
    assert.ok(installable.length >= 3, 'bge-m3, bge-reranker and kokoro must be installable');
    for (const id of ['bge-m3', 'bge-reranker', 'kokoro']) {
      assert.ok(installable.find((m) => m.id === id), `${id} must be present and installable`);
    }
    let fileCount = 0;
    for (const m of installable) {
      assert.deepStrictEqual(sec.validateModelEntry(m), [], `${m.id} must validate`);
      assert.match(m.revision, /^[0-9a-f]{40}$/);
      assert.strictEqual(m.sizeBytes, m.files.reduce((s, f) => s + f.size, 0), `${m.id} sizeBytes = sum(files)`);
      for (const f of m.files) {
        const u = new URL(f.url);
        assert.strictEqual(u.protocol, 'https:', `${f.url} must be https`);
        assert.strictEqual(u.hostname, 'huggingface.co', `${f.url} must be on huggingface.co`);
        assert.match(f.url, new RegExp(`^https://huggingface\\.co/${m.repo}/resolve/[0-9a-f]{40}/`));
        assert.ok(f.url.includes(`/resolve/${m.revision}/`), `${f.url} must use the pinned revision`);
        assert.match(f.sha256, /^[0-9a-f]{64}$/, `${m.id}/${f.path} sha256`);
        assert.ok(Number.isSafeInteger(f.size) && f.size > 0, `${m.id}/${f.path} size`);
        fileCount++;
      }
      for (const marker of m.markerFiles || []) {
        assert.ok(m.files.some((f) => f.path === marker), `${m.id}: marker ${marker} must be a pinned file`);
      }
    }
    // Weight files the sidecar loaders read must be pinned.
    const weight = (id, p) => installable.find((m) => m.id === id).files.find((f) => f.path === p);
    assert.ok(weight('bge-m3', 'pytorch_model.bin') || weight('bge-m3', 'model.safetensors'));
    assert.ok(weight('bge-reranker', 'model.safetensors'));
    assert.ok(weight('kokoro', 'kokoro-v1_0.pth'));
    for (const v of ['af_heart', 'am_adam', 'bf_alice', 'bm_george']) {
      assert.ok(weight('kokoro', `voices/${v}.pt`), `kokoro voice ${v} pinned`);
    }
    // Intel Macs (engine onnx): the files onnxmodels.py and the Kokoro ONNX path read.
    assert.ok(weight('bge-m3-onnx', 'onnx/model.onnx') && weight('bge-m3-onnx', 'onnx/model.onnx_data'));
    assert.ok(weight('bge-m3-onnx', 'onnx/tokenizer.json'));
    assert.ok(weight('bge-reranker-onnx', 'onnx/model.onnx') && weight('bge-reranker-onnx', 'onnx/model.onnx_data'));
    assert.ok(!weight('bge-reranker-onnx', 'onnx/model_int8.onnx'), 'int8 reranker failed the precision check');
    assert.ok(weight('kokoro-onnx', 'onnx/model.onnx') && weight('kokoro-onnx', 'tokenizer.json'));
    for (const v of ['af_heart', 'am_adam', 'bf_alice', 'bm_george']) {
      assert.ok(weight('kokoro-onnx', `voices/${v}.bin`), `kokoro-onnx voice ${v} pinned`);
    }
    // Each engine gets exactly one embedder, reranker and voice model.
    for (const engine of ['torch', 'onnx']) {
      const ids = installable.filter((m) => !m.engine || m.engine === engine).map((m) => m.id).sort();
      const want = engine === 'torch' ? ['bge-m3', 'bge-reranker', 'kokoro'] : ['bge-m3-onnx', 'bge-reranker-onnx', 'kokoro-onnx'];
      assert.deepStrictEqual(ids, want, `${engine} engine models`);
    }
    for (const m of manifest.models) {
      assert.ok(m.engine === undefined || m.engine === 'torch' || m.engine === 'onnx', `${m.id}: engine must be torch or onnx`);
    }
    passed++;
    console.log(`✓ T1 PASS: ${installable.length} models / ${fileCount} files pinned to HF commits with SHA-256.`);

    // ------------------------------------------------------------------
    console.log('[T1b] The engine picks which entries a ResourceManager sees...');
    const { activeEngine } = require('../services/resourceManager');
    assert.strictEqual(activeEngine({}, 'darwin', 'arm64'), 'torch');
    assert.strictEqual(activeEngine({}, 'darwin', 'x64'), 'onnx');
    assert.strictEqual(activeEngine({}, 'win32', 'x64'), 'torch');
    assert.strictEqual(activeEngine({}, 'linux', 'x64'), 'torch');
    assert.strictEqual(activeEngine({ DUNNELENS_ENGINE: ' ONNX ' }, 'darwin', 'arm64'), 'onnx');
    assert.strictEqual(activeEngine({ DUNNELENS_ENGINE: 'torch' }, 'darwin', 'x64'), 'torch');
    assert.strictEqual(activeEngine({ DUNNELENS_ENGINE: 'bogus' }, 'linux', 'x64'), 'torch');
    const savedEngine = process.env.DUNNELENS_ENGINE;
    try {
      for (const engine of ['torch', 'onnx']) {
        process.env.DUNNELENS_ENGINE = engine;
        const rm = new ResourceManager(path.join(base, `t1b-${engine}`), { fetchImpl: makeFetch([]) });
        const ids = rm.manifest.models.map((m) => m.id);
        assert.ok(ids.includes('paddleocr'), 'untagged entries are kept');
        assert.ok(rm.manifest.models.every((m) => !m.engine || m.engine === engine), `${engine}: only its own entries`);
        assert.strictEqual(ids.includes('bge-m3-onnx'), engine === 'onnx');
        assert.strictEqual(ids.includes('bge-m3'), engine === 'torch');
        rm.isOnline = async () => false;
        const st = await rm.getStatus();
        assert.deepStrictEqual(st.models.map((m) => m.id), ids, 'status lists only this engine\'s models');
      }
    } finally {
      if (savedEngine === undefined) delete process.env.DUNNELENS_ENGINE;
      else process.env.DUNNELENS_ENGINE = savedEngine;
    }
    passed++;
    console.log('✓ T1b PASS: torch and onnx installs see only their own models.');

    // ------------------------------------------------------------------
    console.log('[T2] Deprecated entries are refused...');
    for (const m of manifest.models.filter((x) => x.deprecated)) {
      assert.notDeepStrictEqual(sec.validateModelEntry(m), [], `${m.id} must not validate`);
      assert.strictEqual(m.required, false, `${m.id}: deprecated entries must not be required`);
      const fetchImpl = makeFetch([]);
      const rm = new ResourceManager(path.join(base, 't2'), { fetchImpl });
      await expectReject(rm.downloadModel(m), 'MANIFEST_REJECTED', `${m.id} downloadModel`);
      rm.isOnline = async () => true;
      await expectReject(rm.startDownloads([m.id]), 'MANIFEST_REJECTED', `${m.id} startDownloads`);
      assert.strictEqual(fetchImpl.calls.length, 0, 'no request for deprecated entries');
      const st = (await (async () => { rm.isOnline = async () => false; return rm.getStatus(); })())
        .models.find((x) => x.id === m.id);
      assert.strictEqual(st.installable, false);
      assert.strictEqual(st.deprecated, true);
    }
    passed++;
    console.log('✓ T2 PASS: Deprecated entries cannot be installed.');

    // ------------------------------------------------------------------
    console.log('[T3] Verified download via allowlisted CDN redirect...');
    {
      const body1 = Buffer.from('{"architectures":["XLMRobertaModel"]}');
      const body2 = crypto.randomBytes(300 * 1024);
      const model = fixtureModel('happy', [
        { path: 'config.json', body: body1 },
        { path: '1_Pooling/config.json', body: body1 },
        { path: 'model.safetensors', body: body2 },
      ]);
      const fetchImpl = makeFetch([
        ['https://huggingface.co/test-org/test-model/resolve/', (url) => {
          if (url.endsWith('/model.safetensors')) return redirect('https://us.aws.cdn.hf.co/xet-bridge-us/abc?sig=1');
          if (url.endsWith('/1_Pooling/config.json')) return redirect('/api/resolve-cache/pool', 307);
          return bytesResponse(body1);
        }],
        ['https://huggingface.co/api/resolve-cache/pool', () => bytesResponse(body1)],
        ['https://us.aws.cdn.hf.co/', () => bytesResponse(body2, { contentLength: false })],
      ]);
      const dir = path.join(base, 't3');
      const rm = new ResourceManager(dir, { fetchImpl });
      await rm.downloadModel(model);
      const target = path.join(dir, model.targetSubdir);
      assert.ok(fs.readFileSync(path.join(target, 'model.safetensors')).equals(body2));
      assert.ok(fs.readFileSync(path.join(target, '1_Pooling', 'config.json')).equals(body1));
      assert.strictEqual(rm.isModelInstalled(model), true);
      assert.deepStrictEqual(listFilesRecursive(path.join(dir, '.staging')), [], 'no staging leftovers');
      assert.ok(fetchImpl.calls.every((c) => c.init.redirect === 'manual'), 'redirects must be handled manually');
      const lock = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.lock.json'), 'utf8'));
      assert.strictEqual(lock.models.happy.revision, REV);
      assert.strictEqual(lock.models.happy.sha256, sha(body2));
      assert.strictEqual(lock.models.happy.files.length, 3);
      assert.strictEqual(rm.modelStates.get('happy').status, 'installed');
    }
    passed++;
    console.log('✓ T3 PASS: Files verified, promoted atomically, lockfile records revision + hashes.');

    // ------------------------------------------------------------------
    console.log('[T4] SHA-256 mismatch is refused and leaves no file...');
    {
      const good = Buffer.from('trusted weights');
      const evil = Buffer.from('evil!!! weights'); // same length, different bytes
      const model = fixtureModel('mismatch', [
        { path: 'config.json', body: Buffer.from('{}') },
        { path: 'model.safetensors', body: good },
      ]);
      const fetchImpl = makeFetch([
        ['https://huggingface.co/', (url) => (url.endsWith('model.safetensors') ? bytesResponse(evil) : bytesResponse(Buffer.from('{}')))],
      ]);
      const dir = path.join(base, 't4');
      const rm = new ResourceManager(dir, { fetchImpl });
      const sse = [];
      rm.addSSEClient({ write: (p) => sse.push(p) });
      await expectReject(rm.downloadModel(model), 'INTEGRITY_MISMATCH', 'mismatch');
      assert.strictEqual(fs.existsSync(path.join(dir, model.targetSubdir)), false, 'target dir must not exist');
      assert.deepStrictEqual(listFilesRecursive(path.join(dir, '.staging')), [], 'staging must be empty');
      assert.strictEqual(rm.isModelInstalled(model), false);
      assert.strictEqual(rm.modelStates.get('mismatch').status, 'error');
      assert.ok(sse.some((p) => p.startsWith('event: error') && p.includes('INTEGRITY_MISMATCH')), 'SSE error emitted');
    }
    passed++;
    console.log('✓ T4 PASS: Tampered bytes refused, nothing left on disk.');

    // ------------------------------------------------------------------
    console.log('[T5] Oversize body is refused mid-stream...');
    {
      const pinned = Buffer.from('0123456789');
      const model = fixtureModel('oversize', [{ path: 'model.safetensors', body: pinned }]);
      const fetchImpl = makeFetch([
        ['https://huggingface.co/', () => bytesResponse(Buffer.alloc(1024 * 1024, 1), { contentLength: false })],
      ]);
      const dir = path.join(base, 't5');
      const rm = new ResourceManager(dir, { fetchImpl });
      await expectReject(rm.downloadModel(model), 'INTEGRITY_MISMATCH', 'oversize');
      assert.deepStrictEqual(listFilesRecursive(dir).filter((p) => !p.endsWith('manifest.lock.json')), []);

      // Declared Content-Length that disagrees with the pin is refused before writing.
      const fetch2 = makeFetch([['https://huggingface.co/', () => bytesResponse(Buffer.alloc(11, 1))]]);
      const rm2 = new ResourceManager(path.join(base, 't5b'), { fetchImpl: fetch2 });
      await expectReject(rm2.downloadModel(model), 'INTEGRITY_MISMATCH', 'content-length');
      assert.deepStrictEqual(listFilesRecursive(path.join(base, 't5b')), []);
    }
    passed++;
    console.log('✓ T5 PASS: Size pin enforced.');

    // ------------------------------------------------------------------
    console.log('[T6] Non-HF URLs are refused before any request...');
    {
      let serverHits = 0;
      const server = http.createServer((req, res) => {
        serverHits++;
        res.end('payload');
      });
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      const port = server.address().port;
      try {
        const body = Buffer.from('payload');
        for (const url of [
          `http://127.0.0.1:${port}/model.safetensors`,
          'https://pub-b48030b9edf8433588f07910f328da52.r2.dev/bge-m3.tar.gz',
          `https://huggingface.co.evil.example/test-org/test-model/resolve/${REV}/model.safetensors`,
          `https://huggingface.co/other-org/other/resolve/${REV}/model.safetensors`, // repo mismatch
          'https://huggingface.co/test-org/test-model/resolve/main/model.safetensors', // unpinned
        ]) {
          const model = fixtureModel('nonhf', [{ path: 'model.safetensors', body, url }]);
          const fetchImpl = makeFetch([]);
          const rm = new ResourceManager(path.join(base, 't6'), { fetchImpl });
          await expectReject(rm.downloadModel(model), 'MANIFEST_REJECTED', url);
          assert.strictEqual(fetchImpl.calls.length, 0, `no request for ${url}`);
        }
        // The low-level downloader refuses non-HF origins on its own as well (real fetch).
        await expectReject(
          sec.downloadVerifiedFile({
            url: `http://127.0.0.1:${port}/x`,
            destPath: path.join(base, 't6', 'x.bin'),
            expectedSha256: sha(body),
            expectedSize: body.length,
          }),
          'URL_REJECTED',
          'downloadVerifiedFile localhost'
        );
        assert.strictEqual(serverHits, 0, 'local server must never be contacted');
        assert.strictEqual(fs.existsSync(path.join(base, 't6', 'x.bin')), false);
        assert.strictEqual(fs.existsSync(path.join(base, 't6', 'x.bin.part')), false);
      } finally {
        server.close();
      }
    }
    passed++;
    console.log('✓ T6 PASS: Non-HF / unpinned URLs refused without a request.');

    // ------------------------------------------------------------------
    console.log('[T7] Redirects to non-allowlisted hosts / http are refused...');
    {
      const body = Buffer.from('weights');
      for (const loc of [
        'https://evil.example/payload',
        'http://us.aws.cdn.hf.co/xet-bridge-us/abc', // https downgrade
        'https://pub-b48030b9edf8433588f07910f328da52.r2.dev/x',
        'https://cdn.hf.co.evil.example/x',
      ]) {
        const model = fixtureModel('redir', [{ path: 'model.safetensors', body }]);
        let followed = false;
        const fetchImpl = makeFetch([
          ['https://huggingface.co/', () => redirect(loc)],
          ['', () => { followed = true; return bytesResponse(body); }],
        ]);
        const dir = path.join(base, 't7');
        const rm = new ResourceManager(dir, { fetchImpl });
        await expectReject(rm.downloadModel(model), 'URL_REJECTED', loc);
        assert.strictEqual(followed, false, `must not follow ${loc}`);
        assert.strictEqual(fs.existsSync(path.join(dir, model.targetSubdir)), false);
        assert.deepStrictEqual(listFilesRecursive(path.join(dir, '.staging')), []);
      }
      // Redirect loops are bounded.
      const model = fixtureModel('loop', [{ path: 'model.safetensors', body }]);
      const loopFetch = makeFetch([['https://huggingface.co/', (u) => redirect(u)]]);
      const rmLoop = new ResourceManager(path.join(base, 't7loop'), { fetchImpl: loopFetch });
      await expectReject(rmLoop.downloadModel(model), 'URL_REJECTED', 'redirect loop');
      assert.ok(loopFetch.calls.length <= sec.MAX_REDIRECTS + 1);
    }
    passed++;
    console.log('✓ T7 PASS: Redirect host allowlist enforced.');

    // ------------------------------------------------------------------
    console.log('[T8] Missing sha256 is refused...');
    {
      const body = Buffer.from('weights');
      for (const bad of [null, '', 'abc', 'G'.repeat(64)]) {
        const model = fixtureModel('nosha', [{ path: 'model.safetensors', body, sha256: bad }]);
        const fetchImpl = makeFetch([['https://huggingface.co/', () => bytesResponse(body)]]);
        const rm = new ResourceManager(path.join(base, 't8'), { fetchImpl });
        await expectReject(rm.downloadModel(model), 'MANIFEST_REJECTED', `sha256=${bad}`);
        assert.strictEqual(fetchImpl.calls.length, 0);
      }
      // Legacy tarball-style entry (format tar.gz, sha256 null) is refused.
      const legacy = {
        id: 'legacy', format: 'tar.gz', sha256: null, required: true,
        url: 'https://pub-b48030b9edf8433588f07910f328da52.r2.dev/bge-m3.tar.gz',
        targetSubdir: 'sentence_transformers/models--BAAI--bge-m3', markerFiles: ['config.json'],
      };
      const fetchImpl = makeFetch([]);
      const rm = new ResourceManager(path.join(base, 't8'), { fetchImpl });
      await expectReject(rm.downloadModel(legacy), 'MANIFEST_REJECTED', 'legacy tar.gz');
      assert.strictEqual(fetchImpl.calls.length, 0);
      // Unsafe file paths are refused.
      const trav = fixtureModel('trav', [{ path: '../../evil.py', body }]);
      await expectReject(new ResourceManager(path.join(base, 't8'), { fetchImpl }).downloadModel(trav), 'MANIFEST_REJECTED', 'path traversal');
    }
    passed++;
    console.log('✓ T8 PASS: Unpinned / legacy / traversal entries refused.');

    // ------------------------------------------------------------------
    console.log('[T9] Failed re-download leaves an existing install untouched...');
    {
      const dir = path.join(base, 't9');
      const model = fixtureModel('keep', [{ path: 'model.safetensors', body: Buffer.from('new-weights') }]);
      const target = path.join(dir, model.targetSubdir);
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'model.safetensors'), 'old');
      const fetchImpl = makeFetch([['https://huggingface.co/', () => bytesResponse(Buffer.from('bad-weights'))]]);
      const rm = new ResourceManager(dir, { fetchImpl });
      await expectReject(rm.downloadModel(model), 'INTEGRITY_MISMATCH', 'redownload');
      assert.strictEqual(fs.readFileSync(path.join(target, 'model.safetensors'), 'utf8'), 'old');
    }
    passed++;
    console.log('✓ T9 PASS: Existing install preserved on failure.');

    // ------------------------------------------------------------------
    console.log('[T10] Cancellation mid-stream cleans up...');
    {
      const dir = path.join(base, 't10');
      const model = fixtureModel('cancel', [{ path: 'model.safetensors', body: Buffer.alloc(1000000, 7) }]);
      const fetchImpl = makeFetch([['https://huggingface.co/', (url, init) => {
        let ctrl = null;
        const stream = new ReadableStream({
          start(c) { ctrl = c; c.enqueue(new Uint8Array(1024)); },
          pull() { return new Promise(() => {}); }, // never finishes on its own
        });
        // Like undici: aborting the request errors the body stream.
        init.signal.addEventListener('abort', () => {
          try { ctrl.error(new DOMException('aborted', 'AbortError')); } catch (_) {}
        });
        return new Response(stream, { status: 200 });
      }]]);
      const rm = new ResourceManager(dir, { fetchImpl });
      const p = rm.downloadModel(model).catch((e) => e);
      await new Promise((r) => setTimeout(r, 100));
      assert.ok(rm.activeDownloads.has('cancel'));
      rm.cancelDownload('cancel');
      const err = await Promise.race([p, new Promise((r) => setTimeout(() => r(new Error('timeout')), 3000))]);
      assert.strictEqual(err.name, 'AbortError', `expected AbortError, got ${err && err.message}`);
      assert.strictEqual(rm.activeDownloads.has('cancel'), false);
      assert.deepStrictEqual(listFilesRecursive(path.join(dir, '.staging')), []);
      assert.strictEqual(rm.modelStates.get('cancel').status, 'missing');
    }
    passed++;
    console.log('✓ T10 PASS: Cancel removes partial files.');

    // ------------------------------------------------------------------
    console.log('[T11] Host allowlist...');
    for (const h of ['huggingface.co', 'cdn-lfs.huggingface.co', 'cdn-lfs-us-1.huggingface.co', 'cdn-lfs.hf.co',
      'cas-bridge.xethub.hf.co', 'us.aws.cdn.hf.co', 'eu.gcp.cdn.hf.co']) {
      assert.strictEqual(sec.isAllowedHost(h), true, h);
    }
    for (const h of ['evil.example', 'huggingface.co.evil.example', 'xhuggingface.co', 'hf.co.evil.example',
      'pub-b48030b9edf8433588f07910f328da52.r2.dev', 'github.com', '127.0.0.1', 'cdn.hf.co.evil.example', '']) {
      assert.strictEqual(sec.isAllowedHost(h), false, h);
    }
    passed++;
    console.log('✓ T11 PASS: Allowlist admits HF hosts only.');
  } finally {
    try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) {}
  }

  console.log(`\nALL ${passed}/12 SECURITY MODEL MANIFEST TESTS PASS!`);
  process.exit(0);
}

run().catch((err) => {
  console.error('\nFAILED SECURITY MODEL MANIFEST TEST:', err);
  process.exit(1);
});
