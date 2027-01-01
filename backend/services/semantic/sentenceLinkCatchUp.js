/**
 * backend/services/semantic/sentenceLinkCatchUp.js
 *
 * Matches the sentences of chapters checked before sentence links existed (sentenceAnchors.js), so
 * that Compare follows them sentence by sentence the first time it opens. One chapter at a time,
 * the book read last first, and only while nothing else needs the models. Search model only: no
 * language model, and nothing changes but the matches (`paragraph_attributions.anchors_json`).
 *
 * Runs after the source checks of sourceCheckCatchUp.js, or when the setting is turned on
 * (`matchSentencesInBackground`, on by default). With nothing to match it loads no model.
 */

'use strict';

const { getDatabase } = require('../../db/database');
const sentenceAnchors = require('./sentenceAnchors');

const BUSY_POLL_MS = 30 * 1000;
const SIDECAR_WAIT_MS = 5 * 60 * 1000;
/** After this many chapters in a row without an answer, the rest waits for the next start. */
const MAX_FAILURES = 2;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isOn = () => require('../settings/settingsService').get()?.matchSentencesInBackground !== false;

/** Chapters with source links but not all their matches: the book read last first, then in reading order. */
function chaptersToMatch() {
  return getDatabase().prepare(`
    SELECT sc.id, sc.book_id AS bookId FROM smart_chapters sc
    JOIN books b ON b.id = sc.book_id
    LEFT JOIN book_lifecycle bl ON bl.book_id = sc.book_id
    WHERE sc.status = 'generated' AND TRIM(COALESCE(sc.content, '')) <> ''
      AND bl.deleted_at IS NULL AND COALESCE(bl.lifecycle_state, 'active') <> 'archived'
      AND EXISTS (
        SELECT 1 FROM paragraph_attributions pa WHERE pa.smart_chapter_id = sc.id
          AND COALESCE(pa.segments_json, '[]') NOT IN ('', '[]')
          AND COALESCE(json_extract(pa.anchors_json, '$.version'), 0) <> ?
      )
    ORDER BY COALESCE(bl.last_read_at, '') DESC, b.updated_at DESC, b.id, sc.sequence
  `).all(sentenceAnchors.ANCHOR_VERSION);
}

/** What the source-check catch-up gives way to, and any request to the language model. */
function appIsBusy() {
  return require('./sourceCheckCatchUp').appIsBusy() || require('../ai/modelActivity').snapshot().call !== null;
}

async function modelsReady() {
  if (!require('../resourceManager').areAllInstalled()) return false;
  return require('../ai/sidecarBase').waitForReady(SIDECAR_WAIT_MS);
}

/**
 * @param {object} [deps] for tests: isBusy, ready, enabled, pollMs
 * @returns {Promise<{ matched: string[], failed: string[] }>}
 */
async function runMatching({ isBusy = appIsBusy, ready = modelsReady, enabled = isOn, pollMs = BUSY_POLL_MS } = {}) {
  const result = { matched: [], failed: [] };
  const tried = new Set(); // each chapter once a run, also when it cannot be completed
  let failures = 0;
  let isReady = false;
  let shown = null; // the book in the indicator: { bookId, done, entry }
  const hide = () => {
    shown?.entry.end();
    shown = null;
  };
  try {
    while (enabled()) {
      // Asked again each time: the reader may read another book, or edit or delete this one.
      const left = chaptersToMatch().filter((c) => !tried.has(c.id));
      if (left.length === 0) break;
      if (isBusy()) {
        hide();
        isReady = false;
        await sleep(pollMs);
        continue;
      }
      if (!isReady) {
        isReady = await ready();
        if (!isReady) {
          console.log('[SentenceLinks] The reading models are not available; trying again at the next start.');
          break;
        }
        continue; // waiting for them can take minutes: look again whether anything else runs
      }
      const { id, bookId } = left[0];
      if (shown?.bookId !== bookId) {
        hide();
        const total = left.filter((c) => c.bookId === bookId).length;
        shown = { bookId, done: 0, entry: require('../ai/modelActivity').startWork({ bookId, total, kind: 'sentences' }) };
      }
      tried.add(id);
      const isMatched = await sentenceAnchors.matchInBackground(id);
      shown.entry.progress(++shown.done);
      result[isMatched ? 'matched' : 'failed'].push(id);
      failures = isMatched ? 0 : failures + 1;
      if (failures >= MAX_FAILURES) {
        console.log('[SentenceLinks] The reading models did not answer; trying again at the next start.');
        break;
      }
    }
  } finally {
    hide();
  }
  if (result.matched.length + result.failed.length > 0) {
    console.log(`[SentenceLinks] Sentences matched in ${result.matched.length} chapter(s), ${result.failed.length} left for later.`);
  }
  return result;
}

let current = null;

/** Starts matching, unless it is going on already. Never rejects. */
function startMatching(deps) {
  current ??= runMatching(deps)
    .catch((err) => console.warn('[SentenceLinks] Stopped:', err.message))
    .finally(() => { current = null; });
  return current;
}

module.exports = { chaptersToMatch, appIsBusy, runMatching, startMatching };
