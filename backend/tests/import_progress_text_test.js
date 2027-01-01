'use strict';
/**
 * The words a running import shows (UI standard §13): frontend/src/lib/importProgress.ts,
 * loaded through Node's type stripping. The sidebar, the Import page and the queue all use it,
 * and the frontend has no test runner of its own.
 *
 * T1 formatDuration: seconds, minutes, hours, rounding and negatives
 * T2 no progress info: the step from the stage, nothing else
 * T3 heartbeat: active now, last activity N ago, waiting for the language model
 * T4 quiet: "No progress" after quietAfterSec, the language-model wording while waiting, never
 *    with an unreadable timestamp
 * T5 estimate: no history, size unknown, counting down between snapshots, overdue, run out,
 *    "1 earlier import" in the singular
 * T6 the step words: activityDetail, then stageLabel, then stageName, then "Working"
 */

const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

const lib = pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'src', 'lib', 'importProgress.ts')).href;

const NOW = Date.parse('2026-12-05T12:00:00Z');
const ago = (sec) => new Date(NOW - sec * 1000).toISOString();

function task(info, extra = {}) {
  return { id: 't1', status: 'processing', stageLabel: 'Indexing', stageName: 'embedding', progressInfo: info, ...extra };
}

function info(overrides = {}) {
  return {
    lastActivityAt: ago(2),
    activityDetail: 'Indexing: batch 3 of 5',
    waitingForModelSince: null,
    quietAfterSec: 180,
    estimate: { remainingSec: 600, basisImports: 4, reason: null, stageOverdue: false },
    receivedAt: NOW,
    ...overrides,
  };
}

