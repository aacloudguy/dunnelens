/**
 * backend/services/ai/modelActivity.js
 *
 * What the language model is doing now, for the indicator that shows on every page (sidebar, or
 * the top band while the sidebar is hidden): GET /api/ai/activity.
 *
 * - Calls: aiService's wrapped provider.summarize() records every request here, whichever feature
 *   makes it, from the moment it is asked for (queued) until its answer or error. A call that has
 *   just ended stays listed for RECENT_MS, longer than the page's polling interval, so a short
 *   call is never missed.
 * - Work: a source check of a book. It calls the model only now and then; between calls it is
 *   still going on, so it is listed for as long as it runs.
 * - Holds: a shared computer where DunneLens waits for its turn, or was stopped (turnstile.js).
 * - Waiting: the source checks left from an earlier session, before they start
 *   (sourceCheckCatchUp.js).
 *
 * Memory only: it matters only while the backend runs.
 */

'use strict';

const usageContext = require('./usageContext');

const RECENT_MS = 8000; // the page asks every 3 s (useModelActivity.ts)
const RECOUNT_MS = 30_000;

let nextId = 1;
const calls = new Map(); // id -> call
const work = new Map(); // id -> { kind, bookId, done, total, since }
let recent = null; // the last call that ended
let waiting = null; // { reason: 'soon' | 'busy' | 'unavailable', count, books, chapters, at }

/**
 * A call was asked for. Reads the book and stage from usageContext, so call it in the caller's
 * own context. @returns {number} id for callSent() and callEnded()
 */
function callAsked({ remote, name }) {
  const ctx = usageContext.current();
  const id = nextId++;
  calls.set(id, {
    id,
    state: 'queued',
    stage: ctx ? ctx.stage : null,
    bookId: ctx ? ctx.bookId : null,
    remote: Boolean(remote),
    name: name || null,
    askedAt: Date.now(),
    sentAt: null,
  });
  return id;
}

function callSent(id) {
  const call = calls.get(id);
  if (!call) return;
  call.state = 'sent';
  call.sentAt = Date.now();
}

function callEnded(id, ok) {
  const call = calls.get(id);
  if (!call) return;
  calls.delete(id);
  // A call that never left the queue has nothing to report.
  if (call.sentAt) recent = { ...call, state: ok ? 'answered' : 'failed', endedAt: Date.now() };
}

/**
 * A source check of a book, or matching its sentences (sentenceLinkCatchUp.js), which never calls
 * the model. @returns {{ progress: (done: number) => void, end: () => void }}
 */
function startWork({ bookId, total, kind = 'sources' }) {
  const id = nextId++;
  const entry = { kind, bookId, done: 0, total, since: Date.now() };
  work.set(id, entry);
  return {
    progress(done) { entry.done = done; },
    end() {
      work.delete(id);
      if (waiting) waiting.at = 0; // it may have done some of the waiting ones
    },
  };
}

/**
 * Source checks that have not started, and why; null when there are none.
 * @param {{ reason: string, count: () => Array<{ bookId: string, chapters: number }> } | null} value
 *   count is asked again now and then: the reader may check, edit or delete a book meanwhile
 */
function setWaiting(value) {
  waiting = value ? { ...value, books: [], at: 0 } : null;
}

function describeWaiting() {
  if (!waiting) return null;
  if (Date.now() - waiting.at >= RECOUNT_MS) {
    waiting.books = waiting.count().filter((b) => b.chapters > 0);
    waiting.at = Date.now();
  }
  if (waiting.books.length === 0) return null;
  return {
    reason: waiting.reason,
    chapters: waiting.books.reduce((n, b) => n + b.chapters, 0),
    books: waiting.books.map((b) => ({ bookId: b.bookId, bookTitle: titleOf(b.bookId) })),
  };
}

function titleOf(bookId) {
  if (!bookId) return null;
  try {
    const book = require('../../repositories/bookRepository').getById(bookId);
    return (book && book.title) || null;
  } catch (_) {
    return null; // the indicator still shows, without the title
  }
}

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

function describeCall(call) {
  return {
    state: call.state,
    stage: call.stage,
    bookId: call.bookId,
    bookTitle: titleOf(call.bookId),
    remote: call.remote,
    name: call.name,
    since: iso(call.sentAt || call.askedAt),
  };
}

/** @returns {{ call: object|null, sent: number, queued: number, recent: object|null, checks: object[], waiting: object|null, holds: object[] }} */
function snapshot() {
  const all = [...calls.values()];
  const sent = all.filter((c) => c.state === 'sent');
  const queued = all.length - sent.length;
  const first = sent[0] || all[0] || null;
  const showRecent = !first && recent && Date.now() - recent.endedAt < RECENT_MS;
  return {
    call: first ? describeCall(first) : null, // the one running longest, else the first in the queue
    sent: sent.length,
    queued,
    recent: showRecent ? describeCall(recent) : null,
    checks: [...work.values()].map((w) => ({
      kind: w.kind, bookId: w.bookId, bookTitle: titleOf(w.bookId), done: w.done, total: w.total, since: iso(w.since),
    })),
    waiting: describeWaiting(),
    holds: require('./turnstile').holds(),
  };
}

/** Tests only. */
function reset() {
  calls.clear();
  work.clear();
  recent = null;
  waiting = null;
}

module.exports = { callAsked, callSent, callEnded, startWork, setWaiting, snapshot, reset, RECENT_MS };
