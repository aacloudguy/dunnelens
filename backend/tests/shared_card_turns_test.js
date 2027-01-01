/**
 * backend/tests/shared_card_turns_test.js
 *
 * When the language model and the reading models share one graphics card, they take turns:
 * a batch is written first, then the model is unloaded and every chapter is embedded and
 * reranked, then the reranker is unloaded and the model answers the arbiter's questions. Before, the card changed hands
 * several times per chapter and source checks ran past their time limits (12 GB card, 2026-12-10).
 *
 * A stub Ollama (real HTTP, through the real provider and queue) and stubbed reading models
 * log what they do, in order. No sidecar, model or network is needed.
 */
'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const { getDatabase } = require('../db/database');
const bookRepository = require('../repositories/bookRepository');
const smartChapterRepository = require('../repositories/smartChapterRepository');
const semanticChunkRepository = require('../repositories/semanticChunkRepository');
const outlineRepository = require('../repositories/outlineRepository');
const attributionRepository = require('../repositories/attributionRepository');
const aiService = require('../services/ai/aiService');
const nlpClient = require('../services/ai/nlpClient');
const embeddingService = require('../services/semantic/embeddingService');
const resolver = require('../services/semantic/provenanceResolver');
const editorialService = require('../services/synthesis/editorialService');

const stamp = Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const coded = (code) => Object.assign(new Error(code), { code });
const WORDS = 'harbour tide rope lantern keeper storm signal chart pilot current gull engine anchor buoy'.split(' ');
const DIM = embeddingService.getDimension();

// ── What the stubs saw ──
let log = [];
let modelBusy = 0;
let sidecarBusy = 0;
let overlaps = 0;
let unloadStatus = 200;
let onSidecar = async () => {};
let rerankerOff = { ok: true, status: 200 };

async function sidecarWork(kind) {
  sidecarBusy++;
  if (modelBusy > 0) overlaps++;
  log.push(kind);
  try {
    await sleep(3);
    await onSidecar(kind);
  } finally {
    sidecarBusy--;
  }
}

/** Accepted by the writing guard: ~230 words in 3 paragraphs, each sentence tagged. */
function goodModelText() {
  const para = (k) => Array.from({ length: 5 }, (_, i) => {
    const w = Array.from({ length: 14 }, (_, j) => WORDS[(i * 3 + j + k * 5) % WORDS.length] + (j % 4)).join(' ');
    return `The ${w} holds ${k}${i}. [Source ${k + 1}]`;
  }).join(' ');
  return `[TITLE: Harbour Notes]\n\n${para(0)}\n\n${para(1)}\n\n${para(2)}`;
}

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', async () => {
    const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url === '/api/tags') return send(200, { models: [{ name: 'stub' }] });
    const data = JSON.parse(body || '{}');
    if (req.url === '/api/generate') {
      log.push(data.keep_alive === 0 ? 'unload' : 'generate');
      return send(unloadStatus, { done: true });
    }
    const prompt = data.messages.map((m) => m.content).join('\n');
    const arbiter = /provenance arbiter/.test(prompt);
    const question = /A READER ASKS/.test(prompt);
    modelBusy++;
    if (sidecarBusy > 0) overlaps++;
    log.push(arbiter ? 'arbiter' : question ? 'question' : 'write');
    await sleep(5);
    modelBusy--;
    const chunkId = (prompt.match(/\[Chunk ID: (\S+)/) || [])[1];
    const content = arbiter ? JSON.stringify({ chunk_ids: [chunkId], weights: { [chunkId]: 1 } }) : question ? 'An answer.' : goodModelText();
    return send(200, { model: 'stub', message: { content }, done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 });
  });
});

