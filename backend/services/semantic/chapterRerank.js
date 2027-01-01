'use strict';

/**
 * Scores a written chapter's paragraphs against its source chunks with the reranker.
 *
 * Part of the source check (provenanceResolver), not of writing: on a computer whose graphics
 * card holds either the language model or the reading models, a rerank after every chapter
 * moved gigabytes in and out of graphics memory and ran past its time limit (12 GB card, 2026-12-10).
 */

const nlpClient = require('../ai/nlpClient');

// How many of a chapter's source chunks the reranker scores. Chapters have 6-16 chunks; the
// old cap of 5 meant paragraphs drawn from chunk 6 onwards could only be linked to chunks 1-5.
const RERANK_MAX_CANDIDATES = Math.max(1, Number(process.env.RERANK_MAX_CANDIDATES) || 20);
// Paragraph-passage pairs per request. How long a pair takes depends on the
// computer and on what else runs (0.4 s on an idle 8 GB M1, over 1 s on a busy one), so the
// first request is small and the next ones are sized from the time it took.
const PAIRS_PER_REQUEST = 100;
const FIRST_PAIRS = 20;
const REQUEST_TARGET_MS = 20000;
const REQUEST_LIMIT_MS = 60000;
// The sidecar goes on with a request nobody waits for any more, so a second try waits behind it.
const MAX_TIMEOUTS = 2;
let msPerPair = null; // measured, kept for the next chapter

// nlpClient error codes. Retryable: worth one more try after the model is ready.
// Capacity: the sidecar can't keep up right now, so more calls would also fail.
const RERANKER_RETRYABLE_CODES = new Set(['RERANKER_WARMING', 'NLP_SIDECAR_BUSY']);
const RERANKER_CAPACITY_CODES = new Set(['RERANKER_WARMING', 'NLP_SIDECAR_BUSY', 'NLP_SIDECAR_TIMEOUT']);

/**
 * How long the check waits for the reranker to finish loading before it falls back.
 * Separate from the per-request rerank timeout, which only has to cover inference. A cold
 * load measured 33-45 s on an 8 GB M1 with models on a USB disk (about 12 s on the internal
 * SSD); the old 30 s budget was shorter than that, so the first rerank after every unload
 * fell back. Override with RERANKER_LOAD_WAIT_MS.
 */
