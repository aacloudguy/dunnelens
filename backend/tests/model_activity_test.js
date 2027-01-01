'use strict';
/**
 * The indicator for the language model (GET /api/ai/activity): every call shows, whichever
 * feature makes it, and so does work that waits.
 *
 * T1 a call through the wrapped provider: queued, sent, answered, with its book and stage
 * T2 calls in line behind another one are counted; one that never left the queue leaves no trace
 * T3 a failed call says so; cloud and another computer are remote, this computer is not
 * T4 a source check is listed for as long as it runs, also when it fails
 * T5 waiting checks: the reason, recounted after a check, gone when there are none
 * T6 a call from before an import does not end that import's own wait
 * T7 the words for each state (frontend/src/lib/modelActivity.ts)
 * T8 the route
 *
 * The real Ollama provider runs against a fake server (global.fetch): no model or network.
 */

const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');
delete process.env.LOCAL_LLM_CONCURRENCY;

const assert = require('node:assert/strict');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const { getDatabase } = require('../db/database');
const bookRepository = require('../repositories/bookRepository');
const aiService = require('../services/ai/aiService');
const activity = require('../services/ai/modelActivity');
const usageContext = require('../services/ai/usageContext');
const importProgress = require('../services/ingestion/importProgress');

const tick = () => new Promise((r) => setTimeout(r, 10));
const realFetch = global.fetch;
const made = [];

/** A fake Ollama whose answers are given by hand. */
function fakeServer() {
  const open = [];
  global.fetch = (url) => new Promise((resolve, reject) => {
    if (!String(url).endsWith('/api/chat')) { reject(new Error('unexpected request')); return; }
    const body = { model: 'test-model', message: { content: 'ok' }, done_reason: 'stop' };
    open.push({
      answer: () => resolve({ ok: true, status: 200, json: async () => body, text: async () => '' }),
      fail: () => resolve({ ok: false, status: 500, statusText: 'broken', json: async () => ({}), text: async () => 'broken' }),
    });
  });
  return open;
}