// Similarity 0.45 everywhere: never certain, so a paragraph whose own citation does not agree needs the arbiter.
const orig = {
  embedText: embeddingService.embedText, embedChunk: embeddingService.embedChunk, embedTexts: embeddingService.embedTexts,
  cosineSimilarity: embeddingService.cosineSimilarity,
  rerankBatchMulti: nlpClient.rerankBatchMulti, rerankCandidatesBatch: nlpClient.rerankCandidatesBatch,
};
const vector = () => Array.from({ length: DIM }, (_, i) => (i === 0 ? 1 : 0));
embeddingService.embedText = async () => { await sidecarWork('embed'); return vector(); };
embeddingService.embedChunk = async () => { await sidecarWork('embed'); return vector(); };
embeddingService.embedTexts = async (texts) => { await sidecarWork('embed'); return texts.map(() => vector()); };
embeddingService.cosineSimilarity = () => 0.45;
nlpClient.rerankBatchMulti = async (inputs) => {
  await sidecarWork('rerank');
  return { results: inputs.map((x) => ({ id: x.id, scores: x.candidates.map((c, i) => ({ id: c.id, score: 1 - i * 0.2 })) })) };
};

const madeBooks = [];
function makeBook(tag, chapters) {
  const passage = (c) => Array.from({ length: 12 }, (_, s) => (
    `In part ${c + 1} the ${Array.from({ length: 11 }, (_, i) => WORDS[(s * 5 + i * 3 + c) % WORDS.length]).join(' ')} stays near number ${s}.`
  )).join(' ');
  const book = bookRepository.create({ title: `Cards ${tag} ${stamp}`, author: 'Test', content_type: 'textbook' });
  madeBooks.push(book.id);
  const chunkIds = [0, 1, 2].map((c) => semanticChunkRepository.create({
    book_id: book.id, sequence_index: c, text_content: passage(c), token_count: 170, section_heading: `Part ${c + 1}`,
    embedding_json: JSON.stringify(vector()),
  }).id);
  const outlineId = `book-editorial-${book.id}`;
  const outlineChapters = [];
  for (let c = 0; c < chapters; c++) {
    const id = `smart-${book.id}-ch-${c + 1}`;
    smartChapterRepository.create({
      id, book_id: book.id, sequence: c + 1, title: `Chapter ${c + 1}`, status: 'pending',
      planned_source_section_ids: chunkIds, planned_word_count: 300,
    });
    outlineChapters.push({ chapterId: id, title: `Chapter ${c + 1}`, sourceSectionIds: chunkIds, targetWordCount: 300 });
  }
  outlineRepository.saveOutline({
    outlineId, collectionId: book.id, title: 'Outline', type: 'single_book', chapters: outlineChapters, createdAt: new Date().toISOString(),
  });
  return { bookId: book.id, ids: outlineChapters.map((c) => c.chapterId) };
}

const links = (id) => attributionRepository.getBySmartChapterId(id);
/** The log with neighbours of one kind merged: ['write', 'unload', 'sidecar', 'rerank-off', 'arbiter']. */
const phases = () => log.map((k) => (k === 'embed' || k === 'rerank' ? 'sidecar' : k)).filter((k, i, a) => k !== a[i - 1]);
const count = (kind) => log.filter((k) => k === kind).length;

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('T1 a batch: write all, unload, all sidecar work, then all arbiter questions', async () => {
  const b = makeBook('t1', 3);
  await editorialService.synthesizeNextChapters(b.bookId, 3);
  await resolver.whenBackgroundIdle();
  assert.deepEqual(phases(), ['write', 'unload', 'sidecar', 'rerank-off', 'arbiter'], phases().join(' '));
  assert.equal(count('rerank'), 3);
  assert.equal(count('arbiter'), 6, 'the two paragraphs per chapter whose citation does not settle it');
  assert.equal(overlaps, 0);
  for (const id of b.ids) {
    assert.equal(links(id).length, 3);
    assert.ok(links(id).every((r) => r.grounded && r.weights.attribution_stage === 'reranker'));
  }
});

test('T2 import: no check between chapters; the book pass takes the same turns', async () => {
  const b = makeBook('t2', 3);
  await editorialService.synthesizeNextChapters(b.bookId, 3, { callerChecksSources: true });
  await resolver.whenBackgroundIdle();
  assert.deepEqual(phases(), ['write']);
  await resolver.triggerVerificationForBook(b.bookId);
  assert.deepEqual(phases(), ['write', 'unload', 'sidecar', 'rerank-off', 'arbiter'], phases().join(' '));
  assert.ok(b.ids.every((id) => links(id).length === 3));
});

