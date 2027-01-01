/**
 * How the source check reads the language model's answer (attributionArbiter.callSignalB).
 * A model may answer, notice a mistake, and answer again in the same reply.
 */
const assert = require('assert');
const aiService = require('../services/ai/aiService');
const arbiter = require('../services/semantic/attributionArbiter');

const block = (ids) => `\`\`\`json\n${JSON.stringify({ chunk_ids: ids, weights: Object.fromEntries(ids.map((id) => [id, 1 / ids.length])) }, null, 2)}\n\`\`\``;
const chunks = ['a', 'b', 'c', 'd'].map((id) => ({ id, textContent: `Passage ${id}.` }));
const C = { top1: 0.5, margin: 0.01, top1ChunkId: 'a', weights: { a: 0.5, b: 0.49, c: 0.4, d: 0.3 } };

(async () => {
  let reply = '';
  let calls = 0;
  aiService.getActiveProvider = () => ({ checkHealth: async () => ({ available: true }) });
  aiService.generateText = async () => { calls += 1; return { text: reply }; };
  const ask = async (text) => { reply = text; calls = 0; return arbiter.callSignalB('A paragraph.', chunks, C); };

  assert.deepStrictEqual((await ask(block(['a']))).chunk_ids, ['a']);
  assert.deepStrictEqual((await ask('{"chunk_ids": ["b"], "weights": {"b": 1}}')).chunk_ids, ['b']);
  console.log('  ok A1: one answer, with or without a code fence');

  const corrected = `${block(['a', 'b', 'c', 'd'])}\n\n*Correction: The prompt limits to max 2-3 chunk_ids {so fewer}.*\n\n${block(['a', 'b', 'c'])}`;
  assert.deepStrictEqual((await ask(corrected)).chunk_ids, ['a', 'b', 'c']);
  assert.strictEqual(calls, 1, 'a corrected answer is not asked for again');
  console.log('  ok A2: of an answer and its correction, the correction counts');

  assert.deepStrictEqual((await ask(corrected.slice(0, -60))).chunk_ids, ['a', 'b', 'c', 'd']);
  console.log('  ok A3: a correction that is cut off leaves the complete answer before it');

  assert.deepStrictEqual((await ask(`${block(['a'])}\nCorrection: nothing fits.\n${block([])}`)).chunk_ids, []);
  console.log('  ok A4: a correction to "no source" counts too');

  assert.deepStrictEqual((await ask('Here: {"chunk_ids": ["a"], "weights": {"a": 1}, "note": "a } and a \\" {"} Done.')).chunk_ids, ['a']);
  console.log('  ok A5: words around the answer, and braces inside its text');

  for (const bad of ['', 'I cannot say.', '{"chunk_ids": ["a"', '{"sources": ["a"]}', '[1, 2]']) {
    await assert.rejects(() => ask(bad), undefined, `accepted: ${bad}`);
    assert.strictEqual(calls, 2, 'an unreadable answer is asked for once more');
  }
  const r = await arbiter.resolveParagraphAttribution({ paragraph: 'A paragraph.', C_signal: C, source_chunks: chunks });
  assert.strictEqual(r.fallback_reason, 'arbiter_unavailable');
  assert.strictEqual(r.grounded, false);
  console.log('  ok A6: no readable answer stays unconfirmed');
  console.log('arbiter_answer_test passed');
})().catch((e) => { console.error(e); process.exit(1); });
