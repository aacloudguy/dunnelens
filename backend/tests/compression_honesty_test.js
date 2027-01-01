'use strict';
/**
 * Compression honesty (session 44 review, chunk 1).
 *
 * T1 the model does not answer: the chapter fails with a plain reason and no text; nothing is
 *    made up in its place
 * T2 "Compress again" when the model does not answer keeps the chapter's Lens Reading as it was
 * T3 "Compress again" that succeeds drops the old text's source links (new text, new links)
 * T4 provider errors carry their HTTP status, so 429 and 5xx are retried with backoff
 * T5 every form of source tag is read as a claim and removed from the shown text; a paragraph
 *    that is only a marker does not shift the claims of the paragraphs after it
 * T6 writing never calls the reranker; the source check scores all of a chapter's chunks
 *    (up to 12), not just the first 5, and falls back to similarity when it fails
 * T7 Chinese and Japanese output passes the retry guard's word and sentence checks
 * T8 a batch stops starting chapters once the model has failed; they stay queued
 * T9 a forced source check that fails halfway keeps the chapter's existing links
 * T10 fast runs (tests, dev tools) write only words from the source
 *
 * The model, reranker and source checks are stubbed: no sidecar, model or network is needed.
 */

const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');
process.env.SYNTHESIS_BACKOFF_BASE_MS = '5';

const assert = require('node:assert/strict');
const { getDatabase } = require('../db/database');
const bookRepository = require('../repositories/bookRepository');
const outlineRepository = require('../repositories/outlineRepository');
const smartChapterRepository = require('../repositories/smartChapterRepository');
const semanticChunkRepository = require('../repositories/semanticChunkRepository');
const attributionRepository = require('../repositories/attributionRepository');
const synthesisService = require('../services/synthesis/synthesisService');
const editorialService = require('../services/synthesis/editorialService');
const provenanceResolver = require('../services/semantic/provenanceResolver');
const attributionArbiter = require('../services/semantic/attributionArbiter');
const aiService = require('../services/ai/aiService');
const aiRetryGuard = require('../services/ai/aiRetryGuard');
const { callOpenRouterWithBackoff } = require('../services/ai/openrouterProvider');

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const WORDS = 'harbour tide ferry lantern compass anchor rope gull sail keel mast deck pier wave storm chart bell net oar reef'.split(' ');
const made = [];

function passage(n) {
  // ~100 distinct-ish words, well above MIN_SOURCE_CHUNK_WORDS (75).
  const out = [];
  for (let i = 0; i < 100; i++) out.push(`${WORDS[(i * 7 + n) % WORDS.length]}${i % 9}`);
  return `Passage ${n} begins here. ${out.join(' ')}. Passage ${n} ends here.`;
}

/** A book with `chunks` source chunks and `chapters` pending Lens chapters over them. */
function makeBook(label, { chunks = 3, chapters = 1 } = {}) {
  const book = bookRepository.create({ title: `Honesty ${label} ${stamp}`, author: 'Tester', content_type: 'research' });
  made.push(book.id);
  const chunkIds = [];
  for (let i = 0; i < chunks; i++) {
    chunkIds.push(semanticChunkRepository.create({
      book_id: book.id, sequence_index: i, text_content: passage(i), token_count: 130, section_heading: `S${i}`,
    }).id);
  }
  const outlineId = `book-editorial-${book.id}`;
  const outlineChapters = [];
  for (let c = 0; c < chapters; c++) {
    const id = `smart-${book.id}-ch-${c + 1}`;
    smartChapterRepository.create({
      id, book_id: book.id, sequence: c + 1, title: `Chapter ${c + 1}`, status: 'pending',
      planned_source_section_ids: chunkIds, planned_word_count: 300,
    });
    outlineChapters.push({ chapterId: id, title: `Chapter ${c + 1}`, sourceSectionIds: chunkIds, targetWordCount: 300 });
  }
  outlineRepository.saveOutline({
    outlineId, collectionId: book.id, title: 'Outline', type: 'single_book', chapters: outlineChapters,
    createdAt: new Date().toISOString(),
  });
  return { book, outlineId, chunkIds, chapterIds: outlineChapters.map((c) => c.chapterId) };
}