async function run() {
  console.log('=== import_progress_text_test.js ===');
  const { formatDuration, describeImportProgress } = await import(lib);

  console.log('T1: formatDuration');
  assert.equal(formatDuration(0), '0 s');
  assert.equal(formatDuration(-5), '0 s');
  assert.equal(formatDuration(59.4), '59 s');
  assert.equal(formatDuration(60), '1 min');
  assert.equal(formatDuration(89), '1 min');
  assert.equal(formatDuration(90), '2 min');
  assert.equal(formatDuration(3599), '1 h');
  assert.equal(formatDuration(3660), '1 h 1 min');
  assert.equal(formatDuration(7200), '2 h');

  console.log('T1b: in line for a shared computer');
  const inLine = info({ turn: { state: 'waiting', since: ago(1200) }, activityDetail: 'Waiting for a turn on studio', lastActivityAt: ago(1200) });
  const said = describeImportProgress(task(inLine), NOW + 60_000);
  assert.deepEqual([said.step, said.heartbeat, said.quiet], ['Waiting for a turn on studio', 'waiting 21 min so far', false], 'never called stuck');
  assert.match(said.estimate, /^About 10 min left after the wait,/, 'the clock stands still meanwhile');
  assert.match(describeImportProgress(task(info({ turn: { state: 'paused', since: ago(5) } })), NOW).heartbeat, /resume it in Settings/);

  console.log('T2: no progress info');
  assert.deepEqual(describeImportProgress(task(null), NOW), {
    step: 'Indexing', heartbeat: null, estimate: null, estimateShort: null, quiet: false, quietMessage: null,
  });

  console.log('T3: heartbeat');
  assert.equal(describeImportProgress(task(info({ lastActivityAt: ago(4) })), NOW).heartbeat, 'active now');
  assert.equal(describeImportProgress(task(info({ lastActivityAt: ago(5) })), NOW).heartbeat, 'last activity 5 s ago');
  assert.equal(describeImportProgress(task(info({ lastActivityAt: ago(130) })), NOW).heartbeat, 'last activity 2 min ago');
  // A future timestamp (clock skew) reads as active, not as a negative time.
  assert.equal(describeImportProgress(task(info({ lastActivityAt: ago(-30) })), NOW).heartbeat, 'active now');
  assert.equal(describeImportProgress(task(info({ lastActivityAt: null })), NOW).heartbeat, null);
  assert.equal(describeImportProgress(task(info({ waitingForModelSince: ago(3) })), NOW).heartbeat, null);
  assert.equal(describeImportProgress(task(info({ waitingForModelSince: ago(75) })), NOW).heartbeat, 'waiting 1 min so far');

  console.log('T4: quiet');
  let r = describeImportProgress(task(info({ lastActivityAt: ago(180) })), NOW);
  assert.equal(r.quiet, false, 'exactly at the limit is not yet quiet');
  r = describeImportProgress(task(info({ lastActivityAt: ago(240) })), NOW);
  assert.equal(r.quiet, true);
  assert.equal(r.quietMessage, 'No progress for 4 min. The import may be stuck: check the log below, or cancel and try again.');
  r = describeImportProgress(task(info({ lastActivityAt: ago(400), waitingForModelSince: ago(400), quietAfterSec: 330 })), NOW);
  assert.equal(r.quiet, true);
  assert.match(r.quietMessage, /^The language model has not answered for 7 min, longer than its time limit\./);
  assert.equal(r.heartbeat, 'waiting 7 min so far');
  r = describeImportProgress(task(info({ lastActivityAt: 'not a date' })), NOW);
  assert.equal(r.quiet, false);
  assert.equal(r.quietMessage, null);
  assert.equal(r.heartbeat, null);

  console.log('T5: estimate');
  r = describeImportProgress(task(info({ estimate: { remainingSec: null, basisImports: 0, reason: 'no_history', stageOverdue: false } })), NOW);
  assert.equal(r.estimate, 'First import on this computer: no time estimate yet');
  assert.equal(r.estimateShort, 'no estimate yet');
  r = describeImportProgress(task(info({ estimate: { remainingSec: null, basisImports: 3, reason: 'size_unknown', stageOverdue: false } })), NOW);
  assert.equal(r.estimate, 'Time estimate once the file is read');
  assert.equal(r.estimateShort, null);
  r = describeImportProgress(task(info()), NOW);
  assert.equal(r.estimate, 'About 10 min left, going by 4 earlier imports here');
  assert.equal(r.estimateShort, 'about 10 min left');
  // Counts down between snapshots from the client clock.
  r = describeImportProgress(task(info()), NOW + 240_000);
  assert.equal(r.estimateShort, 'about 6 min left');
  r = describeImportProgress(task(info({ receivedAt: undefined })), NOW + 240_000);
  assert.equal(r.estimateShort, 'about 10 min left', 'no receivedAt: no countdown');
  r = describeImportProgress(task(info()), NOW + 600_000);
  assert.equal(r.estimate, 'Taking longer than usual on this computer');
  assert.equal(r.estimateShort, 'longer than usual');
  r = describeImportProgress(task(info({ estimate: { remainingSec: 600, basisImports: 4, reason: null, stageOverdue: true } })), NOW);
  assert.equal(r.estimateShort, 'longer than usual');
  r = describeImportProgress(task(info({ estimate: { remainingSec: 45, basisImports: 1, reason: null, stageOverdue: false } })), NOW);
  assert.equal(r.estimate, 'About 45 s left, going by 1 earlier import here');
  r = describeImportProgress(task(info({ estimate: { remainingSec: null, basisImports: 2, reason: null, stageOverdue: false } })), NOW);
  assert.equal(r.estimate, null);
  assert.equal(r.estimateShort, null);

  console.log('T6: the step words');
  assert.equal(describeImportProgress(task(info()), NOW).step, 'Indexing: batch 3 of 5');
  assert.equal(describeImportProgress(task(info({ activityDetail: null })), NOW).step, 'Indexing');
  assert.equal(describeImportProgress(task(info({ activityDetail: null }), { stageLabel: null }), NOW).step, 'embedding');
  assert.equal(describeImportProgress(task(null, { stageLabel: null, stageName: null }), NOW).step, 'Working');

  console.log('import_progress_text_test: all passed');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
