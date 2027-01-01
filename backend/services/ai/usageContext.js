'use strict';

/**
 * Which book, chapter and pipeline stage a language-model call belongs to,
 * so the cost ledger (`llm_usage`, F52) can record it. Every call goes
 * through aiService's wrapped provider.summarize(), which reads this context
 * and calls record(). Nothing has to pass ids down through the pipeline.
 *
 *   usageContext.run({ bookId, stage: 'synthesis' }, () => work())
 *   usageContext.withStage('classify', () => work())
 *
 * An import task starts with no book (the book row is made while parsing),
 * so calls made before then are held in the scope and written by
 * settle(bookId) when the task ends. A scope that ends without a book (failed
 * or cancelled import) drops them: there is no book to charge.
 *
 * Telemetry never breaks the pipeline: record() swallows its own errors.
 */

const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();
let warnedOnce = false;

function current() {
  return als.getStore() || null;
}

/** Start a new scope. Fields not given are inherited from the enclosing scope. */
function run(ctx, fn) {
  const parent = current();
  const store = {
    bookId: ctx.bookId !== undefined ? ctx.bookId : (parent ? parent.bookId : null),
    chapterId: ctx.chapterId !== undefined ? ctx.chapterId : (parent ? parent.chapterId : null),
    stage: ctx.stage || (parent ? parent.stage : null) || 'synthesis',
    // Pending calls belong to the outermost scope that has no book yet.
    pending: parent ? parent.pending : [],
  };
  return als.run(store, fn);
}

/** A fresh top-level scope: inherits nothing (one per import task). */
function isolated(ctx, fn) {
  return als.run({
    bookId: ctx.bookId || null,
    chapterId: ctx.chapterId || null,
    stage: ctx.stage || 'synthesis',
    pending: [],
  }, fn);
}

function withStage(stage, fn) {
  return run({ stage }, fn);
}

function withBook(bookId, fn, stage) {
  return run({ bookId, chapterId: null, ...(stage ? { stage } : {}) }, fn);
}

function writeRow(row) {
  try {
    // Lazy: bookLifecycleService pulls in repositories that need the DB.
    const bookLifecycleService = require('../lifecycle/bookLifecycleService');
    bookLifecycleService.recordLLMUsage(row);
  } catch (err) {
    if (!warnedOnce) {
      warnedOnce = true;
      console.warn(`[usage] Could not record a language-model call: ${err.message}`);
    }
  }
}

/**
 * Turn a provider result into a ledger row and write it (or hold it until the
 * scope knows its book). `result` is what provider.summarize() returned.
 */
function record(provider, result, latencyMs) {
  try {
    const ctx = current();
    if (!ctx || !result) return;
    const usage = result.usage || {};
    const prompt = Number(usage.prompt_tokens) || 0;
    const completion = Number(usage.completion_tokens) || 0;
    const row = {
      book_id: ctx.bookId,
      chapter_id: ctx.chapterId || null,
      stage: ctx.stage || 'synthesis',
      provider: result.provider || (provider && provider.getName ? provider.getName() : 'unknown'),
      model: result.model || (provider && provider.model) || 'unknown',
      prompt_tokens: prompt,
      completion_tokens: completion,
      total_tokens: Number(usage.total_tokens) || prompt + completion,
      cost_estimate_usd: Number(usage.cost) || 0,
      latency_ms: Number(result.durationMs) || Number(latencyMs) || 0,
      finish_reason: result.finish_reason || null,
    };
    if (row.book_id) writeRow(row);
    else ctx.pending.push(row);
  } catch (err) {
    if (!warnedOnce) {
      warnedOnce = true;
      console.warn(`[usage] Could not record a language-model call: ${err.message}`);
    }
  }
}

/** Write the calls held in this scope against bookId (or drop them when there is none). */
function settle(bookId) {
  const ctx = current();
  if (!ctx) return 0;
  const rows = ctx.pending.splice(0);
  if (!bookId) return 0;
  for (const row of rows) writeRow({ ...row, book_id: bookId });
  return rows.length;
}

module.exports = { run, isolated, withStage, withBook, record, settle, current };