test('T3 "All remaining" checks one batch before it writes the next', async () => {
  const b = makeBook('t3', 6);
  editorialService.startSynthesizeAll(b.bookId, { batchSize: 3 });
  await editorialService.waitForSynthesisRun(b.bookId);
  await resolver.whenBackgroundIdle();
  assert.deepEqual(phases(), ['write', 'unload', 'sidecar', 'rerank-off', 'arbiter', 'write', 'unload', 'sidecar', 'rerank-off', 'arbiter'], phases().join(' '));
  assert.equal(overlaps, 0);
  assert.ok(b.ids.every((id) => links(id).length === 3));
});

test('T4 Ollama on another computer is never unloaded, and chapters are checked one by one', async () => {
  aiService.sharesGraphicsCard = () => false;
  const b = makeBook('t4', 2);
  await editorialService.synthesizeNextChapters(b.bookId, 3);
  await resolver.whenBackgroundIdle();
  assert.equal(count('unload'), 0);
  assert.equal(count('rerank-off'), 0);
  assert.ok(b.ids.every((id) => links(id).length === 3));
  assert.ok(phases().filter((p) => p === 'sidecar').length >= 2, 'not grouped');
});

test('T5 which providers share the card', async () => {
  const provider = aiService.getActiveProvider();
  const at = (url) => { provider.baseUrl = url; return aiService.sharesGraphicsCard(); };
  const own = Object.values(require('node:os').networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal);
  try {
    for (const url of ['http://localhost:11434', 'http://127.0.0.1:11434', 'http://[::1]:11434']) assert.equal(at(url), true, url);
    if (own) assert.equal(at(`http://${own.address}:11434`), true, 'this computer by its LAN address');
    for (const url of ['http://192.0.2.10:11434', 'http://models.example:11434', 'not a url']) assert.equal(at(url), false, url);
    provider.baseUrl = ollamaUrl;
    aiService.setActiveProvider('openrouter');
    assert.equal(aiService.sharesGraphicsCard(), false, 'cloud');
  } finally {
    aiService.setActiveProvider('ollama');
    provider.baseUrl = ollamaUrl;
  }
});

test('T6 an unload that fails does not stop the check', async () => {
  unloadStatus = 500;
  const b = makeBook('t6', 2);
  await editorialService.synthesizeNextChapters(b.bookId, 3);
  await resolver.whenBackgroundIdle();
  assert.equal(count('unload'), 1);
  assert.ok(b.ids.every((id) => links(id).length === 3));
});

test('T7 a question asked during sidecar work is answered between two chapters', async () => {
  const b = makeBook('t7', 3);
  let answer = null;
  onSidecar = async (kind) => {
    if (kind === 'rerank' && !answer) answer = aiService.generateText('A READER ASKS something.', {});
  };
  await editorialService.synthesizeNextChapters(b.bookId, 3);
  await resolver.whenBackgroundIdle();
  assert.equal((await answer).text, 'An answer.');
  assert.deepEqual(phases(), ['write', 'unload', 'sidecar', 'rerank-off', 'question', 'unload', 'sidecar', 'rerank-off', 'arbiter'], phases().join(' '));
  assert.equal(overlaps, 0);
  assert.ok(b.ids.every((id) => links(id).length === 3));
});

test('T8 while the sidecar stays busy, the language model is free', async () => {
  const b = makeBook('t8', 2);
  let busy = true;
  let asked = null;
  onSidecar = async (kind) => {
    if (kind !== 'embed' || !busy) return;
    if (!asked) asked = aiService.generateText('A READER ASKS something.', {}).then((r) => { busy = false; return r; });
    throw coded('EMBED_SIDECAR_BUSY');
  };
  await editorialService.synthesizeNextChapters(b.bookId, 3);
  await resolver.whenBackgroundIdle();
  assert.equal((await asked).text, 'An answer.', 'answered although the sidecar was busy');
  assert.ok(b.ids.every((id) => links(id).length === 3), 'checked once it was free');
});

test('T9 a chapter edited between the two parts gets links for its new text', async () => {
  const b = makeBook('t9', 2);
  await editorialService.synthesizeNextChapters(b.bookId, 3, { callerChecksSources: true });
  const edited = 'A new first paragraph.\n\nA new second paragraph.';
  let reranks = 0;
  onSidecar = async (kind) => {
    if (kind === 'rerank' && ++reranks === 2) smartChapterRepository.update(b.ids[0], { content: edited });
  };
  await resolver.triggerVerificationForBook(b.bookId);
  assert.equal(links(b.ids[0]).length, 2, 'two paragraphs, two rows');
  assert.equal(links(b.ids[1]).length, 3);
});

