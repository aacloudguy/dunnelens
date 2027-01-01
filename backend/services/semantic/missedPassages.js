'use strict';

/**
 * Passages the reranker never scored for a chapter that is checked already.
 *
 * Until 2125c31 only a chapter's first five passages were scored, so a paragraph drawn from
 * a later one was linked to the best of the first five however badly that fitted (measured on a
 * real library: 180 paragraphs, 68 of them with no score of 0.25 or more). "Check sources again"
 * scores the passages that were left out and decides the paragraph's links from all the scores.
 */

const chapterRerank = require('./chapterRerank');
const semanticChunkRepository = require('../../repositories/semanticChunkRepository');
const { paragraphLinks, SENTENCE_SCORE_FLOOR } = require('./sentenceSources');

// The reader asked for this check and nothing waits for it, so a request is small and has the
// longest limit: a busy, swapping 8 GB M1 took 1.8-5 s a pair (0.4 s when idle).
const REQUEST = { pairsPerRequest: 10, sentencesPerRequest: 2, timeoutMs: 60000 };

/** The passages a chapter was written from, as _scoreNewChapter takes them. */
function passageIds(smart) {
  const written = smart?.metadata?.provenance;
  if (Array.isArray(written) && written.length > 0) return [...new Set(written)];
  return [...new Set(smart?.planned_source_section_ids || [])];
}

/**
 * A paragraph's links once every passage has a score. A link is kept, and passages that fit as
 * well or better are added; only a link that scored under the floor gives way to one above it.
 * Nothing under the floor is ever added.
 *
 * @param {string[]} linked the passages linked now
 * @param {Record<string, number>} scores all passages' scores
 * @returns {{anchorId: string, anchorScore: number, ids: string[]}|null} null: no change
 */
function mergedLinks(linked, scores) {
  const best = paragraphLinks(scores);
  const found = best.ids.filter((id) => scores[id] >= SENTENCE_SCORE_FLOOR);
  const kept = found.length > 0
    ? linked.filter((id) => !(scores[id] < SENTENCE_SCORE_FLOOR))
    : linked;
  const ids = [...new Set([...kept, ...found])];
  if (ids.length === linked.length && ids.every((id) => linked.includes(id))) return null;
  return { anchorId: best.anchorId, anchorScore: best.anchorScore, ids };
}

/**
 * Scores the left-out passages of a chapter's paragraphs. Writes nothing.
 *
 * @param {object} smart the chapter
 * @param {Array<{row: object, text: string}>} paragraphs its reranker-linked rows and the text to score
 * @param {object} [client] nlpClient stand-in
 * @returns {Promise<Map<string, Record<string, number>>|null>} row id -> all its scores, for the
 *   rows that missed some; null when the reranker did not score them all
 */
async function scoreMissed(smart, paragraphs, client) {
  const chunks = passageIds(smart).map((id) => semanticChunkRepository.getById(id))
    .filter((c) => c && (c.text || c.textContent));
  // Paragraphs of a chapter normally miss the same passages: one request for them.
  const groups = new Map();
  for (const p of paragraphs) {
    const missed = chunks.filter((c) => !(c.id in p.row.reranker_scores));
    if (missed.length === 0) continue;
    const key = missed.map((c) => c.id).join('|');
    if (!groups.has(key)) groups.set(key, { missed, members: [] });
    groups.get(key).members.push(p);
  }
  const out = new Map();
  for (const { missed, members } of groups.values()) {
    const scores = await chapterRerank.scoreParagraphs(members.map((m) => m.text), missed, client, { ...REQUEST, maxCandidates: missed.length });
    for (let i = 0; i < members.length; i++) {
      if (!scores[i] || missed.some((c) => !Number.isFinite(scores[i][c.id]))) return null;
      out.set(members[i].row.id, { ...members[i].row.reranker_scores, ...scores[i] });
    }
  }
  return out;
}

/** A row's segments and passages under its new links: only segments that had the old ones change. */
function relink(row, links) {
  const old = row.segments.length === 1 ? row.segments[0].chunk_ids : paragraphLinks(row.reranker_scores).ids;
  const isOld = (ids) => ids.length === old.length && ids.every((id) => old.includes(id));
  const segments = row.segments.map((s) => (isOld(s.chunk_ids || [s.chunk_id])
    ? { ...s, chunk_id: links.anchorId, chunk_ids: links.ids, confidence: Number(links.anchorScore.toFixed(4)) }
    : s));
  return { segments, chunkIds: [...new Set(segments.flatMap((s) => s.chunk_ids || [s.chunk_id]))] };
}

module.exports = { REQUEST, passageIds, mergedLinks, scoreMissed, relink };
