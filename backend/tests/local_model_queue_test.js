'use strict';
/**
 * One queue for every local-model request, and one more try for a chapter that timed out
 * (retest on a 12 GB card, 2026-12-09: source checks called Ollama while chapters were being written, and
 * one chapter ran past 180 s, then took 12 s when asked again).
 *
 * T1 chapters, source checks and classification never overlap on a local model, in order
 * T2 waiting in the queue is not a timeout, for each caller that runs its own timer
 * T3 a model that really is too slow still times out, and its place goes to the next request
 * T4 LOCAL_LLM_CONCURRENCY raises the limit; cloud models are not queued
 * T5 a chapter whose local request times out is asked for once more, and only once
 * T6 other errors, and cloud timeouts, are not asked again
 *
 * The real Ollama provider runs against a fake server (global.fetch): no sidecar, model or
 * network is needed.
 */

// This suite counts the requests that write a chapter; checking its figures makes more.
process.env.FIGURE_CHECK_MAX_MS = '0';
const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');
process.env.SYNTHESIS_BACKOFF_BASE_MS = '5';
delete process.env.LOCAL_LLM_CONCURRENCY;

const assert = require('node:assert/strict');
const { getDatabase } = require('../db/database');
const bookRepository = require('../repositories/bookRepository');
const chapterRepository = require('../repositories/chapterRepository');
const outlineRepository = require('../repositories/outlineRepository');
const smartChapterRepository = require('../repositories/smartChapterRepository');
const semanticChunkRepository = require('../repositories/semanticChunkRepository');
const aiService = require('../services/ai/aiService');
const bookClassifier = require('../services/ai/bookClassifier');
const bookBibliographer = require('../services/ai/bookBibliographer');
const intelligentSummarizer = require('../services/ai/intelligentSummarizer');
const attributionArbiter = require('../services/semantic/attributionArbiter');
const provenanceResolver = require('../services/semantic/provenanceResolver');
const synthesisService = require('../services/synthesis/synthesisService');

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const WORDS = 'harbour tide ferry lantern compass anchor rope gull sail keel mast deck pier wave storm chart bell net oar reef'.split(' ');
const made = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A fake Ollama. answer(prompt, n) returns { ms, text }, or throws; ms Infinity never answers. */
function fakeServer(answer) {
  const s = { active: 0, peak: 0, prompts: [] };
  global.fetch = async (url, opts = {}) => {
    if (String(url).endsWith('/api/tags')) return { ok: true, status: 200, json: async () => ({ models: [{ name: 'test-model' }] }) };
    const prompt = JSON.parse(opts.body).messages[1].content;
    s.prompts.push(prompt);
    s.active += 1;
    s.peak = Math.max(s.peak, s.active);
    try {
      const { ms = 0, text = 'ok' } = answer(prompt, s.prompts.length);
      await new Promise((resolve, reject) => {
        const t = ms === Infinity ? setTimeout(() => {}, 60000) : setTimeout(resolve, ms);
        opts.signal.addEventListener('abort', () => {
          clearTimeout(t);
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      });
      const body = { model: 'test-model', message: { content: text }, done_reason: 'stop' };
      return new Response(JSON.stringify(body)); // one object, streamed or not
    } finally {
      s.active -= 1;
    }
  };
  return s;
}

function makeBook(label) {
  const book = bookRepository.create({ title: `Queue ${label} ${stamp}`, author: 'Tester', content_type: 'research' });
  made.push(book.id);
  const passage = (n) => `Passage ${n} begins here. ${Array.from({ length: 100 }, (_, i) => `${WORDS[(i * 7 + n) % WORDS.length]}${i % 9}`).join(' ')}. It ends here.`;
  chapterRepository.create({ book_id: book.id, number: 1, title: 'One', content: passage(0) });
  const chunkIds = [0, 1, 2].map((i) => semanticChunkRepository.create({
    book_id: book.id, sequence_index: i, text_content: passage(i), token_count: 130, section_heading: `S${i}`,
  }).id);
  const chapterId = `smart-${book.id}-ch-1`;
  smartChapterRepository.create({
    id: chapterId, book_id: book.id, sequence: 1, title: 'Chapter 1', status: 'pending',
    planned_source_section_ids: chunkIds, planned_word_count: 300,
  });
  const outlineId = `book-editorial-${book.id}`;
  outlineRepository.saveOutline({
    outlineId, collectionId: book.id, title: 'Outline', type: 'single_book', createdAt: new Date().toISOString(),
    chapters: [{ chapterId, title: 'Chapter 1', sourceSectionIds: chunkIds, targetWordCount: 300 }],
  });
  return { book, outlineId, chapterId };
}

function chapterText() {
  const para = (k) => Array.from({ length: 5 }, (_, i) => {
    const w = Array.from({ length: 14 }, (_, j) => WORDS[(i * 3 + j + k * 5) % WORDS.length] + (j % 4)).join(' ');
    return `The ${w} holds ${k}${i}. [Source ${k + 1}]`;
  }).join(' ');
  return `[TITLE: Harbour Notes]\n\n${para(0)}\n\n${para(1)}\n\n${para(2)}`;
}

const nlpClient = {
  rerankBatchMulti: async (inputs) => ({
    results: inputs.map((x) => ({ id: x.id, scores: x.candidates.map((c, i) => ({ id: c.id, score: 1 - i * 0.01 })) })),
  }),
};
const sourceCheck = (options) => attributionArbiter.callSignalB(
  'A paragraph.', [{ id: 'c1', textContent: 'A source.' }], { weights: { c1: 1 } }, options,
);

async function run() {
  console.log('=== local_model_queue_test.js ===');
  getDatabase();
  const ollama = aiService.providers.get('ollama');
  const orig = {
    fetch: global.fetch, active: aiService.activeProviderName, timeoutMs: ollama.timeoutMs,
    verify: provenanceResolver.verifyRepresentation, warn: console.warn,
  };
  aiService.setActiveProvider('ollama');
  provenanceResolver.verifyRepresentation = async () => ({ paragraphs: [] });

  try {
    console.log('T1: one local request at a time, whatever it is for');
    {
      ollama.timeoutMs = 5000;
      const { book } = makeBook('t1');
      const s = fakeServer((p) => ({ ms: 60, text: p.includes('provenance arbiter') ? '{"chunk_ids":["c1"],"weights":{"c1":1}}' : '{"category":"textbook","tags":["a","b","c"]}' }));
      const [, check] = await Promise.all([
        aiService.generateText('first chapter'),
        sourceCheck(),
        bookClassifier.classifyBook(book.id),
        aiService.generateText('second chapter'),
      ]);
      assert.equal(s.prompts.length, 5, 'the classifier also asks for the bibliography');
      assert.equal(s.peak, 1, `${s.peak} requests ran at once`);
      assert.deepEqual(check.chunk_ids, ['c1']);
      assert.equal(s.prompts[0], 'first chapter', 'first come, first served');
      assert.equal(aiService.localCalls.active, 0);
      console.log('  ok');
    }

    console.log('T2: time in the queue is not a timeout');
    {
      const { book } = makeBook('t2');
      const callers = {
        'source check': async () => assert.deepEqual((await sourceCheck({ timeout: 150 })).chunk_ids, ['c1']),
        classifier: () => bookClassifier.classifyBook(book.id, { timeout: 150 }),
        bibliography: () => bookBibliographer.extractBibliographic(book.id, { timeout: 150 }),
        synopsis: async () => assert.ok(await intelligentSummarizer.executeAIGeneration({}, { task: 'synopsis', book, options: { timeout: 150 }, prompt: 'synopsis please' })),
      };
      for (const [name, call] of Object.entries(callers)) {
        const warnings = [];
        console.warn = (...a) => warnings.push(a.join(' '));
        const s = fakeServer((p) => (p === 'long chapter' ? { ms: 400 } : { ms: 20, text: '{"chunk_ids":["c1"],"weights":{"c1":1}}' }));
        const chapter = aiService.generateText('long chapter');
        await sleep(20);
        await call();
        await chapter;
        console.warn = orig.warn;
        // Classifying a book also asks for its bibliography.
        assert.equal(s.prompts.length, name === 'classifier' ? 3 : 2, `${name}: ${s.prompts.length} requests, so one was repeated`);
        assert.equal(s.peak, 1, `${name} waited its turn`);
        assert.ok(!warnings.some((w) => /time(d )?out/i.test(w)), `${name}: ${warnings.join(' | ')}`);
      }
      console.log('  ok');
    }

    console.log('T3: a request that is too slow times out and frees its place');
    {
      ollama.timeoutMs = 5000;
      fakeServer((p) => ({ ms: p.includes('synopsis') ? 700 : 5 }));
      console.warn = () => {};
      const t0 = Date.now();
      const slow = intelligentSummarizer.executeAIGeneration({}, { task: 'synopsis', book: { title: 'x' }, options: { timeout: 100 }, prompt: 'synopsis please' });
      assert.equal(await slow, null, 'the caller gave up');
      assert.ok(Date.now() - t0 < 500, 'at its own limit');
      ollama.timeoutMs = 80;
      fakeServer((p) => ({ ms: p === 'stuck' ? Infinity : 5 }));
      const stuck = assert.rejects(aiService.generateText('stuck'), /timed out/);
      const next = aiService.generateText('next');
      await stuck;
      assert.equal((await next).text, 'ok');
      console.warn = orig.warn;
      assert.equal(aiService.localCalls.active, 0);
      assert.equal(aiService.localCalls.waiting.length, 0);
      console.log('  ok');
    }

    console.log('T4: LOCAL_LLM_CONCURRENCY raises the limit; cloud models are not queued');
    {
      ollama.timeoutMs = 5000;
      process.env.LOCAL_LLM_CONCURRENCY = '2';
      const s = fakeServer(() => ({ ms: 40 }));
      await Promise.all(['a', 'b', 'c', 'd'].map((p) => aiService.generateText(p)));
      delete process.env.LOCAL_LLM_CONCURRENCY;
      assert.equal(s.peak, 2);
      let active = 0;
      let peak = 0;
      aiService.registerProvider({
        getName: () => 'test-cloud', providerType: 'cloud', timeoutMs: 1000, model: 'm',
        checkHealth: async () => ({ available: true }),
        summarize: async () => { peak = Math.max(peak, ++active); await sleep(30); active--; return { summary: 'ok' }; },
      });
      await Promise.all(['a', 'b', 'c'].map((p) => aiService.generateText(p, { provider: 'test-cloud' })));
      assert.equal(peak, 3);
      console.log('  ok');
    }

    console.log('T5: a chapter that timed out is asked for once more, and only once');
    {
      ollama.timeoutMs = 150;
      console.warn = () => {};
      let b = makeBook('t5a');
      let writes = 0;
      fakeServer(() => ({ ms: ++writes === 1 ? Infinity : 5, text: chapterText() }));
      await synthesisService.synthesizeChapter(b.outlineId, b.chapterId, { nlpClient });
      assert.equal(writes, 2);
      assert.equal(smartChapterRepository.getById(b.chapterId).status, 'generated');

      b = makeBook('t5b');
      writes = 0;
      fakeServer(() => ({ ms: (writes++, Infinity) }));
      await assert.rejects(synthesisService.synthesizeChapter(b.outlineId, b.chapterId, { nlpClient }), /too long to answer/);
      assert.equal(writes, 2, 'asked twice, not more');
      assert.equal(smartChapterRepository.getById(b.chapterId).status, 'failed');
      console.warn = orig.warn;
      console.log('  ok');
    }

    console.log('T6: other errors and cloud timeouts are not asked again');
    {
      console.warn = () => {};
      let b = makeBook('t6a');
      let writes = 0;
      fakeServer(() => {
        writes++;
        throw new Error('model runner stopped');
      });
      await assert.rejects(synthesisService.synthesizeChapter(b.outlineId, b.chapterId, { nlpClient }), /did not answer/);
      assert.equal(writes, 1);

      b = makeBook('t6b');
      writes = 0;
      aiService.registerProvider({
        getName: () => 'test-cloud', providerType: 'cloud', timeoutMs: 1000, model: 'm', isAvailable: () => true,
        checkHealth: async () => ({ available: true }),
        summarize: async () => {
          writes++;
          throw new Error('OpenRouter request timed out after 1000ms');
        },
      });
      aiService.setActiveProvider('test-cloud');
      await assert.rejects(synthesisService.synthesizeChapter(b.outlineId, b.chapterId, { nlpClient }), /too long to answer/);
      assert.equal(writes, 1);
      console.warn = orig.warn;
      console.log('  ok');
    }

    console.log('T7: time used before a wait in the queue still counts afterwards');
    {
      const { ModelCallQueue, withCallTimeout } = require('../services/ai/modelCallQueue');
      const q = new ModelCallQueue(() => 1);
      let releaseBlocker;
      const blocker = q.run(() => new Promise((r) => { releaseBlocker = r; }));
      const t0 = Date.now();
      // 120 ms of own work, a 150 ms wait in the queue (not counted), then 80 ms left of the
      // 200 ms limit: it gives up at ~350 ms. The old clock restarted after the wait (~470 ms).
      const call = withCallTimeout(200, 'timed out', async () => {
        await sleep(120);
        setTimeout(() => releaseBlocker(), 150);
        await q.run(async () => sleep(120));
        return 'finished';
      });
      await assert.rejects(call, /timed out/);
      const took = Date.now() - t0;
      assert.ok(took < 430, `gave up after ${took} ms, so the clock restarted after the queue`);
      assert.ok(took >= 330, `gave up after ${took} ms, counting time in the queue`);
      await blocker;
      console.log('  ok');
    }

    console.log('ALL local_model_queue_test.js TESTS PASSED');
  } finally {
    console.warn = orig.warn;
    global.fetch = orig.fetch;
    ollama.timeoutMs = orig.timeoutMs;
    aiService.activeProviderName = orig.active;
    aiService.providers.delete('test-cloud');
    provenanceResolver.verifyRepresentation = orig.verify;
    const db = getDatabase();
    for (const id of made) {
      try {
        db.prepare('DELETE FROM editorial_outlines WHERE outlineId = ?').run(`book-editorial-${id}`);
        bookRepository.delete(id);
      } catch (_) {}
    }
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
