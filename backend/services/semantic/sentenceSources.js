'use strict';

/**
 * Which source passages each sentence of a paragraph comes from (session 63).
 *
 * The reranker scores a whole paragraph against the chapter's passages, and the paragraph is
 * linked to the best of them (plus any within MULTI_CHUNK_DELTA_THRESHOLD). A paragraph often
 * draws on more passages than that: measured on three chapters, 3 of 9, 11 of 14 and 4 of 12
 * sentences came from a passage outside the paragraph's links (short poems sharing a Lens
 * paragraph made it visible). Scoring every sentence against every passage is accurate but costs
 * 300-400 ms a pair on an 8 GB M1, about a minute a chapter. So:
 *
 *   1. embeddings (nearly free) find the sentences whose closest passage is not one the
 *      paragraph links to;
 *   2. the reranker scores only those, against their closest few passages and the paragraph's
 *      best one, and a sentence moves to another passage only when the reranker agrees.
 *
 * Any failure leaves a paragraph as it was (one paragraph-level segment).
 */

const embeddingService = require('./embeddingService');
const chapterRerank = require('./chapterRerank');

/** Two passages within this of each other both count (same rule as the paragraph's links). */
const MULTI_CHUNK_DELTA_THRESHOLD = 0.08;
/**
 * The least reranker score that moves a sentence to a passage the paragraph does not link to.
 * Measured: sentences from another passage scored 0.30-0.999 against it; unrelated passages
 * score under 0.05.
 */
const SENTENCE_SCORE_FLOOR = 0.25;
/** Passages the reranker sees per doubted sentence, besides the paragraph's best one. */
const CLOSEST_PASSAGES = 3;
/** Sentences per rerank request: keeps one request well inside its 60 s limit on a slow Mac. */
const SENTENCES_PER_REQUEST = 8;

/** The paragraph's links from its reranker scores: the best passage and those within delta. */
function paragraphLinks(scores) {
  let anchorId = null;
  let anchorScore = -Infinity;
  for (const [cid, score] of Object.entries(scores || {})) {
    if (score > anchorScore) {
      anchorScore = score;
      anchorId = cid;
    }
  }
  const ids = Object.entries(scores || {})
    .filter(([, score]) => anchorScore - score <= MULTI_CHUNK_DELTA_THRESHOLD)
    .map(([cid]) => cid);
  return { anchorId, anchorScore, ids };
}

function sameIds(a, b) {
  return a.length === b.length && [...a].sort().join(',') === [...b].sort().join(',');
}

/** Contiguous sentences with the same passages become one segment. */
function groupSentenceRuns(perSentence) {
  const segments = [];
  let run = null;
  perSentence.forEach((s, sIdx) => {
    if (run && sameIds(run.chunk_ids, s.chunk_ids)) {
      run.sentence_end = sIdx;
      run.confidence = Math.max(run.confidence, s.score);
      return;
    }
    run = { sentence_start: sIdx, sentence_end: sIdx, chunk_id: s.chunk_id, chunk_ids: s.chunk_ids, confidence: s.score };
    segments.push(run);
  });
  return segments;
}

/**
 * @param {Array<{sentences: string[], scores: Record<string, number>}>} paragraphs each
 *   paragraph's sentences and its reranker scores (chunk id -> score); `links` (as from
 *   paragraphLinks) where the paragraph's links are not simply those its scores give
 * @param {Array<object>} chunks the passages those scores are for, with `embedding` where known
 * @param {object} [options] { client: nlpClient stand-in, embed: embedText options,
 *   onFailure: called when a model failed, sentencesPerRequest, timeoutMs: rerank request size and limit (else from its size) }
 * @returns {Promise<Array<{segments: object[], chunkIds: string[]}|null>>} per paragraph: its
 *   sentence segments and all its passages (the paragraph's links first), or null when it keeps
 *   its one paragraph-level segment (one sentence, one passage, nothing moved, or a failure)
 */