/** Model text the guard accepts: ~230 words in 3 paragraphs, each sentence tagged. */
function goodModelText(tags = ['[Source 1]', '[Source 2]', '[Source 3]']) {
  const para = (k) => Array.from({ length: 5 }, (_, i) => {
    const w = Array.from({ length: 14 }, (_, j) => WORDS[(i * 3 + j + k * 5) % WORDS.length] + (j % 4)).join(' ');
    return `The ${w} holds ${k}${i}. ${tags[k % tags.length]}`;
  }).join(' ');
  return `[TITLE: Harbour Notes]\n\n${para(0)}\n\n${para(1)}\n\n${para(2)}`;
}

const meta = (row) => (typeof row.metadata_json === 'string' ? JSON.parse(row.metadata_json || '{}') : (row.metadata || {}));
const rerankStub = (seen, queries) => ({
  rerankBatchMulti: async (inputs) => {
    if (seen) seen.push(inputs[0].candidates.length);
    if (queries) queries.push(...inputs.map((x) => x.query));
    return { results: inputs.map((x) => ({ id: x.id, scores: x.candidates.map((c, i) => ({ id: c.id, score: 1 - i * 0.01 })) })) };
  },
});

async function run() {
  console.log('=== compression_honesty_test.js ===');
  getDatabase();
  const orig = {
    isAvailable: aiService.isAvailable,
    generateText: aiService.generateText,
    verify: provenanceResolver.verifyRepresentation,
    resolve: attributionArbiter.resolveParagraphAttribution,
  };
  aiService.isAvailable = () => true;
  provenanceResolver.verifyRepresentation = async () => ({ paragraphs: [] });
  const down = async () => { throw new Error('Ollama is not reachable at http://127.0.0.1:1.'); };

  try {
    console.log('T1: no model answer -> failed with the reason, no text');
    let b = makeBook('t1');
    aiService.generateText = down;
    await assert.rejects(
      synthesisService.synthesizeChapter(b.outlineId, b.chapterIds[0], { nlpClient: rerankStub() }),
      (err) => err.code === 'model_unavailable' && /language model did not answer/.test(err.message),
    );
    let row = smartChapterRepository.getById(b.chapterIds[0]);
    assert.equal(row.status, 'failed');
    assert.ok(!row.content, 'no text was written');
    assert.match(meta(row).error, /Settings → Language model/);
    assert.equal(meta(row).fallback_reason, 'provider_unavailable');
    console.log('  ok');

    console.log('T2: Compress again with no model answer keeps the Lens Reading');
    b = makeBook('t2');
    aiService.generateText = async () => ({ text: goodModelText(), provider: 'stub', model: 'stub-1' });
    await synthesisService.synthesizeChapter(b.outlineId, b.chapterIds[0], { nlpClient: rerankStub() });
    const before = smartChapterRepository.getById(b.chapterIds[0]);
    assert.equal(before.status, 'generated');
    aiService.generateText = down;
    await assert.rejects(synthesisService.resynthesizeChapter(b.chapterIds[0], { force: true, nlpClient: rerankStub() }), /did not answer/);
    const after = smartChapterRepository.getById(b.chapterIds[0]);
    assert.equal(after.status, 'generated', 'still readable');
    assert.equal(after.content, before.content, 'text unchanged');
    console.log('  ok');

    console.log('T2b: Compress again whose repetitive try is retried, then the model fails, keeps the old blocks');
    const b2 = makeBook('t2b');
    aiService.generateText = async () => ({ text: goodModelText(), provider: 'stub', model: 'stub-1' });
    await synthesisService.synthesizeChapter(b2.outlineId, b2.chapterIds[0], { nlpClient: rerankStub() });
    const before2 = smartChapterRepository.getById(b2.chapterIds[0]);
    const tooLong = goodModelText() + '\n\n' + goodModelText().split('\n\n').slice(1).join('\n\n') + '\n\n' + goodModelText().split('\n\n').slice(1).join('\n\n');
    let autoRetried = false;
    aiService.generateText = async () => {
      // Repeats itself until the auto-retry has stored the rejected try; after that, no answer.
      if (meta(smartChapterRepository.getById(b2.chapterIds[0])).resynthesis_attempts >= 1) {
        autoRetried = true;
        return down();
      }
      return { text: tooLong, provider: 'stub', model: 'stub-1' };
    };
    await assert.rejects(synthesisService.resynthesizeChapter(b2.chapterIds[0], { force: true, nlpClient: rerankStub() }), /did not answer/);
    assert.ok(autoRetried, 'the repetitive try was retried');
    const after2 = smartChapterRepository.getById(b2.chapterIds[0]);
    assert.equal(after2.status, 'generated');
    assert.equal(after2.content, before2.content);
    assert.deepEqual(meta(after2).canonicalBlocks, meta(before2).canonicalBlocks, 'the Reader shows the old text, not the rejected try');
    console.log('  ok');

    console.log('T2c: a long chapter is kept as written; a very short one whose retry fails is kept and marked');
    const b3 = makeBook('t2c');
    // Over 500 words of varied prose.
    let w = 0;
    const longDraft = '[TITLE: Harbour Notes]\n\n' + Array.from({ length: 6 }, (_, k) => Array.from({ length: 6 }, (_, i) => {
      const words = Array.from({ length: 13 }, () => `${WORDS[w % WORDS.length]}${Math.floor(w++ / WORDS.length)}`).join(' ');
      return `The ${words} holds ${k}${i}. [Source ${(k % 3) + 1}]`;
    }).join(' ')).join('\n\n');
    let calls3 = 0;
    let first3 = longDraft;
    aiService.generateText = async () => {
      calls3++;
      if (calls3 === 1) return { text: first3, provider: 'stub', model: 'stub-1' };
      return down();
    };
    await synthesisService.synthesizeChapter(b3.outlineId, b3.chapterIds[0], { nlpClient: rerankStub() });
    const whole = smartChapterRepository.getById(b3.chapterIds[0]);
    assert.equal(whole.status, 'generated');
    assert.ok(meta(whole).actual_word_count > 480, `words: ${meta(whole).actual_word_count}`);
    assert.ok(!meta(whole).short_draft && !meta(whole).over_limit && !meta(whole).compression_violation, 'nothing wrong with its length');

    const b4 = makeBook('t2d');
    calls3 = 0;
    first3 = '[TITLE: Harbour Notes]\n\nThe harbour holds nine boats today. [Source 1] The tide is low at noon. [Source 2] A lantern marks the far pier. [Source 3]';
    await synthesisService.synthesizeChapter(b4.outlineId, b4.chapterIds[0], { nlpClient: rerankStub() });
    assert.equal(calls3, 2, 'asked once more for a fuller draft, then not again (no auto-retry)');
    const kept = smartChapterRepository.getById(b4.chapterIds[0]);
    assert.equal(kept.status, 'generated');
    assert.match(kept.content, /nine boats/, 'the draft is the reading');
    assert.equal(meta(kept).short_draft, true);
    assert.match(meta(kept).short_draft_reason, /not reachable/);
    assert.ok(!meta(kept).fell_back, 'not a fallback extract');
    console.log('  ok');

    console.log('T3: Compress again that succeeds drops the old links');
    attributionRepository.createBatch([{
      id: `pa-old-${stamp}`, smart_chapter_id: b.chapterIds[0], paragraph_index: 0, segments: [], source_chunk_ids: [b.chunkIds[0]],
      weights_json: '{}', method: 'old', confidence: 'high', grounded: 1, verified_at: new Date().toISOString(), fell_back: 0, fallback_reason: null,
      reranker_scores_json: '{}',
    }]);
    assert.equal(attributionRepository.getBySmartChapterId(b.chapterIds[0]).length, 1);
    aiService.generateText = async () => ({ text: goodModelText(['[Source 2]']), provider: 'stub', model: 'stub-1' });
    await synthesisService.resynthesizeChapter(b.chapterIds[0], { force: true, nlpClient: rerankStub() });
    assert.equal(attributionRepository.getBySmartChapterId(b.chapterIds[0]).length, 0, 'old links gone; verification writes new ones');
    console.log('  ok');

    console.log('T4: HTTP status kept on provider errors; 429 is retried');
    const OpenRouterProvider = require('../services/ai/openrouterProvider');
    const origFetch = global.fetch;
    global.fetch = async () => ({ ok: false, status: 429, text: async () => 'rate limited' });
    try {
      const p = new OpenRouterProvider({ apiKey: 'sk-test-0000', timeoutMs: 1000 });
      await assert.rejects(p.summarize({ text: 'x', title: '', options: { isPrompt: true } }), (err) => err.status === 429);
    } finally {
      global.fetch = origFetch;
    }
    let calls = 0;
    const res = await callOpenRouterWithBackoff(async () => {
      calls++;
      if (calls < 3) { const e = new Error('OpenRouter 429'); e.status = 429; throw e; }
      return 'answer';
    });
    assert.equal(res, 'answer');
    assert.equal(calls, 3);
    console.log('  ok');

    console.log('T5: every source-tag form is a claim and is removed; marker-only paragraphs do not shift claims');
    b = makeBook('t5');
    const body = goodModelText(['[Sources 1 and 2]', '[Source 1; Source 3]', '[Source 2–3]']).replace('\n\n', '\n\n[INSUFFICIENT_M: needs ~600 words]\n\n');
    aiService.generateText = async () => ({ text: body, provider: 'stub', model: 'stub-1' });
    await synthesisService.synthesizeChapter(b.outlineId, b.chapterIds[0], { nlpClient: rerankStub() });
    row = smartChapterRepository.getById(b.chapterIds[0]);
    assert.doesNotMatch(row.content, /\[Sources?|INSUFFICIENT/);
    const claims = meta(row).claimed_attributions;
    assert.equal(claims.length, 3, 'three shown paragraphs, three claims');
    assert.deepEqual(Object.keys(claims[0].weights).sort(), [b.chunkIds[0], b.chunkIds[1]].sort());
    assert.deepEqual(Object.keys(claims[1].weights).sort(), [b.chunkIds[0], b.chunkIds[2]].sort());
    assert.deepEqual(Object.keys(claims[2].weights).sort(), [b.chunkIds[1], b.chunkIds[2]].sort());
    console.log('  ok');

    console.log('T6: writing never calls the reranker; the check scores all of a chapter\'s chunks');
    const embeddingService = require('../services/semantic/embeddingService');
    const origEmbed = { embedText: embeddingService.embedText, embedChunk: embeddingService.embedChunk, embedTexts: embeddingService.embedTexts };
    const vec = () => Array.from({ length: embeddingService.getDimension() }, (_, i) => (i === 0 ? 1 : 0));
    embeddingService.embedText = async () => vec();
    embeddingService.embedChunk = async () => vec();
    embeddingService.embedTexts = async (texts) => texts.map(vec);
    attributionArbiter.resolveParagraphAttribution = async ({ source_chunks }) => ({
      method: 'c_primary', confidence: 'high', grounded: true, chunk_ids: [source_chunks[0].id],
      weights: { [source_chunks[0].id]: 1 }, fell_back: false, fallback_reason: null,
    });
    try {
      b = makeBook('t6', { chunks: 8 });
      const seen = [];
      aiService.generateText = async () => ({ text: goodModelText(), provider: 'stub', model: 'stub-1' });
      await synthesisService.synthesizeChapter(b.outlineId, b.chapterIds[0], { nlpClient: rerankStub(seen) });
      assert.deepEqual(seen, [], 'writing used only the language model');
      assert.equal(meta(smartChapterRepository.getById(b.chapterIds[0])).claimed_attributions[0].weights_json.attribution_stage, 'pending');

      const queries = [];
      await orig.verify.call(provenanceResolver, b.chapterIds[0], { nlpClient: rerankStub(seen, queries) });
      assert.ok(seen.length >= 1 && seen.every((n) => n === 8), 'every request has every chunk');
      assert.deepEqual(queries, goodModelText().split('\n\n').slice(1), 'scored as the model wrote them, tags included');
      let links = attributionRepository.getBySmartChapterId(b.chapterIds[0]);
      assert.equal(links.length, 3);
      assert.equal(links[0].weights.attribution_stage, 'reranker');
      assert.equal(Object.keys(links[0].reranker_scores).length, 8);

      const busy = Object.assign(new Error('timed out'), { code: 'NLP_SIDECAR_TIMEOUT' });
      await orig.verify.call(provenanceResolver, b.chapterIds[0], {
        force: true, nlpClient: { rerankBatchMulti: async () => { throw busy; }, rerankCandidatesBatch: async () => assert.fail('no second wait') },
      });
      links = attributionRepository.getBySmartChapterId(b.chapterIds[0]);
      assert.equal(links.length, 3, 'a failed rerank does not cost the chapter its links');
      assert.equal(links[0].weights.attribution_stage, 'centroid');

      const shown = smartChapterRepository.getById(b.chapterIds[0]).content.split('\n\n');
      smartChapterRepository.update(b.chapterIds[0], { content: ['My own words.', ...shown.slice(1)].join('\n\n') });
      queries.length = 0;
      await orig.verify.call(provenanceResolver, b.chapterIds[0], { force: true, nlpClient: rerankStub(seen, queries) });
      assert.equal(queries[0], 'My own words.', 'a changed paragraph is scored as it is now');
      assert.match(queries[1], /\[Source 2\]/);
    } finally {
      Object.assign(embeddingService, origEmbed);
      attributionArbiter.resolveParagraphAttribution = orig.resolve;
    }
    console.log('  ok');

    console.log('T7: Chinese and Japanese text passes the word and sentence checks');
    const ja = '港は朝、静かだった。船は潮を待っていた。灯台の光が海を照らした。'.repeat(12);
    assert.ok(aiRetryGuard.countWords(ja) >= 150, `counted ${aiRetryGuard.countWords(ja)}`);
    assert.equal(aiRetryGuard.checkStructure(ja, aiRetryGuard.countWords(ja)), true);
    assert.equal(aiRetryGuard.countWords('three plain words'), 3, 'English counting unchanged');
    console.log('  ok');

    console.log('T8: a batch stops once the model has failed; the rest stay queued');
    b = makeBook('t8', { chapters: 5 });
    let attempts = 0;
    aiService.generateText = async () => { attempts++; throw new Error('Ollama is not reachable'); };
    const batch = await editorialService.synthesizeNextChapters(b.book.id, 5, {});
    assert.match(batch.modelUnavailable || '', /did not answer/);
    assert.equal(batch.synthesizedCount, 0);
    const statuses = b.chapterIds.map((id) => smartChapterRepository.getById(id).status);
    assert.ok(statuses.filter((s) => s === 'pending').length >= 3, `most stay queued: ${statuses}`);
    assert.ok(attempts <= 2 * 2 * 3, 'no attempts after the failure was seen');
    console.log('  ok');

    console.log('T9: a forced source check that fails keeps the existing links');
    provenanceResolver.verifyRepresentation = orig.verify;
    b = makeBook('t9');
    aiService.generateText = async () => ({ text: goodModelText(), provider: 'stub', model: 'stub-1' });
    provenanceResolver.verifyRepresentation = async () => ({ paragraphs: [] });
    await synthesisService.synthesizeChapter(b.outlineId, b.chapterIds[0], { nlpClient: rerankStub() });
    provenanceResolver.verifyRepresentation = orig.verify;
    attributionRepository.createBatch([{
      id: `pa-keep-${stamp}`, smart_chapter_id: b.chapterIds[0], paragraph_index: 0, segments: [], source_chunk_ids: [b.chunkIds[0]],
      weights_json: '{}', method: 'kept', confidence: 'high', grounded: 1, verified_at: new Date().toISOString(), fell_back: 0, fallback_reason: null,
      reranker_scores_json: '{}',
    }]);
    attributionArbiter.resolveParagraphAttribution = async () => { throw new Error('embedding failed halfway'); };
    await assert.rejects(provenanceResolver.verifyRepresentation(b.chapterIds[0], { force: true }));
    assert.equal(attributionRepository.getBySmartChapterId(b.chapterIds[0]).length, 1, 'existing link kept');
    attributionArbiter.resolveParagraphAttribution = orig.resolve;
    provenanceResolver.verifyRepresentation = async () => ({ paragraphs: [] });
    console.log('  ok');

    console.log('T10: fast runs write only words from the source');
    b = makeBook('t10');
    await synthesisService.synthesizeChapter(b.outlineId, b.chapterIds[0], { fast: true, nlpClient: rerankStub() });
    row = smartChapterRepository.getById(b.chapterIds[0]);
    assert.equal(row.status, 'generated');
    const source = [0, 1, 2].map(passage).join(' ');
    for (const sentence of row.content.split(/(?<=\.)\s+/)) {
      const s = sentence.trim();
      if (s) assert.ok(source.includes(s), `not from the source: ${s.slice(0, 80)}`);
    }
    assert.equal(meta(row).fell_back, true, 'labelled as an extract');
    console.log('  ok');

    console.log('ALL compression_honesty_test.js TESTS PASSED');
  } finally {
    aiService.isAvailable = orig.isAvailable;
    aiService.generateText = orig.generateText;
    provenanceResolver.verifyRepresentation = orig.verify;
    attributionArbiter.resolveParagraphAttribution = orig.resolve;
    const db = getDatabase();
    for (const id of made) {
      try {
        db.prepare('DELETE FROM paragraph_attributions WHERE smart_chapter_id IN (SELECT id FROM smart_chapters WHERE book_id = ?)').run(id);
        db.prepare('DELETE FROM editorial_outlines WHERE outlineId = ?').run(`book-editorial-${id}`);
        db.prepare('DELETE FROM compression_batches WHERE book_id = ?').run(id);
        bookRepository.delete(id);
      } catch (_) {}
    }
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
