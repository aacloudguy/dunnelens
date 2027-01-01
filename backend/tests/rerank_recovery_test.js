/**
 * Reranker recovery rules for chapter attribution (performance pass, 2026-11-30).
 *
 * rerankChapterBatch() sends one rerank request for every paragraph of a
 * chapter. Before this, a timeout on that request fell through to one request
 * per paragraph, each waiting out the same timeout: 43 fallbacks and about
 * 10 minutes lost in a single test run. These tests pin the new rules:
 * - busy or warming: retry the batch once;
 * - a capacity failure: tell the caller to skip per-paragraph reranks;
 * - any other failure: fall back without skipping (a per-paragraph call may
 *   still succeed);
 * - a reranker whose load fails is warmed once, not again and again until the load
 *   wait runs out, and its paragraphs are not tried one by one (each waited out the
 *   load again: 30 paragraphs x 2 minutes inside the model's turn).
 */

'use strict';

const assert = require('node:assert');
const http = require('node:http');
const { rerankChapterBatch, scoreParagraphs, resetSpeed } = require('../services/semantic/chapterRerank');

// An unreachable loopback port: the readiness check returns at once and never
// touches (or loads a model in) a real sidecar.
const BASE_URL = 'http://127.0.0.1:9';
const BATCH = [{ id: 'p-0', query: 'q', candidates: [{ id: 'c1', text: 't' }] }];

