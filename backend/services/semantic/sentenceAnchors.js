'use strict';
/**
 * The sentence of the original each Lens sentence is closest to (docs/SENTENCE_LINKS.md): what the
 * Compare pane puts level with it. Embeddings only; it adds to a paragraph's passage links and
 * never changes them. A sentence without a good match gets no anchor.
 *
 * Offsets are in the plain text of a block, as highlights count them (annotations/anchor.js).
 */
const embeddingService = require('./embeddingService');

/** Bump when anchors must be made again. */
const ANCHOR_VERSION = 1;
/**
 * The least score of a good match: similarity, plus up to WORD_WEIGHT for shared words. Read by
 * hand on 196 sentences of 15 chapters (2026-12-24): under it, most were broad sentences or loose fits.
 */
const SCORE_FLOOR = 0.7;
/** What sharing all its telling words adds: names and numbers settle close calls. */
const WORD_WEIGHT = 0.15;
/** How much closer a sentence outside the linked passages must be to win over one inside. */
const OUTSIDE_MARGIN = 0.05;
/** Shorter pieces are what the splitter leaves of "Thomas F. Gilman" or "U.S. Army". */
const FRAGMENT_LETTERS = 12;

const letters = (text) => (text.match(/[\p{L}\p{N}]/gu) || []).length;
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const ENDS_IN_INITIAL = /(?:^|[\s(."“])\p{Lu}\.$/u;

/** Dots that lead to a page number: a line of a table of contents. */
const DOT_LEADERS = /(?:\.\s?){5,}/;

/** Words and numbers for comparing; the ends of words are cut, so "retracts" meets "retracted". */
function termsOf(text) {
  const terms = new Set();
  for (const [word] of text.toLowerCase().matchAll(/\p{N}+(?:[.,]\p{N}+)*|\p{L}{2,}/gu)) {
    if (UNSPACED.test(word)) for (let i = 0; i + 2 <= word.length; i += 1) terms.add(word.slice(i, i + 2));
    else if (/^\p{N}/u.test(word)) terms.add(word);
    else if (word.length > 2) terms.add(word.replace(/(?:ing|ed|es|s|ly)$/, '').slice(0, 7));
  }
  return terms;
}

/** How much of a sentence's telling words each source has, 0 to 1. Rare words tell the most. */
function wordScorer(sources) {
  const terms = sources.map((s) => termsOf(s.text));
  const seenIn = new Map();
  for (const set of terms) for (const t of set) seenIn.set(t, (seenIn.get(t) || 0) + 1);
  const weight = (t) => Math.log((sources.length + 1) / (seenIn.get(t) + 0.5));
  return (text) => {
    const known = [...termsOf(text)].filter((t) => seenIn.has(t)).map((t) => [t, weight(t)]);
    const total = known.reduce((n, [, w]) => n + w, 0);
    return (i) => (total > 0 ? known.reduce((n, [t, w]) => (terms[i].has(t) ? n + w : n), 0) / total : 0);
  };
}

/** Sentences as runs [first, last] of the splitter's pieces, so that no fragment stands alone. */
function sentenceRuns(pieces) {
  const runs = [];
  let from = 0;
  pieces.forEach((piece, i) => {
    const text = pieces.slice(from, i + 1).join(' ');
    const isLast = i === pieces.length - 1;
    const isFragment = ENDS_IN_INITIAL.test(piece) || (letters(text) < FRAGMENT_LETTERS && !UNSPACED.test(text));
    if (isFragment && !isLast) return;
    if (isFragment && runs.length > 0 && from === i && letters(text) < FRAGMENT_LETTERS) runs[runs.length - 1][1] = i;
    else runs.push([from, i]);
    from = i + 1;
  });
  return runs;
}

/** The sentences of one block of the original, with their place in its units' plain text. */
function sourceSentences(block, chapterId) {
  const { unitsOf } = require('../annotations/anchor');
  const { splitIntoSentences } = require('./provenanceResolver');
  if (!block?.id || !['paragraph', 'quote', 'callout', 'list'].includes(block.type)) return [];
  const out = [];
  for (const { key, text } of unitsOf([block])) {
    const pieces = splitIntoSentences(text);
    let at = 0;
    const places = pieces.map((piece) => {
      const start = text.indexOf(piece, at);
      if (start < 0) return null;
      at = start + piece.length;
      return { start, end: at };
    });
    if (places.includes(null)) continue; // the splitter dropped something: no exact place
    for (const [first, last] of sentenceRuns(pieces)) {
      const { start } = places[first];
      const { end } = places[last];
      const sentence = text.slice(start, end);
      if (!DOT_LEADERS.test(sentence)) out.push({ chapterId, blockId: block.id, unit: key, start, end, text: sentence });
    }
  }
  return out;
}

/**
 * @param {Array<{sentences: string[], passagesOf: (i: number) => string[]}>} paragraphs
 * @param {Array<{id: string, sentences: object[]}>} passages the chapter's passages, each with
 *   its sourceSentences; a sentence may be in several
 * @returns {Promise<object[][]>} per paragraph, its anchors
 */
async function matchSentences(paragraphs, passages, options = {}) {
  const pool = new Map();
  for (const p of passages) {
    for (const s of p.sentences) {
      const key = `${s.chapterId}\n${s.unit}\n${s.start}`;
      if (!pool.has(key)) pool.set(key, { ...s, passages: new Set() });
      pool.get(key).passages.add(p.id);
    }
  }
  const sources = [...pool.values()];
  const queries = paragraphs.flatMap((p, at) => sentenceRuns(p.sentences)
    .map(([first, last]) => ({ at, first, last, text: p.sentences.slice(first, last + 1).join(' '), linked: new Set(p.passagesOf(first)) })))
    .filter((q) => q.linked.size > 0);
  const out = paragraphs.map(() => []);
  if (sources.length === 0 || queries.length === 0) return out;

  // Sorted by length: a batch is padded to its longest text.
  const texts = [...queries, ...sources].map((s, i) => ({ i, text: s.text })).sort((a, b) => a.text.length - b.text.length);
  const sorted = await embeddingService.embedTexts(texts.map((t) => t.text), options.embed);
  const vectors = [];
  texts.forEach((t, i) => { vectors[t.i] = sorted[i]; });
  const wordsOf = wordScorer(sources);
  queries.forEach((q, i) => {
    const words = wordsOf(q.text);
    const all = options.onMatch ? [] : null;
    let best = null;
    let bestRank = -Infinity;
    sources.forEach((s, j) => {
      const score = embeddingService.cosineSimilarity(vectors[i], vectors[queries.length + j]) + WORD_WEIGHT * words(j);
      const isLinked = [...s.passages].some((id) => q.linked.has(id));
      all?.push({ s, score, isLinked });
      const rank = isLinked ? score : score - OUTSIDE_MARGIN;
      if (rank > bestRank) {
        bestRank = rank;
        best = { s, score, isLinked };
      }
    });
    options.onMatch?.({ query: q, best, all });
    if (best.score < SCORE_FLOOR) return;
    out[q.at].push({
      sentence_start: q.first, sentence_end: q.last,
      chapter_id: best.s.chapterId, block_id: best.s.blockId, unit: best.s.unit,
      start: best.s.start, end: best.s.end, score: Number(best.score.toFixed(4)),
    });
  });
  return out;
}

/** A chapter's rows that have links but no anchors of this version. */
const pendingRows = (rows) => rows.filter((r) => r.segments.length > 0 && r.anchors?.version !== ANCHOR_VERSION);

/** 'none' (no links to start from), 'pending' or 'ready'. */
function anchorState(smartChapterId) {
  const rows = require('../../repositories/attributionRepository').getBySmartChapterId(smartChapterId);
  if (!rows.some((r) => r.segments.length > 0)) return 'none';
  return pendingRows(rows).length > 0 ? 'pending' : 'ready';
}

/** A chapter's passages with the sentences of the original in each, for matchSentences. */
function passagesWithSentences(chunkIds) {
  const semanticChunkRepository = require('../../repositories/semanticChunkRepository');
  const { chaptersOfChunk, chapterById, chunkBlockIds } = require('./chunkChapters');
  const cache = new Map();
  const out = [];
  for (const id of new Set(chunkIds)) {
    const chunk = semanticChunkRepository.getById(id);
    if (!chunk?.chapterId) continue;
    const chapters = chaptersOfChunk(chunk, cache) || [{ id: chunk.chapterId, blockIds: chunkBlockIds(chunk) }];
    out.push({
      id,
      sentences: chapters.flatMap((c) => {
        const wanted = new Set(c.blockIds);
        return (chapterById(c.id, cache)?.canonical_blocks || [])
          .filter((b) => wanted.has(b?.id))
          .flatMap((b) => sourceSentences(b, c.id));
      }),
    });
  }
  return out;
}

/**
 * For a source check, while it has the reading models: the anchors of paragraphs whose links are
 * not saved yet. Best effort: null for each when the models fail; the links do not need them,
 * and requestAnchors makes them later.
 * @param {Array<{text: string, passagesOf: (i: number) => string[]}>} paragraphs
 */
async function anchorsForCheck(paragraphs, chunkIds, options = {}) {
  try {
    const { paragraphSentences } = require('../annotations/anchor');
    const { listItems } = require('../../utils/linkedBlocks');
    const found = await matchSentences(
      paragraphs.map((p) => ({ sentences: paragraphSentences(listItems(p.text) ? { type: 'list', items: listItems(p.text) } : { text: p.text }), passagesOf: p.passagesOf })),
      passagesWithSentences(chunkIds),
      options,
    );
    return found.map((items) => ({ version: ANCHOR_VERSION, items }));
  } catch (err) {
    console.warn(`[SentenceAnchors] Left for later: ${err.message}`);
    return paragraphs.map(() => null);
  }
}

/** Finds and saves the anchors a chapter does not have yet. Uses the search model only. */
async function anchorChapter(smartChapterId, options = {}) {
  const attributionRepository = require('../../repositories/attributionRepository');
  const smartChapterRepository = require('../../repositories/smartChapterRepository');
  const { plannedChunkIds, linkedChunkIds } = require('../lens/sourceCoverage');
  const { chapterBlocks, paragraphSentences } = require('../annotations/anchor');

  const smart = smartChapterRepository.getById(smartChapterId);
  if (!smart) return 0;
  const rows = attributionRepository.getBySmartChapterId(smartChapterId);
  const blocks = chapterBlocks(smart).filter(require('../../utils/linkedBlocks').carriesLinks);
  const todo = pendingRows(rows).filter((r) => blocks[r.paragraph_index]);
  if (todo.length === 0) return 0;
  const found = await matchSentences(todo.map((r) => ({
    sentences: paragraphSentences(blocks[r.paragraph_index]),
    passagesOf: (i) => r.segments.filter((s) => s.sentence_start <= i && i <= s.sentence_end).flatMap((s) => s.chunk_ids),
  })), passagesWithSentences([...plannedChunkIds(smart), ...linkedChunkIds(rows)]), options);

  // Written only for the text that was matched (the chapter may have been edited meanwhile).
  if ((smartChapterRepository.getById(smartChapterId)?.content || '') !== (smart.content || '')) return 0;
  require('../../db/database').getDatabase().transaction(() => {
    todo.forEach((r, i) => attributionRepository.updateAnchors(r.id, { version: ANCHOR_VERSION, items: found[i] }));
  })();
  return todo.length;
}

/** While the language model waits for its turn on a shared graphics card, one request may take this long. */
const turnOptions = (embed) => embed || (require('../ai/aiService').sharesGraphicsCard() ? { timeoutMs: 60 * 1000 } : undefined);

const _running = new Map(); // chapter id -> promise
const _failed = new Set();

/**
 * For the Compare pane: starts making a chapter's anchors if it has none, and says how it stands
 * at once: 'ready', 'none', 'running', or 'failed' (the models did not answer; asking with
 * `retry` tries again).
 */
function requestAnchors(smartChapterId, { retry = false, embed } = {}) {
  if (_running.has(smartChapterId)) return 'running';
  const state = anchorState(smartChapterId);
  if (state !== 'pending') return state;
  if (_failed.has(smartChapterId) && !retry) return 'failed';
  _failed.delete(smartChapterId);
  const work = require('../ai/aiService').withoutModelCalls(() => anchorChapter(smartChapterId, { embed: turnOptions(embed) }))
    .catch((err) => {
      _failed.add(smartChapterId);
      console.warn(`[SentenceAnchors] ${smartChapterId}: ${err.message}`);
    })
    .finally(() => _running.delete(smartChapterId));
  _running.set(smartChapterId, work);
  return 'running';
}

/** Resolves once a chapter's anchors are not being made. */
const whenSettled = (smartChapterId) => _running.get(smartChapterId) || Promise.resolve();

/**
 * For sentenceLinkCatchUp: makes a chapter's anchors, and Compare sees them being made. A failure
 * here is not held against the chapter: Compare tries it by itself. @returns {Promise<boolean>}
 */
async function matchInBackground(smartChapterId) {
  requestAnchors(smartChapterId, { retry: true });
  await whenSettled(smartChapterId);
  return !_failed.delete(smartChapterId);
}

module.exports = {
  matchSentences, sourceSentences, sentenceRuns, anchorState, anchorChapter, anchorsForCheck, requestAnchors, whenSettled, matchInBackground,
  ANCHOR_VERSION, SCORE_FLOOR,
};
