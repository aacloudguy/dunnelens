'use strict';

// The cost ledger (llm_usage, F52): every language-model call made for a book
// is recorded with its book, chapter, stage, tokens and cost. The calls are
// metered in aiService's provider wrapper; usageContext says which book.
//
// Run: DB_PATH=storage/test-data.db node backend/tests/llm_usage_ledger_test.js

const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

if (!process.env.DB_PATH) {
  // Never run against the dev library.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-ledger-'));
  process.env.DB_PATH = path.join(dir, 'ledger.db');
}

const { getDatabase } = require('../db/database');
const aiService = require('../services/ai/aiService');
const usageContext = require('../services/ai/usageContext');

console.log('=== llm_usage_ledger_test.js ===');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(err);
    failed++;
    process.exitCode = 1;
  }
}

// A stub provider registered like the real ones, so it gets the same wrapper.
function stubProvider(name, result) {
  return {
    providerType: 'local',
    timeoutMs: 1000,
    model: `${name}-model`,
    getName: () => name,
    async summarize() {
      return { summary: 'ok', provider: name, model: `${name}-model`, durationMs: 12, finish_reason: 'stop', ...result };
    },
  };
}

const db = getDatabase();
const now = new Date().toISOString();
const bookId = `ledger-book-${Date.now()}`;
db.prepare('INSERT INTO books (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)').run(bookId, 'Ledger Test', now, now);

const rowsFor = (id) => db.prepare('SELECT * FROM llm_usage WHERE book_id = ? ORDER BY created_at ASC, rowid ASC').all(id);