const RERANKER_LOAD_WAIT_MS = (() => {
  const raw = parseInt(process.env.RERANKER_LOAD_WAIT_MS || '', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 120000;
})();

/**
 * Time limit for a rerank request, from its size: 8000 ms base, 1500 ms per candidate-query pair
 * (a busy 8 GB M1 took over 1 s; at 400 ms whole chapters ran out of time), 300 ms per
 * paragraph, at most 60000 ms.
 */
function computeRerankerTimeout({ candidates = 5, paragraphs = 1 } = {}) {
  const pairs = candidates * paragraphs;
  const ms = 8000 + pairs * 1500 + paragraphs * 300;
  return Math.min(60000, Math.max(8000, ms));
}

/**
 * Await reranker readiness before fallback (F74).
 * Polls while LOADING, up to maxWaitMs; warms once if UNLOADED. A load that fails (the warm
 * call answers with an error, or the model is UNLOADED again after it was warmed) ends the
 * wait at once: warming it again would try the same failing load until the time ran out.
 *
 * @returns {Promise<'ready'|'unreachable'|'failed'>} 'failed': a failed load, or still not
 *   loaded when the time ran out; no rerank request will do better for a while
 */
async function awaitRerankerReady(client, maxWaitMs = RERANKER_LOAD_WAIT_MS) {
  try {
    const { checkModelReady, warmModel } = require('../ai/sidecarBase');
    const targetUrl = client?.baseUrl || null;
    const elapsed = require('../ai/turnstile').stopwatch();
    let warmed = false;
    while (elapsed() < maxWaitMs) {
      const cap = await checkModelReady('reranker', targetUrl, 2000);
      if (cap.state === 'LOADED') return 'ready';
      if (cap.reason === 'unreachable') return 'unreachable';
      if (cap.state === 'UNLOADED') {
        if (warmed) return 'failed';
        warmed = true;
        // A warm call that times out is a load still running (it is polled below); one that
        // answers with an HTTP error is a load that failed.
        const warm = await warmModel('reranker', targetUrl, { timeoutMs: 15000 }).catch(() => ({}));
        if (warm && warm.ok === false && warm.status) return 'failed';
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  } catch (_) {
    return 'unreachable';
  }
  return 'failed';
}

/**
 * One rerank round trip for every paragraph of a chapter (F34.1a), with the
 * recovery rules that keep a slow sidecar from multiplying timeouts:
 * - wait for the model to load first (load time has its own budget);
 * - on busy or warming, wait once more and retry the whole batch;
 * - on a capacity failure, or when the model could not be loaded, tell the caller to skip
 *   per-paragraph reranks, which would each wait out the same timeout and fail the same way.
 *
 * @returns {Promise<{ resultsMap: Map<string, Array>|null, fellBack: boolean, skipPerParagraph: boolean }>}
 */
async function rerankChapterBatch(client, batchInputs, timeoutMs, { loadWaitMs } = {}) {
  let wait = await awaitRerankerReady(client, loadWaitMs).catch(() => 'unreachable');
  // Time inference only: a model load is covered by awaitRerankerReady.
  let startMs = Date.now();
  try {
    let multiRes;
    try {
      multiRes = await client.rerankBatchMulti(batchInputs, { timeoutMs });
    } catch (firstErr) {
      if (!RERANKER_RETRYABLE_CODES.has(firstErr.code)) throw firstErr;
      wait = await awaitRerankerReady(client, loadWaitMs).catch(() => 'unreachable');
      startMs = Date.now();
      multiRes = await client.rerankBatchMulti(batchInputs, { timeoutMs });
    }
    const latencyMs = Date.now() - startMs;
    if (latencyMs > (timeoutMs * 0.9)) {
      console.warn(`[ChapterRerank] Reranker latency near its time limit (${timeoutMs}ms): ${latencyMs}ms`);
    }
    if (!multiRes || !Array.isArray(multiRes.results)) {
      return { resultsMap: null, fellBack: true, skipPerParagraph: false };
    }
    const resultsMap = new Map();
    for (const item of multiRes.results) {
      resultsMap.set(item.id, item.scores || []);
    }
    return { resultsMap, fellBack: false, skipPerParagraph: false, latencyMs };
  } catch (err) {
    console.warn(`[ChapterRerank] RERANKER_MULTI_FALLBACK: ${err.message}`);
    // A reranker that could not be loaded fails every paragraph the same way, after waiting out
    // the load again for each one (30 paragraphs x 2 minutes, inside the model's turn).
    return {
      resultsMap: null, fellBack: true, skipPerParagraph: RERANKER_CAPACITY_CODES.has(err.code) || wait === 'failed',
      timedOut: err.code === 'NLP_SIDECAR_TIMEOUT',
    };
  }
}

/** One paragraph on its own, when the whole-chapter request gave no scores for it. */
async function rerankParagraph(client, paragraph, candidates) {
  try {
    await awaitRerankerReady(client).catch(() => 'unreachable');
    const timeoutMs = computeRerankerTimeout({ candidates: candidates.length, paragraphs: 1 });
    const res = await client.rerankCandidatesBatch(paragraph, candidates, { timeoutMs });
    return (res && res.scores) || [];
  } catch (err) {
    console.warn(`[ChapterRerank] RERANKER_FALLBACK: ${err.message}`);
    return [];
  }
}

/**
 * Scores every paragraph of a chapter. Never rejects: a paragraph the reranker could not score
 * is null, and the caller falls back to embedding similarity.
 *
 * @param {string[]} paragraphs the text to score, one per paragraph
 * @param {Array<object>} chunks the source chunks the chapter was written from
 * @param {object} [client] nlpClient, or a stand-in for tests
 * @param {object} [options] { maxCandidates, pairsPerRequest: else from the measured speed, timeoutMs: per request }
 * @returns {Promise<Array<Record<string, number>|null>>} chunk id -> score, per paragraph
 */
async function scoreParagraphs(paragraphs, chunks, client = nlpClient, options = {}) {
  const { maxCandidates = RERANK_MAX_CANDIDATES } = options;
  const candidates = chunks
    .slice(0, maxCandidates)
    .map((c) => ({ id: c.id, text: c.text || c.textContent || c.content || c.text_content || '' }))
    .filter((c) => c.id && c.text);
  if (candidates.length === 0 || paragraphs.length === 0) return paragraphs.map(() => null);

  const out = paragraphs.map(() => null);
  let pairs = options.pairsPerRequest
    || (msPerPair === null ? FIRST_PAIRS : Math.min(PAIRS_PER_REQUEST, REQUEST_TARGET_MS / msPerPair));
  let timeouts = 0;
  for (let from = 0; from < paragraphs.length;) {
    const group = paragraphs.slice(from, from + Math.max(1, Math.floor(pairs / candidates.length)));
    const timeoutMs = options.timeoutMs || REQUEST_LIMIT_MS;
    console.log(`[Reranker] timeout=${timeoutMs}ms (candidates=${candidates.length}, paragraphs=${group.length})`);
    const batch = await rerankChapterBatch(
      client,
      group.map((query, i) => ({ id: `p-${from + i}`, query, candidates })),
      timeoutMs,
    );
    if (batch.timedOut) {
      msPerPair = Math.max(msPerPair || 0, timeoutMs / (group.length * candidates.length));
      timeouts += 1;
      if (group.length > 1 && timeouts < MAX_TIMEOUTS) {
        pairs = (group.length * candidates.length) / 4;
        continue; // the same paragraphs, fewer at a time
      }
    } else if (batch.resultsMap) {
      msPerPair = batch.latencyMs / (group.length * candidates.length);
      if (!options.pairsPerRequest) pairs = Math.min(PAIRS_PER_REQUEST, REQUEST_TARGET_MS / Math.max(msPerPair, 1));
    }
    for (let i = from; i < from + group.length; i++) {
      let scores = (batch.resultsMap && batch.resultsMap.get(`p-${i}`)) || [];
      if (scores.length === 0 && !batch.skipPerParagraph) {
        scores = await rerankParagraph(client, paragraphs[i], candidates);
      }
      if (scores.length > 0) out[i] = Object.fromEntries(scores.map((s) => [s.id, s.score]));
    }
    // It cannot keep up or did not load: further requests would wait out the same limit.
    if (batch.skipPerParagraph) break;
    from += group.length;
  }
  return out;
}

/** For tests: forget the measured speed. */
const resetSpeed = () => { msPerPair = null; };

module.exports = { scoreParagraphs, resetSpeed, rerankChapterBatch, computeRerankerTimeout, RERANK_MAX_CANDIDATES };
