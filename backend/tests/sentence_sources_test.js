'use strict';
/**
 * Sentence links (session 63): a paragraph linked by the reranker gets per-sentence sources
 * where a sentence comes from another passage (services/semantic/sentenceSources.js).
 *
 * T1 a sentence whose passage the paragraph's links missed gets its own segment, and the
 *    passage joins the paragraph's sources; the other sentences keep the paragraph's
 * T2 a doubted sentence the reranker scores weakly keeps the paragraph's links
 * T3 the reranker failing leaves the old single paragraph-level segment
 * T4 doubted sentences go to the reranker in requests of at most 20, against at most 4 passages
 * T5 the source check of a new chapter writes the sentence segments (verifyRepresentation)
 * T6 "Check sources again" (splitBookBySentence) splits a checked chapter's single-segment
 *    paragraphs, rewrites rows of an older splitter under the current one, leaves edited chapters
 *    and already-split paragraphs alone, and keeps the paragraph's verified sources
 * T7 "Check sources again" also scores passages an earlier check left out: a weak link gives
 *    way, a good one is kept and joined, nothing weak is added, a failure changes nothing, and
 *    a second run does nothing (missedPassages.js)
 * T8 a chapter of many paragraphs and passages is scored in requests of at most 100 pairs
 *
 * Embeddings and the reranker are stubbed: no sidecar, model or network is needed.
 */

const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');
// A closed port: the reranker's readiness wait gives up at once instead of using a real sidecar.
process.env.PYTHON_SIDECAR_URL = 'http://127.0.0.1:9';

const assert = require('node:assert/strict');
const { getDatabase } = require('../db/database');
const bookRepository = require('../repositories/bookRepository');
const smartChapterRepository = require('../repositories/smartChapterRepository');
const semanticChunkRepository = require('../repositories/semanticChunkRepository');
const attributionRepository = require('../repositories/attributionRepository');
const embeddingService = require('../services/semantic/embeddingService');
const attributionArbiter = require('../services/semantic/attributionArbiter');
const provenanceResolver = require('../services/semantic/provenanceResolver');
const { sentenceSources, SENTENCE_SCORE_FLOOR } = require('../services/semantic/sentenceSources');

// Three passages; a text's embedding points at the passage whose keyword it holds.
const KEYS = ['heron', 'lantern', 'orchard'];
const DIM = embeddingService.getDimension();
function vectorFor(text) {
  const v = new Array(DIM).fill(0.001);
  KEYS.forEach((k, i) => { if (String(text).toLowerCase().includes(k)) v[i] = 1; });
  return v;
}
const passages = (prefix) => KEYS.map((k, i) => ({
  id: `${prefix}-${i}`,
  sectionHeading: k,
  textContent: `The ${k} passage, about the ${k} and nothing else.`,
  embedding: vectorFor(k),
}));

/**
 * Reranker stand-in: the passage of the first keyword a query names scores `hit`, the others
 * 0.01 (so a whole paragraph scores like its opening, as the real reranker tends to).
 */
function firstKey(text) {
  const at = KEYS.map((k) => String(text).toLowerCase().indexOf(k)).map((i, k) => [i, k]).filter(([i]) => i >= 0);
  return at.length ? at.sort((a, b) => a[0] - b[0])[0][1] : -1;
}
function rerankStub({ hit = 0.9, fail = false, calls = [] } = {}) {
  return {
    calls,
    rerankBatchMulti: async (inputs) => {
      calls.push(inputs.map((x) => x.candidates.length));
      if (fail) throw Object.assign(new Error('reranker down'), { code: 'NLP_SIDECAR_TIMEOUT' });
      return {
        results: inputs.map((x) => ({
          id: x.id,
          scores: x.candidates.map((c) => ({ id: c.id, score: c.id.endsWith(`-${firstKey(x.query)}`) ? hit : 0.01 })),
        })),
      };
    },
  };
}

const PARA = 'The heron waits in the reeds. The heron does not move. A lantern burns in the boat house.';
const SENTENCES = ['The heron waits in the reeds.', 'The heron does not move.', 'A lantern burns in the boat house.'];
// Paragraph-level scores: the heron passage only (the lantern sentence was missed).
const paraScores = (p) => ({ [`${p}-0`]: 0.92, [`${p}-1`]: 0.2, [`${p}-2`]: 0.05 });

