/**
 * backend/tests/ingest_robustness_test.js
 *
 * Fixes from a real ingest of the sample books on an 8 GB Mac, with a slow
 * local model (Ollama on another machine) and the sidecar's single device lock:
 * - T1: LLM callers that race a timer use the provider's timeoutMs (+5 s), not
 *       a fixed 25 s (every synopsis had fallen back to semantic compression)
 * - T2: a book deleted from Library and Research (lifecycle 'archived') no
 *       longer blocks its own re-import as a duplicate; live books still do
 * - T3: sidecar requests carry max_wait_ms just under the fetch timeout
 * - T4: an embed batch answered 503 SIDECAR_BUSY is retried when the caller
 *       opts in (import indexing), and fails fast by default (callers with a
 *       fallback, e.g. provenance)
 * - T5: a rerank answered SIDECAR_BUSY fails fast with NLP_SIDECAR_BUSY
 * - T6: the import queue waits for tracked background work before the next book
 */

'use strict';

const assert = require('assert');
const http = require('http');

const aiService = require('../services/ai/aiService');
const bookRepository = require('../repositories/bookRepository');
const bookLifecycleService = require('../services/lifecycle/bookLifecycleService');
const { sidecarWaitBudgetMs } = require('../services/ai/sidecarBase');
const embedClient = require('../services/ai/embedClient');
const nlpClient = require('../services/ai/nlpClient');
const backgroundWork = require('../services/backgroundWork');

/** A stub sidecar. `onEmbed(body, n)` / `onRerank(body)` return [status, json]. */
async function startStubSidecar({ onEmbed, onRerank }) {
  let embedCalls = 0;
  const bodies = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const send = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      const url = req.url || '';
      if (url.startsWith('/v1/health') || url.startsWith('/v1/ready')) return send(200, { status: 'ok', ready: true });
      if (url.startsWith('/v1/lifecycle/status')) return send(200, { state: 'LOADED', ready: true, in_flight: 0 });
      if (url.startsWith('/v1/lifecycle/warm')) return send(200, { status: 'ok' });
      const body = raw ? JSON.parse(raw) : {};
      bodies.push({ url, body });
      if (url.startsWith('/v1/embed/batch')) {
        embedCalls++;
        const [code, obj] = onEmbed(body, embedCalls);
        return send(code, obj);
      }
      if (url.startsWith('/v1/nlp/rerank')) {
        const [code, obj] = onRerank(body);
        return send(code, obj);
      }
      return send(404, {});
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { server, baseUrl, bodies, embedCalls: () => embedCalls };
}