(async () => {
  aiService.registerProvider(stubProvider('stub-local', { usage: { prompt_tokens: 100, completion_tokens: 40 } }));
  aiService.registerProvider(stubProvider('stub-cloud', { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.0123 } }));

  await test('a call inside a book scope writes one row with book, stage and tokens', async () => {
    await usageContext.withBook(bookId, () => aiService.generateText('hello', { provider: 'stub-local' }), 'synthesis');
    const rows = rowsFor(bookId);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].stage, 'synthesis');
    assert.strictEqual(rows[0].provider, 'stub-local');
    assert.strictEqual(rows[0].model, 'stub-local-model');
    assert.strictEqual(rows[0].prompt_tokens, 100);
    assert.strictEqual(rows[0].completion_tokens, 40);
    assert.strictEqual(rows[0].total_tokens, 140);
    assert.strictEqual(rows[0].cost_estimate_usd, 0);
    assert.ok(rows[0].lifecycle_id, 'the row is tied to the book lifecycle');
  });

  await test('usageStage on generateText names the stage; the chapter is kept', async () => {
    await usageContext.run({ bookId, chapterId: 'sc-1', stage: 'synthesis' }, () =>
      aiService.generateText('x', { provider: 'stub-local', usageStage: 'attribution' }));
    const last = rowsFor(bookId).pop();
    assert.strictEqual(last.stage, 'attribution');
    assert.strictEqual(last.chapter_id, 'sc-1');
  });

  await test('OpenRouter-style usage.cost lands in cost_estimate_usd', async () => {
    await usageContext.withBook(bookId, () => aiService.generateText('x', { provider: 'stub-cloud' }), 'outline');
    const last = rowsFor(bookId).pop();
    assert.strictEqual(last.provider, 'stub-cloud');
    assert.strictEqual(last.total_tokens, 15);
    assert.ok(Math.abs(last.cost_estimate_usd - 0.0123) < 1e-9);
  });

  await test('a call outside any book scope writes nothing', async () => {
    const before = db.prepare('SELECT COUNT(*) AS n FROM llm_usage').get().n;
    await aiService.generateText('x', { provider: 'stub-local' });
    const after = db.prepare('SELECT COUNT(*) AS n FROM llm_usage').get().n;
    assert.strictEqual(after, before);
  });

  await test('calls before the book exists are held, then charged by settle()', async () => {
    const lateBook = `${bookId}-late`;
    await usageContext.isolated({ stage: 'import' }, async () => {
      await usageContext.withStage('classify', () => aiService.generateText('x', { provider: 'stub-local' }));
      assert.strictEqual(rowsFor(lateBook).length, 0, 'nothing written before the book is known');
      db.prepare('INSERT INTO books (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)').run(lateBook, 'Late', now, now);
      assert.strictEqual(usageContext.settle(lateBook), 1);
    });
    const rows = rowsFor(lateBook);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].stage, 'classify');
  });

  await test('a scope that ends without a book drops its held calls', async () => {
    const before = db.prepare('SELECT COUNT(*) AS n FROM llm_usage').get().n;
    await usageContext.isolated({ stage: 'import' }, async () => {
      await aiService.generateText('x', { provider: 'stub-local' });
      assert.strictEqual(usageContext.settle(null), 0);
    });
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM llm_usage').get().n, before);
  });

  await test('two isolated scopes never share held calls', async () => {
    let seenInB = -1;
    await Promise.all([
      usageContext.isolated({}, async () => {
        await aiService.generateText('a', { provider: 'stub-local' });
        await new Promise((r) => setTimeout(r, 20));
        assert.strictEqual(usageContext.current().pending.length, 1);
        usageContext.settle(null);
      }),
      usageContext.isolated({}, async () => {
        await new Promise((r) => setTimeout(r, 5));
        seenInB = usageContext.current().pending.length;
        usageContext.settle(null);
      }),
    ]);
    assert.strictEqual(seenInB, 0);
  });

  await test('a failing ledger write never fails the model call', async () => {
    const lifecycle = require('../services/lifecycle/bookLifecycleService');
    const orig = lifecycle.recordLLMUsage;
    lifecycle.recordLLMUsage = () => { throw new Error('disk full'); };
    try {
      const res = await usageContext.withBook(bookId, () => aiService.generateText('x', { provider: 'stub-local' }));
      assert.strictEqual(res.text, 'ok');
    } finally {
      lifecycle.recordLLMUsage = orig;
    }
  });

  await test('the lifecycle endpoint data sums the book’s usage', async () => {
    const llmUsageRepository = require('../repositories/llmUsageRepository');
    const rows = llmUsageRepository.getUsageByBookId(bookId);
    const total = rows.reduce((a, r) => a + r.total_tokens, 0);
    assert.strictEqual(total, 140 + 140 + 15);
  });

  // Entry points reached from routes with no scope of their own (session 41 review): each
  // opens its book's scope. Their inner work is stubbed with one metered call.
  const routeBook = `${bookId}-routes`;
  db.prepare('INSERT INTO books (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)').run(routeBook, 'Routes', now, now);
  const oneCall = async () => { await aiService.generateText('x', { provider: 'stub-local' }); return {}; };
  const entryPoints = [
    ['Book details → source check (provenance/verify)', 'attribution', () => {
      const resolver = require('../services/semantic/provenanceResolver');
      return [resolver, '_triggerVerificationForBookUnmetered', () => resolver.triggerVerificationForBook(routeBook)];
    }],
    ['book summary (POST /books/:id/summarize)', 'summary', () => {
      const s = require('../services/ai/intelligentSummarizer');
      return [s, '_generateBookSummaryUnmetered', () => s.generateBookSummary(routeBook)];
    }],
    ['chapter summary (POST /chapters/:id/summarize)', 'summary', () => {
      db.prepare('INSERT INTO chapters (id, book_id, number, title, content, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?)')
        .run(`${routeBook}-ch1`, routeBook, 'One', 'Text.', now, now);
      return [aiService, '_summarizeChapterUnmetered', () => aiService.summarizeChapter(`${routeBook}-ch1`)];
    }],
    ['outline (POST /books/:id/editorial/generate)', 'outline', () => {
      const e = require('../services/synthesis/editorialService');
      return [e, 'planChapters', () => e.generateSingleBookOutline(routeBook).catch(() => {})];
    }],
  ];
  for (const [label, stage, setup] of entryPoints) {
    await test(`${label} is charged to the book as '${stage}'`, async () => {
      const [obj, method, call] = setup();
      const orig = obj[method];
      obj[method] = method === 'planChapters'
        ? async () => { await oneCall(); return { chapters: [], activeCandidates: [], isMultiSource: false }; }
        : oneCall;
      const before = rowsFor(routeBook).length;
      try {
        await call();
      } finally {
        obj[method] = orig;
      }
      const rows = rowsFor(routeBook);
      assert.strictEqual(rows.length, before + 1, 'one row written');
      assert.strictEqual(rows[rows.length - 1].stage, stage);
    });
  }

  // Clean up.
  const ids = [bookId, `${bookId}-late`, routeBook];
  db.prepare('DELETE FROM chapters WHERE book_id = ?').run(routeBook);
  db.prepare('DELETE FROM smart_chapters WHERE book_id = ?').run(routeBook);
  db.prepare('DELETE FROM editorial_outlines WHERE collectionId = ?').run(routeBook);
  db.prepare('DELETE FROM llm_usage WHERE book_id IN (?, ?, ?)').run(...ids);
  db.prepare('DELETE FROM book_lifecycle WHERE book_id IN (?, ?, ?)').run(...ids);
  db.prepare('DELETE FROM books WHERE id IN (?, ?, ?)').run(...ids);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();
