/**
 * backend/services/ingestion/importProgress.js
 *
 * What the user sees while an import runs (DunneCorp UI standard v3, §13):
 * - that work is happening: the step running now, in plain words;
 * - that it has not hung: when the pipeline last did something, so the UI can
 *   show time since then and warn once it has gone quiet for too long;
 * - when it will likely finish: estimated from earlier imports on THIS
 *   computer (their per-stage times in import_queue.stages_json, scaled by
 *   size), or an explicit "no estimate yet" when there are none.
 *
 * Activity lives in memory (it only matters while the backend runs). History
 * comes from the database, which is per computer, so estimates reflect this
 * machine's disk, memory and language model.
 */

'use strict';

const { getDatabase } = require('../../db/database');
const turnstile = require('../ai/turnstile');

// Stages in pipeline order, as recorded in import_queue.stages_json.
const STAGES = ['ingest', 'semantic_index', 'classify', 'outline', 'synopsis', 'synthesis', 'attribution'];
// Ingest scales with the file; every later stage with the book's words.
const SIZE_UNIT = { ingest: 'mb' };

const HISTORY_LIMIT = 30; // most recent completed imports used for estimates
const HISTORY_TTL_MS = 60_000;
const QUIET_AFTER_SEC = 180; // warn after this much silence...
const LLM_GRACE_SEC = 60; // ...or, while waiting for the language model, its timeout plus this
const NOTE_THROTTLE_MS = 1000;

/** @type {{ at: number, detail: string | null, waitingForModelSince: number | null, modelTimeoutSec: number | null }} */
const activity = { at: 0, detail: null, detailAt: 0, waitingForModelSince: null, modelTimeoutSec: null, modelCalls: 0, modelCallsSent: 0 };
let lastEmit = 0;
let run = 0; // counts resetActivity() calls: a model call from before the last one is not this import's
let historyCache = { at: 0, rates: null, imports: 0 };
let emitter = null; // set by the queue service: () => void, pushes an update to the UI

function setUpdateEmitter(fn) {
  emitter = typeof fn === 'function' ? fn : null;
}

function emitThrottled() {
  const now = Date.now();
  if (emitter && now - lastEmit >= NOTE_THROTTLE_MS) {
    lastEmit = now;
    try { emitter(); } catch (_) { /* never let telemetry break the pipeline */ }
  }
}

/**
 * Records that the pipeline did something. `detail` is a short phrase for the
 * UI ("Indexing: batch 3 of 5"); omit it to only refresh the heartbeat.
 */
function note(detail) {
  activity.at = Date.now();
  if (typeof detail === 'string' && detail) {
    activity.detail = detail;
    activity.detailAt = activity.at;
  }
  emitThrottled();
}

/**
 * A language-model call started; silence until it returns is expected.
 * @returns {number} pass it to modelCallSent() and modelCallFinished(): a call that began before
 *   an import (a chapter being compressed again) must not end that import's own wait
 */
function modelCallStarted(timeoutMs) {
  activity.at = Date.now();
  // Calls can overlap (bounded synthesis concurrency): count them, and keep
  // the time the first one of this run of overlapping calls started.
  if (activity.modelCalls === 0) activity.waitingForModelSince = activity.at;
  activity.modelCalls += 1;
  const sec = Number(timeoutMs) > 0 ? Math.round(Number(timeoutMs) / 1000) : null;
  activity.modelTimeoutSec = Math.max(activity.modelTimeoutSec || 0, sec || 0) || null;
  emitThrottled();
  return run;
}

/**
 * A model call left the queue and was sent. The wait is timed from here: time spent queued
 * behind another request is not the model being slow, and counting it would bring the
 * "No progress" note before the call's own time limit has run.
 */
function modelCallSent(startedIn = run) {
  if (startedIn !== run || activity.modelCalls === 0) return;
  activity.at = Date.now();
  if (activity.modelCallsSent === 0) activity.waitingForModelSince = activity.at;
  activity.modelCallsSent += 1;
  emitThrottled();
}