function fakeClient(responses) {
  const calls = [];
  return {
    baseUrl: BASE_URL,
    calls,
    async rerankBatchMulti(batches) {
      calls.push(batches);
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

function codedError(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

const OK = { results: [{ id: 'p-0', scores: [{ id: 'c1', score: 0.9 }] }] };

async function run() {
  let passed = 0;
  const test = async (name, fn) => {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  };

  console.log('Reranker recovery (rerankChapterBatch)');

  await test('success returns scores and no fallback', async () => {
    const client = fakeClient([OK]);
    const res = await rerankChapterBatch(client, BATCH, 1000);
    assert.strictEqual(res.fellBack, false);
    assert.strictEqual(res.skipPerParagraph, false);
    assert.deepStrictEqual(res.resultsMap.get('p-0'), [{ id: 'c1', score: 0.9 }]);
    assert.strictEqual(client.calls.length, 1);
  });

  for (const code of ['NLP_SIDECAR_BUSY', 'RERANKER_WARMING']) {
    await test(`${code} retries the whole batch once, then succeeds`, async () => {
      const client = fakeClient([codedError(code), OK]);
      const res = await rerankChapterBatch(client, BATCH, 1000);
      assert.strictEqual(res.fellBack, false);
      assert.strictEqual(client.calls.length, 2);
    });
  }

  await test('busy twice falls back and skips per-paragraph reranks', async () => {
    const client = fakeClient([codedError('NLP_SIDECAR_BUSY'), codedError('NLP_SIDECAR_BUSY')]);
    const res = await rerankChapterBatch(client, BATCH, 1000);
    assert.strictEqual(res.fellBack, true);
    assert.strictEqual(res.skipPerParagraph, true);
    assert.strictEqual(client.calls.length, 2);
  });

  await test('a timeout is not retried and skips per-paragraph reranks', async () => {
    const client = fakeClient([codedError('NLP_SIDECAR_TIMEOUT')]);
    const res = await rerankChapterBatch(client, BATCH, 1000);
    assert.strictEqual(res.fellBack, true);
    assert.strictEqual(res.skipPerParagraph, true);
    assert.strictEqual(client.calls.length, 1);
  });

  await test('other failures fall back but still allow per-paragraph reranks', async () => {
    const client = fakeClient([codedError('NLP_PROCESSING_FAILED')]);
    const res = await rerankChapterBatch(client, BATCH, 1000);
    assert.strictEqual(res.fellBack, true);
    assert.strictEqual(res.skipPerParagraph, false);
    assert.strictEqual(client.calls.length, 1);
  });

  await test('a response without results falls back without skipping', async () => {
    const client = fakeClient([{}]);
    const res = await rerankChapterBatch(client, BATCH, 1000);
    assert.strictEqual(res.fellBack, true);
    assert.strictEqual(res.skipPerParagraph, false);
  });

  // A sidecar whose reranker never loads. warmFails: the warm call answers 500 (the load
  // failed while it waited); else it answers at once and the load fails a moment later.
  async function brokenSidecar({ warmFails }) {
    const m = { state: 'UNLOADED', warms: 0 };
    const server = http.createServer((req, res) => {
      const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (req.url.startsWith('/v1/lifecycle/status')) return json(200, { models: { reranker: { state: m.state } } });
      if (req.url.startsWith('/v1/lifecycle/warm')) {
        m.warms++;
        if (warmFails) return json(500, { error: 'load failed' });
        m.state = 'LOADING';
        setTimeout(() => { m.state = 'UNLOADED'; }, 300);
        return json(200, { ok: false });
      }
      return json(404, {});
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    m.baseUrl = `http://127.0.0.1:${server.address().port}`;
    m.close = () => server.close();
    return m;
  }

  for (const warmFails of [true, false]) {
    await test(`a reranker that cannot load (${warmFails ? 'warm answers 500' : 'load fails after warming'}) is warmed once and its paragraphs are not tried one by one`, async () => {
      const sc = await brokenSidecar({ warmFails });
      try {
        const client = { ...fakeClient([codedError('NLP_PROCESSING_FAILED')]), baseUrl: sc.baseUrl };
        const t0 = Date.now();
        const res = await rerankChapterBatch(client, BATCH, 1000, { loadWaitMs: 20000 });
        assert.ok(Date.now() - t0 < 5000, `gave up after ${Date.now() - t0} ms, not the whole load wait`);
        assert.strictEqual(sc.warms, 1, 'one load attempt');
        assert.strictEqual(res.fellBack, true);
        assert.strictEqual(res.skipPerParagraph, true);
      } finally {
        sc.close();
      }
    });
  }

  // Answers every request after answer(n), n counting from 1; records how many paragraphs it had.
  const scoring = (answer) => {
    const client = { baseUrl: BASE_URL, sizes: [], async rerankBatchMulti(batches) {
      client.sizes.push(batches.length);
      await answer(client.sizes.length);
      return { results: batches.map((b) => ({ id: b.id, scores: b.candidates.map((c) => ({ id: c.id, score: 0.5 })) })) };
    } };
    return client;
  };
  const TEXTS = Array.from({ length: 8 }, (_, i) => `paragraph ${i}`);
  const CHUNKS = Array.from({ length: 5 }, (_, i) => ({ id: `c${i}`, text: `passage ${i}` }));

  await test('the first request is small, and a fast computer gets the rest at once', async () => {
    resetSpeed();
    const client = scoring(async () => {});
    const out = await scoreParagraphs(TEXTS, CHUNKS, client);
    assert.deepStrictEqual(client.sizes, [4, 4]);
    assert.ok(out.every((s) => Object.keys(s).length === 5));
    client.sizes.length = 0;
    await scoreParagraphs(TEXTS, CHUNKS, client);
    assert.deepStrictEqual(client.sizes, [8], 'the speed is kept for the next chapter');
  });

  await test('a request that runs out of time is sent again in smaller ones, and every paragraph is scored', async () => {
    resetSpeed();
    const client = scoring(async (n) => { if (n === 1) throw codedError('NLP_SIDECAR_TIMEOUT'); });
    const out = await scoreParagraphs(TEXTS, CHUNKS, client);
    assert.deepStrictEqual(client.sizes.slice(0, 2), [4, 1]);
    assert.ok(out.every((s) => s && Object.keys(s).length === 5), 'no paragraph is left to the simpler method');
  });

  await test('a sidecar that never answers in time is asked twice, not once per paragraph', async () => {
    resetSpeed();
    const client = scoring(async () => { throw codedError('NLP_SIDECAR_TIMEOUT'); });
    const out = await scoreParagraphs(TEXTS, CHUNKS, client);
    assert.strictEqual(client.sizes.length, 2);
    assert.ok(out.every((s) => s === null));
    resetSpeed();
  });

  console.log(`ALL ${passed} RERANK RECOVERY TESTS PASS`);
  process.exit(0);
}

run().catch((err) => {
  console.error('RERANK RECOVERY TEST FAILED:', err);
  process.exit(1);
});
