/**
 * backend/services/semantic/sourceCheckCatchUp.js
 *
 * Source checks missed in an earlier session (the app was closed, or the reading models did not
 * answer in time) are made up for a little after the app starts: one book at a time, and only
 * while no import or compression is running and nobody is listening to read aloud. With nothing missing it loads no model.
 *
 * It starts only when the language model answers too. Without it, close calls would be saved as
 * "Source check incomplete", and the chapter would then count as checked.
 *
 * A book is given up on after MAX_FAILED_PASSES failed passes since its last complete one;
 * "Check sources again" on the book's page always works.
 */

'use strict';

const { getDatabase } = require('../../db/database');
const smartChapterRepository = require('../../repositories/smartChapterRepository');

const MAX_FAILED_PASSES = 3;
const START_DELAY_MS = 2 * 60 * 1000;
const BUSY_POLL_MS = 30 * 1000;
const SIDECAR_WAIT_MS = 5 * 60 * 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Generated chapters with text but no source links. Chapters the reader has edited are left
 * out: their check stays the reader's decision.
 * @returns {string[]} chapter ids
 */
function uncheckedChapters(bookId) {
  const rows = getDatabase().prepare(`
    SELECT sc.id FROM smart_chapters sc
    WHERE sc.book_id = ? AND sc.status = 'generated' AND TRIM(COALESCE(sc.content, '')) <> ''
      AND NOT EXISTS (SELECT 1 FROM paragraph_attributions pa WHERE pa.smart_chapter_id = sc.id)
    ORDER BY sc.sequence ASC
  `).all(bookId);
  if (rows.length === 0) return [];
  const { hasEdits } = require('../lens/lensEditService');
  return rows.map((r) => r.id).filter((id) => !hasEdits(smartChapterRepository.getById(id)));
}

/** Failed book passes since the last complete one. A pass that was stopped does not count. */
function failedPasses(bookId) {
  return getDatabase().prepare(`
    SELECT COUNT(*) AS n FROM processing_jobs
    WHERE book_id = @bookId AND type = 'PROVENANCE_VERIFY' AND status = 'FAILED'
      AND id LIKE 'job-verify-book-%'
      AND COALESCE(error, '') NOT LIKE 'The source check was stopped%'
      AND started_at > COALESCE((
        SELECT MAX(started_at) FROM processing_jobs
        WHERE book_id = @bookId AND type = 'PROVENANCE_VERIFY' AND status = 'COMPLETED'
          AND id LIKE 'job-verify-book-%'
      ), '')
  `).get({ bookId }).n;
}

/** Whether the next start will check this book's missing chapters by itself. */
function willTryAgain(bookId) {
  const gone = getDatabase().prepare(`
    SELECT 1 FROM book_lifecycle WHERE book_id = ? AND (deleted_at IS NOT NULL OR lifecycle_state = 'archived')
  `).get(bookId);
  return !gone && failedPasses(bookId) < MAX_FAILED_PASSES && uncheckedChapters(bookId).length > 0;
}

/** Books to check, the most recently changed first. */
function booksToCheck() {
  return getDatabase().prepare(`
    SELECT b.id FROM books b
    WHERE EXISTS (
      SELECT 1 FROM smart_chapters sc WHERE sc.book_id = b.id AND sc.status = 'generated'
        AND NOT EXISTS (SELECT 1 FROM paragraph_attributions pa WHERE pa.smart_chapter_id = sc.id)
    )
    ORDER BY b.updated_at DESC
  `).all().map((r) => r.id).filter(willTryAgain);
}

/**
 * An import, a compression, their background work or read aloud needs the models now. That includes the
 * source checks queued after chapters are written: otherwise the catch-up checked the same
 * chapters as the queue, one pass after the other.
 */
function appIsBusy() {
  const importQueueRepository = require('../../repositories/importQueueRepository');
  return Boolean(importQueueRepository.getActiveTask() || importQueueRepository.getNextQueued())
    || require('../synthesis/editorialService').isCompressing()
    || require('../backgroundWork').pendingCount() > 0
    || require('./provenanceResolver').hasBackgroundWork()
    || require('../ai/voiceUse').isVoiceInUse();
}

/** Whether a check can succeed now. Asked only when there is something to check. */
async function modelsReady() {
  if (!require('../resourceManager').areAllInstalled()) return false;
  if (!(await require('../ai/sidecarBase').waitForReady(SIDECAR_WAIT_MS))) return false;
  const health = await require('../ai/aiService').getActiveProvider().checkHealth();
  return Boolean(health && health.available);
}

/** Shows the checks still to do in the indicator (modelActivity), with the reason they wait. */
function showWaiting(reason, books) {
  require('../ai/modelActivity').setWaiting({
    reason,
    count: () => books.filter(willTryAgain).map((bookId) => ({ bookId, chapters: uncheckedChapters(bookId).length })),
  });
}

/**
 * Checks every book that misses source links, once each.
 * @param {object} [deps] for tests: books, isBusy, ready, pollMs
 * @returns {Promise<{ checked: string[], failed: string[] }>}
 */
async function runCatchUp({ books = booksToCheck(), isBusy = appIsBusy, ready = modelsReady, pollMs = BUSY_POLL_MS } = {}) {
  const provenanceResolver = require('./provenanceResolver');
  const result = { checked: [], failed: [] };
  if (books.length === 0) return result;
  console.log(`[SourceCheck] ${books.length} book(s) have chapters without source links; checking them.`);

  const { setWaiting } = require('../ai/modelActivity');
  for (const [at, bookId] of books.entries()) {
    let settled = false;
    while (!settled) {
      while (isBusy()) {
        showWaiting('busy', books.slice(at));
        await sleep(pollMs);
      }
      if (!willTryAgain(bookId)) break; // checked, edited or deleted meanwhile
      if (!(await ready())) {
        showWaiting('unavailable', books.slice(at));
        console.log('[SourceCheck] The models are not available; trying again at the next start.');
        return result;
      }
      setWaiting(null); // the check itself is listed while it runs
      try {
        await provenanceResolver.triggerVerificationForBook(bookId, {
          onlyChapters: uncheckedChapters(bookId),
          shouldStop: isBusy,
        });
        result.checked.push(bookId);
        settled = true;
      } catch (err) {
        if (err.code === 'SOURCE_CHECK_STOPPED') continue; // gave way; carry on afterwards
        console.warn(`[SourceCheck] Book ${bookId}: ${err.message}`);
        result.failed.push(bookId);
        settled = true;
      }
    }
  }
  setWaiting(null);
  return result;
}

/** Called once by server.js when it runs as the app. */
function scheduleCatchUp(delayMs = START_DELAY_MS) {
  const timer = setTimeout(() => {
    runCatchUp()
      .catch((err) => console.warn('[SourceCheck] Catch-up stopped:', err.message))
      .then(() => require('./sentenceLinkCatchUp').startMatching());
  }, delayMs);
  timer.unref();
  // Say from the start that checks are waiting, once the app has settled.
  setTimeout(() => {
    try {
      showWaiting('soon', booksToCheck());
    } catch (err) {
      console.warn('[SourceCheck] Could not list the waiting checks:', err.message);
    }
  }, Math.min(5000, delayMs / 2)).unref();
  return timer;
}

module.exports = {
  MAX_FAILED_PASSES, uncheckedChapters, failedPasses, willTryAgain, booksToCheck, appIsBusy, runCatchUp, scheduleCatchUp,
};