async function main() {
  const book = bookRepository.create({ title: 'Activity test', author: 'Tester', content_type: 'research' });
  made.push(book.id);
  const provider = aiService.providers.get('ollama');
  const before = { url: provider.baseUrl, active: aiService.activeProviderName };
  aiService.activeProviderName = 'ollama';
  provider.baseUrl = 'http://10.1.2.3:11434';
  const ask = (stage) => usageContext.withBook(book.id, () => aiService.generateText('Hello', {}), stage);

  try {
    activity.reset();
    assert.deepEqual(activity.snapshot(), { call: null, sent: 0, queued: 0, recent: null, checks: [], waiting: null, holds: [] });

    // T1, T2
    const server = fakeServer();
    const first = ask('synthesis');
    const second = ask('synopsis');
    await tick();
    let s = activity.snapshot();
    assert.deepEqual([s.call.state, s.call.stage, s.call.bookTitle, s.call.remote, s.call.name], ['sent', 'synthesis', 'Activity test', true, '10.1.2.3']);
    assert.deepEqual([s.sent, s.queued, server.length], [1, 1, 1]);
    server[0].answer();
    await first;
    await tick();
    s = activity.snapshot();
    assert.deepEqual([s.call.stage, s.sent, s.queued, s.recent], ['synopsis', 1, 0, null], 'the next one took its turn');
    server[1].answer();
    await second;
    s = activity.snapshot();
    assert.deepEqual([s.call, s.recent.state, s.recent.stage], [null, 'answered', 'synopsis'], 'a short call is still listed');
    activity.reset();
    activity.callEnded(activity.callAsked({ remote: true, name: 'x' }), false);
    assert.equal(activity.snapshot().recent, null);
    console.log('  T1, T2 ok');

    // T3
    const failing = ask('question');
    failing.catch(() => {});
    await tick();
    server[2].fail();
    await assert.rejects(failing);
    assert.equal(activity.snapshot().recent.state, 'failed');
    assert.deepEqual(aiService.describeWhere(aiService.providers.get('openrouter')), { remote: true, name: 'OpenRouter' });
    provider.baseUrl = 'http://localhost:11434';
    assert.deepEqual(aiService.describeWhere(provider), { remote: false, name: null });
    provider.baseUrl = 'not an address';
    assert.equal(aiService.describeWhere(provider).remote, true);
    provider.baseUrl = 'http://10.1.2.3:11434';
    console.log('  T3 ok');

    // T4: the check itself is replaced; the book pass around it is real
    activity.reset();
    const smartChapters = require('../repositories/smartChapterRepository');
    for (const n of [1, 2]) {
      smartChapters.create({ id: `smart-${book.id}-${n}`, book_id: book.id, sequence: n, title: `Chapter ${n}`, status: 'generated', content: 'Text.' });
    }
    const resolver = require('../services/semantic/provenanceResolver');
    const realCheck = resolver._verifyWithRetry;
    const seen = [];
    resolver._verifyWithRetry = async (id) => {
      seen.push(activity.snapshot().checks[0]);
      if (id.endsWith('-2')) throw new Error('no answer');
    };
    try {
      await assert.rejects(resolver.triggerVerificationForBook(book.id));
    } finally {
      resolver._verifyWithRetry = realCheck;
    }
    assert.deepEqual(seen.map((c) => [c.bookTitle, c.done, c.total]), [['Activity test', 0, 2], ['Activity test', 1, 2]]);
    assert.deepEqual(activity.snapshot().checks, []);
    console.log('  T4 ok');

    // T5: the real catch-up, with a model that does not answer
    const catchUp = require('../services/semantic/sourceCheckCatchUp');
    let busy = true;
    const run = catchUp.runCatchUp({ books: [book.id], isBusy: () => busy, ready: async () => false, pollMs: 5 });
    await tick();
    s = activity.snapshot();
    assert.deepEqual([s.waiting.reason, s.waiting.chapters, s.waiting.books], ['busy', 2, [{ bookId: book.id, bookTitle: 'Activity test' }]]);
    busy = false;
    await run;
    assert.equal(activity.snapshot().waiting.reason, 'unavailable', 'it says so until the next start');
    getDatabase().prepare('DELETE FROM smart_chapters WHERE book_id = ?').run(book.id);
    activity.startWork({ bookId: book.id, total: 1 }).end();
    assert.equal(activity.snapshot().waiting, null, 'counted again after a check');
    console.log('  T5 ok');

    // T6
    importProgress.resetActivity();
    const waitingSince = () => importProgress.describe({ stages: [] }).waitingForModelSince;
    const old = importProgress.modelCallStarted(1000);
    importProgress.modelCallSent(old);
    importProgress.resetActivity(); // an import starts
    const own = importProgress.modelCallStarted(1000);
    importProgress.modelCallSent(own);
    importProgress.modelCallFinished(true, old);
    assert.ok(waitingSince(), 'the import still waits for its own call');
    importProgress.modelCallFinished(true, own);
    assert.equal(waitingSince(), null);
    console.log('  T6 ok');

    // T7
    const { describeModelActivity } = await import(pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'src', 'lib', 'modelActivity.ts')).href);
    const NOW = Date.parse('2026-12-23T12:00:00Z');
    const ago = (sec) => new Date(NOW - sec * 1000).toISOString();
    const call = { state: 'sent', stage: 'synthesis', bookId: 'b', bookTitle: 'A Book', remote: true, name: '10.1.2.3', since: ago(130) };
    const none = { call: null, sent: 0, queued: 0, recent: null, checks: [], waiting: null };
    const say = (o) => describeModelActivity({ ...none, ...o }, NOW);
    assert.equal(say({}), null);
    assert.deepEqual(say({ call, sent: 1, queued: 2 }), {
      tone: 'working', title: 'Language model on 10.1.2.3', task: 'Writing a chapter: A Book',
      notes: ['waiting 2 min so far', '2 requests next in line'], bookId: 'b',
    });
    assert.deepEqual(say({ call: { ...call, since: ago(1) }, sent: 2 }).notes, ['request sent', '1 other request at work']);
    assert.deepEqual([say({ call: { ...call, state: 'queued' }, queued: 1 })].map((t) => [t.tone, t.notes]), [['waiting', ['1 request waits for its turn']]]);
    const check = { bookId: 'b', bookTitle: 'A Book', done: 3, total: 67, since: ago(60) };
    assert.equal(say({ call: { ...call, stage: 'attribution' }, sent: 1, checks: [check] }).task, 'Checking sources, 3 of 67 chapters done: A Book');
    assert.deepEqual([say({ checks: [check] }).title, say({ checks: [check] }).task], ['Checking sources', '3 of 67 chapters done: A Book']);
    assert.equal(say({ recent: { ...call, state: 'answered' } }).tone, 'done');
    assert.equal(say({ recent: { ...call, state: 'failed' } }).tone, 'failed');
    assert.equal(say({ call: { ...call, remote: false, name: null }, sent: 1 }).title, 'Language model on this computer');
    const waits = { reason: 'busy', chapters: 67, books: [{ bookId: 'b', bookTitle: 'A Book' }] };
    assert.deepEqual(say({ waiting: waits }), {
      tone: 'waiting', title: 'Source check waiting', task: '67 chapters: A Book', notes: ['starts when nothing else is running'], bookId: 'b',
    });
    assert.ok(say({ call, sent: 1, waiting: waits }).notes.includes('67 chapters wait for a source check'));
    const hold = { state: 'waiting', text: 'Waiting for a turn on studio, 2nd in line', reason: 'the GPU is held by another', since: ago(130) };
    assert.deepEqual(say({ call: { ...call, state: 'queued' }, queued: 1, holds: [hold] }), {
      tone: 'waiting', title: hold.text, task: 'Writing a chapter: A Book',
      notes: ['waiting 2 min so far', 'the GPU is held by another'], bookId: 'b',
    });
    assert.deepEqual(say({ call, sent: 1, holds: [hold] }).notes, ['waiting 2 min so far', hold.text], 'a request at work comes first');
    assert.equal(say({ checks: [check], holds: [hold] }).title, hold.text, 'a source check in line is not at work');
    const paused = say({ holds: [{ ...hold, state: 'paused', text: 'Paused on studio by its owner', reason: 'game night' }] });
    assert.deepEqual([paused.paused, paused.title, paused.task, paused.notes.at(-1)], [true, 'Paused on studio by its owner', null, 'game night']);
    console.log('  T7 ok');

    // T8
    global.fetch = realFetch;
    const app = require('../server');
    const web = http.createServer(app);
    await new Promise((r) => web.listen(0, '127.0.0.1', r));
    const res = await fetch(`http://127.0.0.1:${web.address().port}/api/ai/activity`);
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(await res.json()).sort(), ['call', 'checks', 'holds', 'queued', 'recent', 'sent', 'waiting']);
    await new Promise((r) => web.close(r));
    console.log('  T8 ok');
  } finally {
    global.fetch = realFetch;
    provider.baseUrl = before.url;
    aiService.activeProviderName = before.active;
    activity.reset();
    for (const id of made) bookRepository.delete(id);
  }
}

console.log('Language model indicator (modelActivity)');
main().then(() => { console.log('All passed'); process.exit(0); }, (err) => { console.error(err); process.exit(1); });
