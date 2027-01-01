'use strict';
/**
 * Background source checks run one at a time (F65; review session 44 leftover).
 *
 * After a chapter is written, synthesisService queues its source check
 * (provenanceResolver.queueVerification) instead of starting it unawaited.
 *
 * T1 checks queued together run one at a time, in the order queued
 * T2 a chapter already waiting is not queued twice (same promise back)
 * T3 a chapter whose check began before it was queued again (the text changed under it) is
 *    checked again with force once that check ends; a check that began after the queueing
 *    stands, with no second pass
 * T4 a failing check does not stop the queue, and its promise resolves to null
 * T5 each check runs in the usage scope of the caller that queued it (cost ledger)
 * T6 synthesisService queues the check rather than calling verifyRepresentation directly
 */

const path = require('node:path');
const fs = require('node:fs');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const provenanceResolver = require('../services/semantic/provenanceResolver');
const usageContext = require('../services/ai/usageContext');

const realInner = provenanceResolver._verifyRepresentationInner;
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

let running = 0;
let maxRunning = 0;
let calls = [];
let failIds = new Set();

provenanceResolver._verifyRepresentationInner = async function (id, options = {}) {
  running++;
  maxRunning = Math.max(maxRunning, running);
  calls.push({ id, force: !!options.force, bookId: usageContext.current()?.bookId ?? null });
  try {
    await tick(10);
    if (failIds.has(id)) throw new Error(`boom ${id}`);
    return { representation_id: id };
  } finally {
    running--;
  }
};

function reset() {
  running = 0;
  maxRunning = 0;
  calls = [];
  failIds = new Set();
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('T1 queued checks run one at a time, in order', async () => {
  reset();
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const results = await Promise.all(ids.map((id) => provenanceResolver.queueVerification(id)));
  assert.equal(maxRunning, 1);
  assert.deepEqual(calls.map((c) => c.id), ids);
  assert.deepEqual(results.map((r) => r.representation_id), ids);
});

test('T2 a chapter already waiting is not queued twice', async () => {
  reset();
  const first = provenanceResolver.queueVerification('x');
  const p1 = provenanceResolver.queueVerification('y');
  const p2 = provenanceResolver.queueVerification('y');
  assert.equal(p1, p2);
  await Promise.all([first, p1]);
  assert.deepEqual(calls.map((c) => c.id), ['x', 'y']);
});

test('T3 a check that began before the queueing is redone with force; one after stands', async () => {
  reset();
  // Began before: e.g. the previous compression's check, still running when the text changed.
  const earlier = provenanceResolver.verifyRepresentation('s');
  await tick(1);
  const queued = provenanceResolver.queueVerification('s');
  await Promise.all([earlier, queued]);
  assert.deepEqual(calls, [
    { id: 's', force: false, bookId: null },
    { id: 's', force: true, bookId: null },
  ]);
  assert.equal(maxRunning, 1);

  // Began after: the queue waits for it and then takes the stored result (no force).
  reset();
  const blocker = provenanceResolver.queueVerification('blocker');
  const queued2 = provenanceResolver.queueVerification('t');
  const later = provenanceResolver.verifyRepresentation('t');
  await Promise.all([blocker, queued2, later]);
  assert.deepEqual(calls.map((c) => [c.id, c.force]), [['blocker', false], ['t', false], ['t', false]]);
  assert.equal(maxRunning, 2, 'the direct call is not held back by the queue');
});

test('T4 a failing check does not stop the queue', async () => {
  reset();
  failIds.add('bad');
  const origWarn = console.warn;
  const warned = [];
  console.warn = (...a) => warned.push(a.join(' '));
  try {
    const [bad, good] = await Promise.all([
      provenanceResolver.queueVerification('bad'),
      provenanceResolver.queueVerification('good'),
    ]);
    assert.equal(bad, null);
    assert.equal(good.representation_id, 'good');
  } finally {
    console.warn = origWarn;
  }
  assert.ok(warned.some((w) => w.includes('Background source check failed for bad')));
});

test('T5 each check keeps the usage scope of the caller that queued it', async () => {
  reset();
  const p1 = usageContext.withBook('book-1', () => provenanceResolver.queueVerification('c1'));
  const p2 = usageContext.withBook('book-2', () => provenanceResolver.queueVerification('c2'));
  await Promise.all([p1, p2]);
  assert.deepEqual(calls.map((c) => [c.id, c.bookId]), [['c1', 'book-1'], ['c2', 'book-2']]);
});

test('T6 synthesisService queues the check', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'services', 'synthesis', 'synthesisService.js'), 'utf8');
  assert.match(src, /provenanceResolver\.queueVerification\(targetSmartId\)/);
  // Only the awaited call (custom resynthesis, awaitProvenance) may remain.
  const direct = src.match(/(await\s+)?provenanceResolver\s*\.verifyRepresentation\(targetSmartId\)/g) || [];
  assert.ok(direct.length > 0 && direct.every((m) => m.startsWith('await')), direct.join(' | '));
});

(async () => {
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      await provenanceResolver.whenBackgroundIdle();
      console.log(`  ok  ${name}`);
    } catch (err) {
      failed++;
      console.error(`  FAIL ${name}\n${err.stack}`);
      await provenanceResolver.whenBackgroundIdle();
    }
  }
  provenanceResolver._verifyRepresentationInner = realInner;
  if (failed) {
    console.error(`${failed} of ${tests.length} failed`);
    process.exit(1);
  }
  console.log(`background_source_check_test: all ${tests.length} passed`);
  process.exit(0);
})();