async function sentenceSources(paragraphs, chunks, options = {}) {
  const out = paragraphs.map(() => null);
  const byId = new Map(chunks.map((c) => [c.id, c]));

  // 1. Embeddings: the closest passages of every sentence that might belong elsewhere.
  const doubted = [];
  const plans = [];
  try {
    const todo = [];
    for (let p = 0; p < paragraphs.length; p++) {
      const { sentences, scores } = paragraphs[p];
      const pool = Object.keys(scores || {}).map((id) => byId.get(id)).filter(Boolean);
      const links = paragraphs[p].links || paragraphLinks(scores);
      if (!Array.isArray(sentences) || sentences.length < 2 || pool.length < 2 || !links.anchorId) continue;
      for (const c of pool) {
        if (!Array.isArray(c.embedding) || c.embedding.length !== embeddingService.getDimension()) {
          c.embedding = await embeddingService.embedChunk(c);
        }
      }
      todo.push({ p, sentences, pool, links });
    }
    // Every sentence of every paragraph in one request (one request per sentence: 4.8 s
    // for 15 sentences, one batch: 0.28 s).
    const vectors = todo.length > 0
      ? await embeddingService.embedTexts(todo.flatMap((t) => t.sentences), options.embed)
      : [];
    let at = 0;
    for (const { p, sentences, pool, links } of todo) {
      const plan = { p, links, sentences: [] };
      for (let s = 0; s < sentences.length; s++) {
        const vec = vectors[at++];
        const closest = pool
          .map((c) => ({ id: c.id, sim: embeddingService.cosineSimilarity(vec, c.embedding) }))
          .sort((a, b) => b.sim - a.sim);
        const entry = { scores: null };
        if (!links.ids.includes(closest[0].id)) {
          const ids = [...new Set([...closest.slice(0, CLOSEST_PASSAGES).map((c) => c.id), links.anchorId])];
          doubted.push({ key: `p${p}s${s}`, query: sentences[s], ids, entry });
        }
        plan.sentences.push(entry);
      }
      plans.push(plan);
    }
  } catch (err) {
    console.warn(`[SentenceSources] Embeddings failed, keeping paragraph links: ${err.message}`);
    options.onFailure?.();
    return out;
  }
  if (doubted.length === 0) return out;

  // 2. The reranker, for the doubted sentences only.
  const perRequest = options.sentencesPerRequest || SENTENCES_PER_REQUEST;
  for (let i = 0; i < doubted.length; i += perRequest) {
    const group = doubted.slice(i, i + perRequest);
    const inputs = group.map((d) => ({
      id: d.key,
      query: d.query,
      candidates: d.ids.map((id) => ({ id, text: byId.get(id)?.textContent || byId.get(id)?.text || '' })).filter((c) => c.text),
    }));
    const pairs = inputs.reduce((n, b) => n + b.candidates.length, 0);
    const timeoutMs = options.timeoutMs || chapterRerank.computeRerankerTimeout({ candidates: Math.ceil(pairs / group.length), paragraphs: group.length });
    const batch = await chapterRerank.rerankChapterBatch(options.client || require('../ai/nlpClient'), inputs, timeoutMs);
    if (!batch.resultsMap) { // reranker unavailable: every paragraph keeps its links
      options.onFailure?.();
      return out;
    }
    for (const d of group) {
      const scores = batch.resultsMap.get(d.key) || [];
      if (scores.length > 0) d.entry.scores = Object.fromEntries(scores.map((s) => [s.id, s.score]));
    }
  }

  // 3. Each sentence: another passage only where the reranker agrees; else the paragraph's.
  for (const { p, links, sentences } of plans) {
    const perSentence = sentences.map(({ scores }) => {
      const keep = { chunk_id: links.anchorId, chunk_ids: links.ids, score: Number(links.anchorScore.toFixed(4)) };
      if (!scores) return keep;
      const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
      const [bestId, bestScore] = ranked[0];
      if (links.ids.includes(bestId) || bestScore < SENTENCE_SCORE_FLOOR) return keep;
      const ids = ranked.filter(([, s]) => bestScore - s <= MULTI_CHUNK_DELTA_THRESHOLD).map(([id]) => id);
      return { chunk_id: bestId, chunk_ids: ids, score: Number(bestScore.toFixed(4)) };
    });
    if (perSentence.every((s) => s.chunk_ids === links.ids)) continue;
    const chunkIds = [...new Set([...links.ids, ...perSentence.flatMap((s) => s.chunk_ids)])];
    out[p] = { segments: groupSentenceRuns(perSentence), chunkIds };
  }
  return out;
}

module.exports = {
  sentenceSources,
  paragraphLinks,
  groupSentenceRuns,
  SENTENCE_SCORE_FLOOR,
  MULTI_CHUNK_DELTA_THRESHOLD,
};