async function run() {
  console.log('=== sentence_sources_test.js ===');
  getDatabase();
  const orig = {
    embedText: embeddingService.embedText,
    embedChunk: embeddingService.embedChunk,
    embedTexts: embeddingService.embedTexts,
    callSignalB: attributionArbiter.callSignalB,
  };
  embeddingService.embedText = async (text) => vectorFor(text);
  embeddingService.embedChunk = async (chunk) => vectorFor(chunk.textContent);
  let embedRequests = 0;
  embeddingService.embedTexts = async (texts) => { embedRequests++; return texts.map(vectorFor); };

  try {
    // T1
    {
      const chunks = passages('t1');
      const [plan] = await sentenceSources([{ sentences: SENTENCES, scores: paraScores('t1') }], chunks, { client: rerankStub() });
      assert.ok(plan, 'the paragraph is split');
      assert.deepEqual(plan.segments.map((s) => [s.sentence_start, s.sentence_end, s.chunk_ids]), [
        [0, 1, ['t1-0']],
        [2, 2, ['t1-1']],
      ]);
      assert.deepEqual(plan.chunkIds, ['t1-0', 't1-1'], "the paragraph's links first, then the sentence's passage");
      console.log('  ✅ T1 a missed passage gets its own sentence segment');
    }

    // T1b
    {
      const a = passages('t1b-a');
      const b = passages('t1b-b');
      embedRequests = 0;
      const plans = await sentenceSources([
        { sentences: SENTENCES, scores: paraScores('t1b-a') },
        { sentences: SENTENCES, scores: paraScores('t1b-b') },
      ], [...a, ...b], { client: rerankStub() });
      assert.equal(embedRequests, 1, "both paragraphs' sentences are embedded in one request");
      assert.ok(plans[0] && plans[1], 'both paragraphs are split as on their own');
      console.log('  ✅ T1b all sentences are embedded in one request');
    }

    // T2
    {
      const chunks = passages('t2');
      const [plan] = await sentenceSources([{ sentences: SENTENCES, scores: paraScores('t2') }], chunks, {
        client: rerankStub({ hit: SENTENCE_SCORE_FLOOR - 0.01 }),
      });
      assert.equal(plan, null, 'a weak reranker score does not move the sentence');
      console.log('  ✅ T2 a weakly scored sentence keeps the paragraph links');
    }

    // T3
    {
      const chunks = passages('t3');
      const [plan] = await sentenceSources([{ sentences: SENTENCES, scores: paraScores('t3') }], chunks, {
        client: rerankStub({ fail: true }),
      });
      assert.equal(plan, null);
      console.log('  ✅ T3 reranker failure keeps the paragraph-level segment');
    }

    // T4
    {
      const chunks = passages('t4');
      const many = Array.from({ length: 45 }, (_, i) => `Sentence ${i} names the lantern.`);
      const calls = [];
      const [plan] = await sentenceSources([{ sentences: many, scores: paraScores('t4') }], chunks, { client: rerankStub({ calls }) });
      assert.deepEqual(calls.map((c) => c.length), [8, 8, 8, 8, 8, 5], 'requests of at most 8 sentences');
      assert.ok(calls.flat().every((n) => n <= 4), 'at most 4 passages per sentence');
      assert.deepEqual(plan.segments.map((s) => s.chunk_ids), [['t4-1']]);
      console.log('  ✅ T4 doubted sentences are reranked in bounded requests');
    }

    // T5 and T6 use the database.
    const bookId = `book-sentence-sources-${Date.now()}`;
    bookRepository.create({ id: bookId, title: 'Sentence sources test', author: 'Test', file_type: 'txt', status: 'active' });
    const chunks = passages(`${bookId}-chk`);
    for (const [i, c] of chunks.entries()) {
      semanticChunkRepository.create({
        id: c.id, book_id: bookId, chapter_id: `${bookId}-ch`, sequence: i, section_heading: c.sectionHeading,
        text_content: c.textContent, token_count: 12, embedding: c.embedding,
      });
    }
    const ids = chunks.map((c) => c.id);
    const scores = { [ids[0]]: 0.92, [ids[1]]: 0.2, [ids[2]]: 0.05 };
    const content = `${PARA}\n\nThe heron again. The heron once more.`;
    attributionArbiter.callSignalB = async (p, c, C) => ({ chunk_ids: [C.top1ChunkId], weights: { [C.top1ChunkId]: 1 } });

    try {
      // T5
      {
        const id = `smart-${bookId}-new`;
        smartChapterRepository.create({
          id, book_id: bookId, sequence: 1, status: 'generated', content, synthesis_type: 'single_book',
          metadata_json: {
            title: 'New', provenance: ids,
            claimed_attributions: [0, 1].map((i) => ({ paragraph_index: i, weights: {}, weights_json: { attribution_stage: 'pending' } })),
          },
        });
        const result = await provenanceResolver.verifyRepresentation(id, { force: true, nlpClient: rerankStub() });
        const [p0, p1] = result.paragraphs;
        assert.deepEqual(p0.segments.map((s) => [s.sentence_start, s.sentence_end, s.chunk_ids]), [[0, 1, [ids[0]]], [2, 2, [ids[1]]]]);
        assert.deepEqual(p0.source_chunk_ids, [ids[0], ids[1]]);
        assert.equal(p1.segments.length, 1, 'a paragraph from one passage keeps one segment');
        console.log('  ✅ T5 a new chapter gets sentence segments from the source check');
      }

      // T6
      {
        const row = (smartId, idx, over = {}) => ({
          id: `attr-${smartId}-${idx}`, smart_chapter_id: smartId, paragraph_index: idx,
          segments: [{ sentence_start: 0, sentence_end: idx === 0 ? 2 : 1, chunk_id: ids[0], chunk_ids: [ids[0]], confidence: 0.92 }],
          source_chunk_ids: [ids[0]], weights_json: { attribution_stage: 'reranker', sentence_splitter_version: 2 },
          method: 'c_primary', confidence: 'high', grounded: true, reranker_scores: scores, ...over,
        });
        const plain = `smart-${bookId}-old`;
        smartChapterRepository.create({ id: plain, book_id: bookId, sequence: 2, status: 'generated', content, synthesis_type: 'single_book', metadata_json: { title: 'Old' } });
        attributionRepository.createBatch([row(plain, 0), row(plain, 1)]);

        const edited = `smart-${bookId}-edited`;
        smartChapterRepository.create({
          id: edited, book_id: bookId, sequence: 3, status: 'generated', content, synthesis_type: 'single_book',
          metadata_json: { title: 'Edited', canonicalBlocks: [{ id: 'b1', type: 'paragraph', text: PARA, origin: 'edited' }, { id: 'b2', type: 'paragraph', text: 'The heron again. The heron once more.' }] },
        });
        attributionRepository.createBatch([row(edited, 0)]);

        const summary = await provenanceResolver.splitBookBySentence(bookId, { nlpClient: rerankStub() });
        assert.equal(summary.skippedEdited, 1);
        const [o0, o1] = attributionRepository.getBySmartChapterId(plain);
        assert.deepEqual(o0.segments.map((s) => [s.sentence_start, s.sentence_end, s.chunk_ids]), [[0, 1, [ids[0]]], [2, 2, [ids[1]]]]);
        assert.deepEqual(o0.source_chunk_ids, [ids[0], ids[1]], 'verified sources kept, the new one added');
        assert.equal(o0.weights.sentence_splitter_version, provenanceResolver.SENTENCE_SPLITTER_VERSION);
        assert.equal(o0.method, 'c_primary', 'the paragraph decision is kept');
        assert.equal(o1.segments.length, 1, 'nothing to split');
        assert.equal(attributionRepository.getBySmartChapterId(edited)[0].segments.length, 1, 'edited chapter untouched');

        const again = await provenanceResolver.splitBookBySentence(bookId, { nlpClient: rerankStub() });
        assert.equal(again.paragraphs, 0, 'already-split paragraphs are left alone');
        console.log('  ✅ T6 Check sources again splits checked chapters, not edited ones');
      }

      // T7
      {
        const lantern = 'A lantern burns. The lantern is old.';
        const heron = 'The heron waits. The heron is still.';
        const id = `smart-${bookId}-missed`;
        smartChapterRepository.create({
          id, book_id: bookId, sequence: 4, status: 'generated', content: [lantern, heron, lantern, heron].join('\n\n'),
          synthesis_type: 'single_book', metadata_json: { title: 'Missed', provenance: ids },
        });
        const row = (idx, linked, known, over = {}) => ({
          id: `attr-${id}-${idx}`, smart_chapter_id: id, paragraph_index: idx,
          segments: [{ sentence_start: 0, sentence_end: 1, chunk_id: linked, chunk_ids: [linked], confidence: known[linked] }],
          source_chunk_ids: [linked], weights_json: { attribution_stage: 'reranker', sentence_splitter_version: 3 },
          method: 'c_primary', confidence: 'high', grounded: true, reranker_scores: known, ...over,
        });
        attributionRepository.createBatch([
          row(0, ids[0], { [ids[0]]: 0.1 }), // weak link, the lantern passage never scored
          row(1, ids[0], { [ids[0]]: 0.92 }), // good link, nothing better among the rest
          row(2, ids[0], { [ids[0]]: 0.5 }), // fair link, a better passage never scored
          row(3, ids[2], { [ids[2]]: 0.2 }, { grounded: false }), // no source: left alone
        ]);
        const before = JSON.stringify(attributionRepository.getBySmartChapterId(id));
        const failed = await provenanceResolver.splitBookBySentence(bookId, { nlpClient: rerankStub({ fail: true }) });
        assert.equal(failed.incomplete, true);
        assert.equal(JSON.stringify(attributionRepository.getBySmartChapterId(id)), before, 'a failure changes nothing');

        const summary = await provenanceResolver.splitBookBySentence(bookId, { nlpClient: rerankStub() });
        assert.equal(summary.relinked, 2);
        assert.equal(summary.incomplete, false);
        const rows = attributionRepository.getBySmartChapterId(id);
        assert.deepEqual(rows[0].source_chunk_ids, [ids[1]], 'a weak link gives way');
        assert.deepEqual(rows[0].segments.map((s) => [s.sentence_start, s.sentence_end, s.chunk_id, s.confidence]), [[0, 1, ids[1], 0.9]]);
        assert.deepEqual(rows[1].source_chunk_ids, [ids[0]], 'a good link stays, nothing weak is added');
        assert.deepEqual(Object.keys(rows[1].reranker_scores).sort(), [...ids].sort(), 'all scores are kept');
        assert.deepEqual(rows[2].source_chunk_ids, [ids[0], ids[1]], 'a fair link is kept and the better passage added');
        assert.equal(rows[2].segments[0].chunk_id, ids[1], 'the best passage leads');
        assert.deepEqual(Object.keys(rows[3].reranker_scores), [ids[2]], 'a paragraph without a source is left alone');

        // Every passage scored, but the sentence step fails: said, not passed over.
        const late = `smart-${bookId}-late`;
        smartChapterRepository.create({ id: late, book_id: bookId, sequence: 5, status: 'generated', content: PARA, synthesis_type: 'single_book', metadata_json: { title: 'Late', provenance: ids } });
        attributionRepository.createBatch([{ ...row(0, ids[0], scores), id: `attr-${late}-0`, smart_chapter_id: late, segments: [{ sentence_start: 0, sentence_end: 2, chunk_id: ids[0], chunk_ids: [ids[0]], confidence: 0.92 }] }]);
        assert.equal((await provenanceResolver.splitBookBySentence(bookId, { nlpClient: rerankStub({ fail: true }) })).incomplete, true);
        assert.equal((await provenanceResolver.splitBookBySentence(bookId, { nlpClient: rerankStub() })).paragraphs, 1, 'the next run carries on');

        const calls = [];
        const settled = JSON.stringify(rows);
        const again = await provenanceResolver.splitBookBySentence(bookId, { nlpClient: rerankStub({ calls }) });
        assert.equal(again.relinked + again.paragraphs, 0);
        assert.equal(JSON.stringify(attributionRepository.getBySmartChapterId(id)), settled, 'a second run changes nothing');
        console.log('  ✅ T7 Check sources again scores the passages an earlier check left out');
      }

      // T8
      {
        const calls = [];
        const many = Array.from({ length: 20 }, (_, i) => ({ id: `t8-${i}`, textContent: 'A passage.' }));
        require('../services/semantic/chapterRerank').resetSpeed();
        const out = await require('../services/semantic/chapterRerank')
          .scoreParagraphs(Array.from({ length: 12 }, () => 'heron'), many, rerankStub({ calls }));
        assert.deepEqual(calls.map((c) => c.length), [1, 5, 5, 1], 'a small request first, then sized by the speed');
        assert.ok(out.length === 12 && out.every((s) => Object.keys(s).length === 20));
        console.log('  ✅ T8 a long chapter is scored in bounded requests');
      }
    } finally {
      bookRepository.delete(bookId);
    }
  } finally {
    embeddingService.embedText = orig.embedText;
    embeddingService.embedChunk = orig.embedChunk;
    embeddingService.embedTexts = orig.embedTexts;
    attributionArbiter.callSignalB = orig.callSignalB;
  }
  console.log('sentence_sources_test.js: all passed');
}

run().catch((err) => {
  console.error('❌ sentence_sources_test.js failed:', err);
  process.exit(1);
});