/** @param {boolean} [sent] whether modelCallSent() was called for this call */
function modelCallFinished(sent = false, startedIn = run) {
  if (startedIn !== run) return;
  activity.modelCalls = Math.max(0, activity.modelCalls - 1);
  if (sent) activity.modelCallsSent = Math.max(0, activity.modelCallsSent - 1);
  if (activity.modelCalls === 0) {
    activity.modelCallsSent = 0;
    activity.waitingForModelSince = null;
    activity.modelTimeoutSec = null;
  }
  note();
}

/** A wait for a turn on a shared computer began, moved or ended (turnstile.js): shown at once. */
function turnChanged() {
  activity.at = Date.now();
  if (emitter) {
    lastEmit = activity.at;
    try { emitter(); } catch (_) { /* never let telemetry break the pipeline */ }
  }
}

/** Clears activity when a task starts or ends, so one import's state never leaks into the next. */
function resetActivity() {
  run += 1;
  activity.at = Date.now();
  activity.detail = null;
  activity.detailAt = 0;
  activity.waitingForModelSince = null;
  activity.modelTimeoutSec = null;
  activity.modelCalls = 0;
  activity.modelCallsSent = 0;
}

function invalidateHistory() {
  historyCache = { at: 0, rates: null, imports: 0 };
}

function parseStages(raw) {
  let list = raw;
  if (!Array.isArray(list)) {
    try { list = JSON.parse(raw || '[]'); } catch (_) { list = []; }
  }
  return Array.isArray(list) ? list.filter((s) => s && typeof s === 'object') : [];
}

function parseMeta(raw) {
  if (raw && typeof raw === 'object') return raw;
  try { return JSON.parse(raw || '{}') || {}; } catch (_) { return {}; }
}

function stageSeconds(entry) {
  if (!entry || !entry.started_at || !entry.completed_at) return null;
  // Waiting for a turn on a shared computer says nothing about the work's own speed.
  const s = (Date.parse(entry.completed_at) - Date.parse(entry.started_at) - (Number(entry.waited_ms) || 0)) / 1000;
  return Number.isFinite(s) && s >= 0 ? s : null;
}

function bookWords(db, bookId) {
  if (!bookId) return null;
  try {
    const row = db.prepare('SELECT COALESCE(SUM(word_count), 0) AS words FROM chapters WHERE book_id = ?').get(bookId);
    return row && row.words > 0 ? row.words : null;
  } catch (_) {
    return null;
  }
}

function fileMb(meta) {
  const bytes = Number(meta.file_size ?? meta.fileSize ?? meta.size);
  return Number.isFinite(bytes) && bytes > 0 ? bytes / (1024 * 1024) : null;
}

function sizeFor(stage, words, mb) {
  if (SIZE_UNIT[stage] === 'mb') return mb === null ? null : Math.max(mb, 0.05);
  return words === null ? null : Math.max(words / 1000, 0.5);
}

