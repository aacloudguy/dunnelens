/**
 * backend/tests/s13_resource_manager_test.js
 *
 * Automated regression suite for Series 4 Session 13:
 * Resource Manager & First-Run UX.
 *
 * Validates:
 * - T1: Manifest pins every file (HF commit URL, size, SHA-256); paddleocr deprecated
 * - T2: Disk space pre-flight validation (rejects insufficient space with 400)
 * - T3: Status probe (correctly detects missing vs installed models)
 * - T4: Lockfile protocol (manifest.lock.json dynamic SHA-256 recording)
 * - T5-T7: moved to security_model_manifest_test.js (verified per-file downloads)
 * - T8: Server-Sent Events (SSE) progress streaming
 * - T9: Startup warmup guard (areAllInstalled returns false when missing)
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const { ResourceManager } = require('../services/resourceManager');
const app = require('../server');

async function runS13Tests() {
  console.log('=== RUNNING S13 RESOURCE MANAGER TEST SUITE ===');
  let passed = 0;

  const testTmpBase = path.join(os.tmpdir(), `dunnelens_s13_test_${Date.now()}`);
  fs.mkdirSync(testTmpBase, { recursive: true });

  const testModelsDir = path.join(testTmpBase, 'models');
  fs.mkdirSync(testModelsDir, { recursive: true });

  const manager = new ResourceManager(testModelsDir);

  // Helper for HTTP requests against Express app
  let server = null;
  let serverPort = 0;

  function makeRequest(method, reqPath, body = null, headers = {}) {
    return new Promise((resolve, reject) => {
      const opts = {
        hostname: '127.0.0.1',
        port: serverPort,
        path: reqPath,
        method: method,
        headers: {
          'Content-Type': 'application/json',
          ...headers,
        },
      };

      const req = http.request(opts, (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          let data = raw;
          try {
            data = JSON.parse(raw);
          } catch (_) {}
          resolve({ status: res.statusCode, headers: res.headers, data, raw });
        });
      });

      req.on('error', reject);
      if (body) {
        req.write(typeof body === 'string' ? body : JSON.stringify(body));
      }
      req.end();
    });
  }

  try {
    server = http.createServer(app);
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        serverPort = server.address().port;
        resolve();
      });
    });

    // ----------------------------------------------------
    // T1: Manifest schema validation
    // ----------------------------------------------------
    console.log('[T1] Validating models.json manifest schema and archive targets...');
    const manifestPath = path.join(__dirname, '..', 'config', 'models.json');
    assert.ok(fs.existsSync(manifestPath), 'models.json must exist');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    assert.ok(manifest.version, 'Manifest must have version');
    assert.ok(manifest.minFreeDiskSpaceBytes >= 4000000000, 'minFreeDiskSpaceBytes must be at least 4 GB');
    assert.ok(Array.isArray(manifest.models), 'models must be an array');
    assert.strictEqual(manifest.models.length, 7, 'Must define 4 core models + 3 ONNX variants (Intel Macs)');

    // Every installable model is pinned per file: HF URL at a commit, size and SHA-256.
    for (const id of ['bge-m3', 'bge-reranker', 'kokoro', 'bge-m3-onnx', 'bge-reranker-onnx', 'kokoro-onnx']) {
      const m = manifest.models.find((x) => x.id === id);
      assert.ok(m, `${id} must exist in manifest`);
      assert.match(m.revision, /^[0-9a-f]{40}$/, `${id} must pin a commit`);
      assert.ok(Array.isArray(m.files) && m.files.length > 0, `${id} must list files`);
      for (const f of m.files) {
        assert.match(f.sha256, /^[0-9a-f]{64}$/, `${id}/${f.path} needs a sha256`);
        assert.ok(f.size > 0, `${id}/${f.path} needs a size`);
        assert.ok(f.url.startsWith(`https://huggingface.co/${m.repo}/resolve/${m.revision}/`), `${id}/${f.path} must be a pinned HF URL`);
      }
    }
    assert.strictEqual(manifest.models.find((m) => m.id === 'bge-m3').targetSubdir, 'sentence_transformers/models--BAAI--bge-m3');
    assert.strictEqual(manifest.models.find((m) => m.id === 'bge-reranker').targetSubdir, 'sentence_transformers/models--BAAI--bge-reranker-v2-m3');
    assert.strictEqual(manifest.models.find((m) => m.id === 'kokoro').targetSubdir, 'kokoro');
    // ONNX folders are the ones sidecars/python/{embed,nlp}/routes.py load from.
    assert.strictEqual(manifest.models.find((m) => m.id === 'bge-m3-onnx').targetSubdir, 'onnx/models--BAAI--bge-m3');
    assert.strictEqual(manifest.models.find((m) => m.id === 'bge-reranker-onnx').targetSubdir, 'onnx/models--onnx-community--bge-reranker-v2-m3-ONNX');
    assert.strictEqual(manifest.models.find((m) => m.id === 'kokoro-onnx').targetSubdir, 'onnx/models--onnx-community--Kokoro-82M-v1.0-ONNX');
    const paddleocr = manifest.models.find((m) => m.id === 'paddleocr');
    assert.ok(paddleocr && paddleocr.deprecated === true && paddleocr.required === false, 'paddleocr is deprecated and optional');

    passed++;
    console.log('✓ T1 PASS: Manifest pins every model file (HF commit, size, SHA-256).');

    // ----------------------------------------------------
    // T2: Disk space pre-flight validation
    // ----------------------------------------------------
    console.log('[T2] Validating disk space pre-flight validation...');
    const diskCheck = await manager.checkDiskSpace(100);
    assert.strictEqual(typeof diskCheck.availableBytes, 'number');
    assert.ok(diskCheck.availableBytes > 0, 'Available disk space must be positive');
    assert.strictEqual(diskCheck.hasSpace, true);

    // Test rejection with impossible requirement (10,000 TB)
    const impossibleCheck = await manager.checkDiskSpace(1e16);
    assert.strictEqual(impossibleCheck.hasSpace, false, 'Should fail when required bytes exceed drive space');

    // Test endpoint behavior on insufficient disk space
    // Temporarily wrap startDownloads to verify 400 status
    const origCheck = manager.checkDiskSpace;
    manager.checkDiskSpace = async () => ({ availableBytes: 500, requiredBytes: 5000000000, hasSpace: false });

    // Mock startDownloads on default instance used by routes
    const defaultManager = require('../services/resourceManager');
    const origDefaultCheck = defaultManager.checkDiskSpace;
    const origDefaultIsOnline = defaultManager.isOnline;
    const origDefaultIsModelInstalled = defaultManager.isModelInstalled;
    defaultManager.isOnline = async () => true;
    defaultManager.isModelInstalled = () => false;
    defaultManager.checkDiskSpace = async () => ({
      availableBytes: 500,
      requiredBytes: 5000000000,
      hasSpace: false,
    });

    const resFail = await makeRequest('POST', '/api/resources/download', {});
    assert.strictEqual(resFail.status, 400, 'Must return HTTP 400 for insufficient disk space');
    assert.strictEqual(resFail.data.code, 'INSUFFICIENT_DISK_SPACE');
    assert.strictEqual(resFail.data.success, false);

    defaultManager.checkDiskSpace = origDefaultCheck;
    defaultManager.isOnline = origDefaultIsOnline;
    defaultManager.isModelInstalled = origDefaultIsModelInstalled;
    manager.checkDiskSpace = origCheck;

    passed++;
    console.log('✓ T2 PASS: Insufficient disk space pre-flight rejection verified.');

    // ----------------------------------------------------
    // Creates each pinned file at its exact size (sparse; contents are not hashed by the status probe).
    const populateModel = (id) => {
      const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'models.json'), 'utf8')).models.find((x) => x.id === id);
      for (const f of m.files) {
        const fp = path.join(testModelsDir, m.targetSubdir, ...f.path.split('/'));
        fs.mkdirSync(path.dirname(fp), { recursive: true });
        fs.closeSync(fs.openSync(fp, 'w'));
        fs.truncateSync(fp, f.size);
      }
    };

    // T3: Status probe (missing vs installed models)
    // ----------------------------------------------------
    console.log('[T3] Validating status probe (missing vs installed detection)...');
    assert.strictEqual(manager.areAllInstalled(), false, 'Should report false on empty test dir');

    const status1 = await manager.getStatus();
    assert.strictEqual(status1.allInstalled, false);
    assert.strictEqual(status1.models.length, 4);
    assert.ok(status1.models.filter((m) => !m.deprecated).every((m) => m.status === 'missing'));

    // Simulate kokoro being installed
    populateModel('kokoro');

    const status2 = await manager.getStatus();
    const kokoroStatus = status2.models.find((m) => m.id === 'kokoro');
    assert.strictEqual(kokoroStatus.status, 'installed', 'Kokoro should now report installed');
    assert.strictEqual(status2.allInstalled, false, 'Still false because others are missing');

    passed++;
    console.log('✓ T3 PASS: Status probe correctly distinguishes missing and installed models.');

    // ----------------------------------------------------
    // T4: Lockfile protocol (manifest.lock.json)
    // ----------------------------------------------------
    console.log('[T4] Validating dynamic lockfile pinning...');
    const dummyHash = '5617a9f61b028005a4858fdac845db406aefb181b5e0ce3470abf5ef3831aa1b';
    manager.recordLockedHash('bge-m3', dummyHash, 2240000000);

    const lockfilePath = path.join(testModelsDir, 'manifest.lock.json');
    assert.ok(fs.existsSync(lockfilePath), 'manifest.lock.json must be created');
    const lockdata = JSON.parse(fs.readFileSync(lockfilePath, 'utf8'));

    assert.ok(lockdata.models['bge-m3'], 'Lockfile must contain bge-m3 entry');
    assert.strictEqual(lockdata.models['bge-m3'].sha256, dummyHash);
    assert.strictEqual(lockdata.models['bge-m3'].sizeBytes, 2240000000);
    assert.ok(lockdata.models['bge-m3'].installedAt, 'Must record installedAt timestamp');

    passed++;
    console.log('✓ T4 PASS: Dynamic lockfile recording and persistence verified.');

    // T5-T7 (tar/zip extraction and download cancellation) were replaced by
    // security_model_manifest_test.js, which tests the verified per-file download path.

    // ----------------------------------------------------
    // T8: Server-Sent Events (SSE) progress streaming
    // ----------------------------------------------------
    console.log('[T8] Validating SSE progress endpoint (/api/resources/progress)...');
    const ssePromise = new Promise((resolve, reject) => {
      const req = http.get(
        `http://127.0.0.1:${serverPort}/api/resources/progress`,
        (res) => {
          assert.strictEqual(res.statusCode, 200);
          assert.ok(
            res.headers['content-type'].includes('text/event-stream'),
            'Content-Type must be text/event-stream'
          );

          let receivedData = '';
          res.on('data', (chunk) => {
            receivedData += chunk.toString();
            if (receivedData.includes('sse connected')) {
              req.destroy();
              resolve(true);
            }
          });
        }
      );
      req.on('error', (err) => {
        if (err.code === 'ECONNRESET') {
          // Expected when destroying socket
          resolve(true);
        } else {
          reject(err);
        }
      });
    });

    await ssePromise;
    passed++;
    console.log('✓ T8 PASS: Server-Sent Events headers and connected handshake verified.');

    // ----------------------------------------------------
    // T9: Startup warmup guard
    // ----------------------------------------------------
    console.log('[T9] Validating startup warmup guard...');
    const emptyManager = new ResourceManager(path.join(testTmpBase, 'empty_models'));
    assert.strictEqual(
      emptyManager.areAllInstalled(),
      false,
      'areAllInstalled must be false when model directory is empty'
    );

    // Populate every required (non-deprecated) model at its pinned sizes.
    populateModel('bge-m3');
    populateModel('bge-reranker');
    // kokoro is already populated from T3
    assert.strictEqual(
      manager.areAllInstalled(),
      true,
      'areAllInstalled must be true when all markerFiles exist'
    );

    passed++;
    console.log('✓ T9 PASS: Startup warmup guard logic verified.');

    // ----------------------------------------------------
    // T10: Concurrent download prevention
    // ----------------------------------------------------
    console.log('[T10] Validating concurrent download prevention and queue locking...');
    const lockTestManager = new ResourceManager(path.join(testTmpBase, 'lock_test'));
    lockTestManager.isOnline = async () => true;
    lockTestManager.checkDiskSpace = async () => ({ hasSpace: true, availableBytes: 1e11 });
    lockTestManager.manifest.models = [
      { id: 'l1', sizeBytes: 1000, required: true, targetSubdir: 'l1' },
    ];
    lockTestManager.isModelInstalled = () => false;
    let concurrentCount = 0;
    let maxConcurrentCount = 0;
    lockTestManager.downloadModel = async () => {
      concurrentCount++;
      maxConcurrentCount = Math.max(maxConcurrentCount, concurrentCount);
      await new Promise((r) => setTimeout(r, 60));
      concurrentCount--;
    };
    const [d1, d2] = await Promise.all([
      lockTestManager.startDownloads(),
      lockTestManager.startDownloads(),
    ]);
    assert.strictEqual(d2.message, 'Downloads already in progress.');
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(maxConcurrentCount, 1, 'Never run duplicate concurrent download workers');
    passed++;
    console.log('✓ T10 PASS: Concurrent download prevention and queue locking verified.');

  } finally {
    if (server) {
      server.close();
    }
    try {
      fs.rmSync(testTmpBase, { recursive: true, force: true });
    } catch (_) {}
  }

  console.log(`\nALL ${passed}/7 S13 RESOURCE MANAGER TESTS PASS!`);
  process.exit(0);
}

runS13Tests().catch((err) => {
  console.error('\nFAILED S13 TEST:', err);
  process.exit(1);
});