async function run() {
  console.log('=== RUNNING INGEST ROBUSTNESS TESTS ===');

  // T1 ────────────────────────────────────────────────────────────────────────
  {
    const provider = aiService.getActiveProvider();
    const saved = provider.timeoutMs;
    try {
      provider.timeoutMs = 180000;
      assert.strictEqual(aiService.getCallTimeoutMs(), 185000, 'follows provider timeout + 5 s');
      provider.timeoutMs = undefined;
      assert.strictEqual(aiService.getCallTimeoutMs(), 25000, 'falls back to 25 s');
      assert.strictEqual(aiService.getCallTimeoutMs(9000), 9000, 'explicit fallback');
    } finally {
      provider.timeoutMs = saved;
    }
    console.log('  ✓ T1 LLM call timeout follows the provider setting');
  }

  // T2 ────────────────────────────────────────────────────────────────────────
  {
    const hash = `test-hash-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const book = bookRepository.create({
      title: 'Robustness Duplicate Probe',
      metadata_json: { file_hash: hash },
    });
    try {
      bookLifecycleService.ensureLifecycle(book.id, { in_library: 1 });
      const live = bookRepository.findDuplicateByFileHash(hash);
      assert.ok(live && live.id === book.id, 'a live book is a duplicate');

      bookLifecycleService.executeOperationB(book.id); // delete everywhere
      assert.strictEqual(bookRepository.findDuplicateByFileHash(hash), null,
        'an archived (deleted) book does not block re-import');

      const failed = bookRepository.create({
        title: 'Robustness Failed Probe', status: 'failed', metadata_json: { file_hash: hash },
      });
      assert.strictEqual(bookRepository.findDuplicateByFileHash(hash), null, 'failed books never count');
      bookRepository.delete(failed.id);
    } finally {
      try { bookRepository.delete(book.id); } catch (_) { /* already gone */ }
    }
    console.log('  ✓ T2 deleted and failed books do not block re-import');
  }

  // T3 ────────────────────────────────────────────────────────────────────────
  assert.strictEqual(sidecarWaitBudgetMs(24100), 22600);
  assert.strictEqual(sidecarWaitBudgetMs(2000), 1000, 'never below 1 s');
  assert.strictEqual(sidecarWaitBudgetMs(undefined), 1000);
  console.log('  ✓ T3 wait budget sits just under the fetch timeout');

  // T4 ────────────────────────────────────────────────────────────────────────
  {
    const stub = await startStubSidecar({
      onEmbed: (body, n) => (n <= 2
        ? [503, { status: 'error', code: 'SIDECAR_BUSY', message: 'busy' }]
        : [200, { status: 'success', embeddings: body.texts.map(() => [0.5, 0.5]), model: 'stub', dims: 2 }]),
      onRerank: () => [200, {}],
    });
    try {
      const out = await embedClient.embedBatch(['a', 'b'], { baseUrl: stub.baseUrl, timeoutMs: 10000, busyMaxWaitMs: 60000 });
      assert.strictEqual(out.embeddings.length, 2, 'batch succeeded after busy replies');
      assert.strictEqual(stub.embedCalls(), 3, 'retried twice');
      const sent = stub.bodies.find((b) => b.url.startsWith('/v1/embed/batch')).body;
      assert.strictEqual(sent.max_wait_ms, 8500, 'embed request carries max_wait_ms');
    } finally {
      stub.server.close();
    }
    const busyOnly = await startStubSidecar({
      onEmbed: () => [503, { status: 'error', code: 'SIDECAR_BUSY' }],
      onRerank: () => [200, {}],
    });
    try {
      let err = null;
      try {
        await embedClient.embedBatch(['a'], { baseUrl: busyOnly.baseUrl, timeoutMs: 10000 });
      } catch (e) { err = e; }
      assert.ok(err && err.code === 'EMBED_SIDECAR_BUSY', 'by default fails fast with EMBED_SIDECAR_BUSY');
      assert.strictEqual(busyOnly.embedCalls(), 1, 'no retries without an opt-in budget');
    } finally {
      busyOnly.server.close();
    }
    console.log('  ✓ T4 embed batches retry while busy only when opted in');
  }

  // T5 ────────────────────────────────────────────────────────────────────────
  {
    const stub = await startStubSidecar({
      onEmbed: () => [200, {}],
      onRerank: () => [503, { status: 'error', code: 'SIDECAR_BUSY', message: 'device busy' }],
    });
    try {
      const cands = [{ id: 'c1', text: 'x' }];
      for (const call of [
        () => nlpClient.rerankCandidates('q', cands, { baseUrl: stub.baseUrl, timeoutMs: 5000 }),
        () => nlpClient.rerankCandidatesBatch('q', cands, { baseUrl: stub.baseUrl, timeoutMs: 5000 }),
        () => nlpClient.rerankBatchMulti([{ id: 'b1', query: 'q', candidates: cands }], { baseUrl: stub.baseUrl, timeoutMs: 5000 }),
      ]) {
        let err = null;
        try { await call(); } catch (e) { err = e; }
        assert.ok(err && err.code === 'NLP_SIDECAR_BUSY', `rerank busy -> NLP_SIDECAR_BUSY (got ${err && err.code})`);
      }
      const rerankBodies = stub.bodies.filter((b) => b.url.startsWith('/v1/nlp/rerank'));
      assert.strictEqual(rerankBodies.length, 3);
      for (const b of rerankBodies) assert.strictEqual(b.body.max_wait_ms, 3500, `${b.url} carries max_wait_ms`);
    } finally {
      stub.server.close();
    }
    console.log('  ✓ T5 reranks fail fast as NLP_SIDECAR_BUSY and carry max_wait_ms');
  }

  // T6 ────────────────────────────────────────────────────────────────────────
  {
    const importQueueService = require('../services/ingestion/importQueueService');
    const importQueueRepository = require('../repositories/importQueueRepository');
    const origNext = importQueueRepository.getNextQueued;
    const origTick = importQueueService.tick.bind(importQueueService);
    let release;
    const job = new Promise((r) => { release = r; });
    try {
      importQueueRepository.getNextQueued = () => ({ id: 'probe-task', type: 'file', source_title: 'Probe' });
      backgroundWork.track('probe synopsis', job);
      assert.strictEqual(backgroundWork.pendingCount(), 1);

      await importQueueService.tick();
      assert.strictEqual(importQueueService.isProcessingCount, 0, 'did not start the next book');
      assert.strictEqual(importQueueService._waitingForBackground, true);

      // When the background work settles the queue ticks again.
      let reTicked = false;
      importQueueService.tick = async () => { reTicked = true; };
      release();
      assert.strictEqual(await backgroundWork.whenIdle(1000), true);
      await new Promise((r) => setTimeout(r, 20));
      assert.strictEqual(reTicked, true, 'queue resumes once idle');
      assert.strictEqual(importQueueService._waitingForBackground, false);
    } finally {
      importQueueRepository.getNextQueued = origNext;
      importQueueService.tick = origTick;
    }

    // whenIdle gives up after its cap instead of blocking forever.
    backgroundWork.track('stuck', new Promise(() => {}));
    assert.strictEqual(await backgroundWork.whenIdle(30), false);
    console.log('  ✓ T6 the queue waits for background work before the next book');
  }

  console.log('\nALL INGEST ROBUSTNESS TESTS PASS');
}

run().then(() => process.exit(0)).catch((err) => {
  console.error('❌ INGEST ROBUSTNESS TEST FAILED:', err);
  process.exit(1);
});