test('T10 Stop during the sidecar work finishes the chapter in hand, then ends the pass', async () => {
  const b = makeBook('t10', 3);
  await editorialService.synthesizeNextChapters(b.bookId, 3, { callerChecksSources: true });
  let stop = false;
  onSidecar = async (kind) => { if (kind === 'rerank') stop = true; };
  await assert.rejects(resolver.triggerVerificationForBook(b.bookId, { shouldStop: () => stop }), { code: 'SOURCE_CHECK_STOPPED' });
  assert.equal(count('rerank'), 1);
  assert.deepEqual(b.ids.map((id) => links(id).length), [3, 0, 0]);
});

test('T11 the reranker is unloaded once per turn; a refusal is tried again, a failure is not', async () => {
  const ask = () => aiService.generateText('A READER ASKS something.', {});
  await aiService.withoutModelCalls(async () => {});
  await ask();
  await ask();
  assert.equal(count('rerank-off'), 1);
  await aiService.withoutModelCalls(async () => {});
  rerankerOff = { ok: false, status: 409 };
  assert.equal((await ask()).text, 'An answer.', 'answered although the reranker is in use');
  rerankerOff = { ok: false, error: 'fetch failed' };
  assert.equal((await ask()).text, 'An answer.', 'answered although the sidecar is down');
  await ask();
  assert.equal(count('rerank-off'), 3);
});

let ollamaUrl = null;

(async () => {
  console.log('=== shared_card_turns_test.js ===');
  getDatabase();
  // A pass that never ends must fail, not hang the suite.
  const guard = setTimeout(() => { console.error('TIMED OUT'); process.exit(1); }, 120000);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  ollamaUrl = `http://127.0.0.1:${server.address().port}`;
  aiService.setActiveProvider('ollama');
  const provider = aiService.getActiveProvider();
  const origProvider = { baseUrl: provider.baseUrl, model: provider.model };
  Object.assign(provider, { baseUrl: ollamaUrl, model: 'stub' });
  Object.assign(resolver.retryConfig, { pauseMs: 20, probeTimeoutMs: 500, waitBudgetMs: 5000 });
  // The busy-sidecar wait first asks whether the sidecar is alive.
  const sidecarBase = require('../services/ai/sidecarBase');
  Object.assign(sidecarBase, {
    checkReady: async () => ({ ready: true }),
    checkModelReady: async () => ({ state: 'LOADED' }),
    unloadModel: async (name) => { log.push(name === 'reranker' ? 'rerank-off' : `${name}-off`); return rerankerOff; },
  });

  let failed = 0;
  for (const { name, fn } of tests) {
    log = [];
    overlaps = 0;
    unloadStatus = 200;
    onSidecar = async () => {};
    rerankerOff = { ok: true, status: 200 };
    aiService._rerankerLoaded = false;
    try {
      await fn();
      console.log(`  ok  ${name}`);
    } catch (err) {
      failed++;
      console.error(`  FAIL ${name}\n`, err);
    } finally {
      delete aiService.sharesGraphicsCard; // T4 replaces it on the instance
      await resolver.whenBackgroundIdle();
    }
  }
  clearTimeout(guard);
  Object.assign(embeddingService, { embedText: orig.embedText, embedChunk: orig.embedChunk, embedTexts: orig.embedTexts, cosineSimilarity: orig.cosineSimilarity });
  Object.assign(nlpClient, { rerankBatchMulti: orig.rerankBatchMulti });
  Object.assign(provider, origProvider);
  server.close();
  // The compression harness (build4_14) measures the book with the most chapters in this database;
  // these mock ones are not compressed 5:1.
  for (const id of madeBooks) bookRepository.delete(id);
  if (failed) { console.error(`shared_card_turns_test: ${failed} FAILED`); process.exit(1); }
  console.log(`shared_card_turns_test: all ${tests.length} passed`);
  process.exit(0);
})();