function median(values) {
  const v = [...values].sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/**
 * Seconds per unit (MB for ingest, 1,000 words otherwise) for each stage, the
 * median over recent completed imports on this computer.
 */
function stageRates() {
  if (historyCache.rates && Date.now() - historyCache.at < HISTORY_TTL_MS) return historyCache;
  const db = getDatabase();
  let rows = [];
  try {
    rows = db.prepare(`
      SELECT book_id, stages_json, source_meta FROM import_queue
      WHERE status = 'completed' AND stages_json IS NOT NULL
      ORDER BY completed_at DESC LIMIT ?
    `).all(HISTORY_LIMIT);
  } catch (_) {
    rows = [];
  }
  const samples = Object.fromEntries(STAGES.map((s) => [s, []]));
  let imports = 0;
  for (const row of rows) {
    const stages = parseStages(row.stages_json);
    const words = bookWords(db, row.book_id);
    const mb = fileMb(parseMeta(row.source_meta));
    let used = false;
    for (const entry of stages) {
      if (!samples[entry.stage] || entry.status !== 'done') continue;
      const secs = stageSeconds(entry);
      const size = sizeFor(entry.stage, words, mb);
      if (secs === null || size === null) continue;
      samples[entry.stage].push(secs / size);
      used = true;
    }
    if (used) imports += 1;
  }
  const rates = Object.fromEntries(STAGES.map((s) => [s, median(samples[s])]));
  historyCache = { at: Date.now(), rates, imports };
  return historyCache;
}

/**
 * Progress details for a running task, added to its queue row.
 * @returns {{
 *   lastActivityAt: string|null, activityDetail: string|null,
 *   turn: { state: 'waiting'|'paused', since: string }|null,
 *   waitingForModelSince: string|null, quietAfterSec: number,
 *   estimate: { remainingSec: number|null, basisImports: number, reason: string|null, stageOverdue: boolean }
 * }}
 */
function describe(task) {
  const now = Date.now();
  const stages = parseStages(task.stages || task.stages_json);

  // Heartbeat: the latest of noted activity and any stage timestamp.
  let lastAt = activity.at || 0;
  let lastStageChange = 0;
  for (const entry of stages) {
    for (const t of [entry.started_at, entry.completed_at]) {
      const ms = t ? Date.parse(t) : NaN;
      if (Number.isFinite(ms) && ms > lastAt) lastAt = ms;
      if (Number.isFinite(ms) && ms > lastStageChange) lastStageChange = ms;
    }
  }
  // A note belongs to the stage it was made in ("Indexing: batch 8 of 8");
  // once a later stage starts, the UI falls back to that stage's own label.
  const detail = activity.detail && activity.detailAt >= lastStageChange ? activity.detail : null;
  if (!lastAt && task.started_at) lastAt = Date.parse(task.started_at) || 0;

  const quietAfterSec = activity.waitingForModelSince && activity.modelTimeoutSec
    ? Math.max(QUIET_AFTER_SEC, activity.modelTimeoutSec + LLM_GRACE_SEC)
    : QUIET_AFTER_SEC;

  const hold = turnstile.holds()[0] || null;

  return {
    lastActivityAt: lastAt ? new Date(lastAt).toISOString() : null,
    turn: hold && { state: hold.state, since: hold.since },
    activityDetail: hold ? hold.text : activity.waitingForModelSince ? 'Waiting for the language model' : detail,
    waitingForModelSince: activity.waitingForModelSince ? new Date(activity.waitingForModelSince).toISOString() : null,
    quietAfterSec,
    estimate: estimate(task, stages, now),
  };
}

function estimate(task, stages, now) {
  const history = stageRates();
  if (history.imports === 0) {
    return { remainingSec: null, basisImports: 0, reason: 'no_history', stageOverdue: false };
  }
  const db = getDatabase();
  const words = bookWords(db, task.book_id || task.bookId);
  const mb = fileMb(parseMeta(task.source_meta || task.sourceMeta));
  const byStage = Object.fromEntries(stages.map((s) => [s.stage, s]));

  let remaining = 0;
  let stageOverdue = false;
  for (const stage of STAGES) {
    const entry = byStage[stage];
    const status = entry ? entry.status : 'pending';
    if (status === 'done' || status === 'skipped' || status === 'failed') continue;
    const rate = history.rates[stage];
    const size = sizeFor(stage, words, mb);
    if (rate === null || rate === undefined) continue; // never seen on this computer: no basis
    if (size === null) {
      // Words are only known once the file is read.
      return { remainingSec: null, basisImports: history.imports, reason: 'size_unknown', stageOverdue: false };
    }
    const predicted = rate * size;
    if (status === 'running' && entry.started_at) {
      const waited = Math.max(0, turnstile.waitedMs() - (entry.waited_before_ms ?? turnstile.waitedMs()));
      const elapsed = (now - Date.parse(entry.started_at) - waited) / 1000;
      if (elapsed > predicted) {
        stageOverdue = true;
        continue; // past its usual time: count nothing more for this stage
      }
      remaining += predicted - elapsed;
    } else {
      remaining += predicted;
    }
  }
  return { remainingSec: Math.round(remaining), basisImports: history.imports, reason: null, stageOverdue };
}

module.exports = {
  note,
  modelCallStarted,
  modelCallSent,
  modelCallFinished,
  resetActivity,
  turnChanged,
  invalidateHistory,
  setUpdateEmitter,
  describe,
  stageRates,
  _internals: { median, sizeFor, STAGES, QUIET_AFTER_SEC, LLM_GRACE_SEC },
};
