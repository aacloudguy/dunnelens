'use strict';
/**
 * No word limits, and nothing defined left out (services/synthesis/completeness.js, fidelity.js,
 * aiRetryGuard.js, ollamaProvider.js longAnswer). No model, no sidecar.
 *
 * C1 terms the text defines without marking them; ordinary phrases are not terms
 * C2 a term marked in one sentence and explained in another comes with the explanation
 * C3 the checklist has every item, however many
 * C4 a missing term is asked for and placed after its passage's last sentence, tags kept
 * C5 an answer without the item, or not one plain sentence, is not used
 * C6 the model stops answering: the chapter stays as it was
 * C7 the guard: long is fine, saying the same again and again is not
 * C8 a long answer is streamed; the time limit is for the wait between its pieces
 * C9 a term is found however it is written
 * C10 a story is known by people speaking, not by terms in quotation marks
 */
const assert = require('node:assert/strict');
const http = require('node:http');

if (!process.env.DB_PATH) {
  console.error('Set DB_PATH to a test database.');
  process.exit(1);
}
const F = require('../services/synthesis/fidelity');
const { addMissing } = require('../services/synthesis/completeness');
const guard = require('../services/ai/aiRetryGuard');
const OllamaProvider = require('../services/ai/ollamaProvider');

const cited = (t) => [...t.matchAll(/\[Source (\d+)\]/g)].map((m) => Number(m[1]));
const chunk = (textContent, i = 0) => ({ id: `c${i}`, textContent });
const complete = (text, texts, ask, options = {}) => {
  const chunks = texts.map(chunk);
  return addMissing(text, chunks, F.keyItems(chunks), ask, { citedSourceNumbers: cited, ...options });
};

async function run() {
  console.log('=== completeness_test.js ===');

  for (const [sentence, terms] of [
    ['Another input, called the key, is a bit sequence.', ['key']],
    ['A block cipher is a family of permutations of blocks.', ['block cipher']],
    ['It is subject to a restriction called a Risk Evaluation and Mitigation Strategy (REMS) in the law.', ['Risk Evaluation and Mitigation Strategy']],
    ['The term Administrative State refers to the policymaking work done by agencies.', ['Administrative State']],
    ['Von Uexküll called the world of an animal, now termed an Umwelt—the world of its senses—a bubble.', ['Umwelt']],
    ['In statistics, the empirical risk is defined as the average loss over the sample.', ['empirical risk']],
    ['Here “reach” means the number of readers.', ['reach']],
    ['Verne called me into the office, and Vance called out the depth.', []],
    ['She called the guard. The so-called experts left.', []],
    ['A better approach is a method that asks first.', []],
    ['The report refers to the losses of 2019.', []],
    ['This means that the work is done.', []],
    ['It was by no means the only one.', []],
  ]) assert.deepEqual(F.definedIn(sentence), terms, sentence);
  console.log('  PASS C1 plain definitions');

  const apart = F.keyItems([chunk('We measured the **fovea** first.'), chunk('The fovea is a small pit in the retina.', 1)]).terms;
  assert.deepEqual(apart.map((t) => [t.text, t.defined, t.source, t.sentence]), [['fovea', true, 2, 'The fovea is a small pit in the retina.']]);
  console.log('  PASS C2 explained elsewhere');

  const many = Array.from({ length: 40 }, (_, i) => `The **widget${String.fromCharCode(97 + (i % 26))}${i}x** is a tool. It weighs **${i + 3} kg**.`);
  const list = F.checklist(F.keyItems(many.map(chunk)));
  assert.equal(list.match(/^- widget/gm).length, 40);
  assert.equal(list.match(/^- \d+ kg/gm).length, 40);
  console.log('  PASS C3 the whole checklist');

  const texts = ['The **fovea** is a small pit. Cones fill it.', 'The **parafovea** is the ring around the fovea. It covers **5 degrees**.'];
  const text = 'The fovea is a pit [Source 1]. Around it lies a ring. [Source 2]\n\nReading needs both. [Source 1]';
  const asked = [];
  const r = await complete(text, texts, async (p) => {
    asked.push(p);
    return '1. The parafovea, the ring around the fovea, covers 5 degrees. [Source 9]';
  });
  assert.equal(asked.length, 1);
  assert.match(asked[0], /1\. parafovea \(a term/);
  assert.match(asked[0], /2\. 5 degrees \(a figure/);
  assert.match(asked[0], /ALREADY SAYS HERE:\nAround it lies a ring\./);
  assert.equal(r.text, 'The fovea is a pit [Source 1]. Around it lies a ring. [Source 2] The parafovea, the ring around the fovea, covers 5 degrees. [Source 2]\n\nReading needs both. [Source 1]');
  assert.deepEqual(r.report, { asked: 2, added: 2, incomplete: false });
  const full = await complete(r.text, texts, async () => { throw new Error('not asked'); });
  assert.deepEqual(full.report, { asked: 0, added: 0, incomplete: false });
  console.log('  PASS C4 asked for and placed');

  const bad = await complete(text, texts, async () => 'Here are the sentences:\nThe ring is wide.\nThe parafovea\n## Parafovea');
  assert.equal(bad.text, text);
  assert.deepEqual(bad.report, { asked: 2, added: 0, incomplete: false });
  console.log('  PASS C5 unusable answers');

  const down = await complete(text, texts, async () => { throw new Error('no answer'); });
  assert.equal(down.text, text);
  assert.equal(down.report.incomplete, true);
  console.log('  PASS C6 the model stops');

  const words = 'harbour tide granite lantern meadow copper violin orchard thunder saddle parchment ember glacier anchor velvet compass'.split(' ');
  let w = 0;
  const sentence = () => `The ${Array.from({ length: 12 }, () => `${words[w % 16]}${Math.floor(w++ / 16) % 40}`).join(' ')} holds.`;
  const long = Array.from({ length: 150 }, sentence).join(' ');
  const go = (t) => guard.executeWithWordCountGuard({
    generateFn: async () => ({ text: t }), prompt: 'p', bounds: { hardFloor: 150, hardCeiling: Infinity }, maxRetries: 0, repeatCheck: true,
  });
  assert.ok(guard.countWords(long) > 2000);
  assert.equal((await go(long)).violation, false);
  const loop = `${Array.from({ length: 20 }, sentence).join(' ')} ${'The same thing is said here once more. '.repeat(6)}`;
  assert.equal((await go(loop)).violationType, 'repetition');
  console.log('  PASS C7 length and repetition');

  const pieces = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; }).on('end', async () => {
      const asks = JSON.parse(body);
      pieces.push(asks);
      const slow = asks.messages[1].content.includes('SLOW');
      // Longer in all (5 x 120 ms) than the limit (300 ms), never that long without a piece.
      for (let i = 0; i < 5; i++) {
        await new Promise((ok) => setTimeout(ok, slow ? 900 : 120));
        const line = JSON.stringify({ model: 'm', message: { content: `é${i} ` }, done: false });
        const bytes = Buffer.from(`${line}\n`);
        const cut = bytes.indexOf(0xc3) + 1; // in the middle of a letter
        res.write(bytes.subarray(0, cut));
        res.write(bytes.subarray(cut));
      }
      res.end(`${JSON.stringify({ model: 'm', message: { content: '' }, done: true, done_reason: 'stop', eval_count: 5 })}\n`);
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const provider = new OllamaProvider({ baseUrl: `http://127.0.0.1:${server.address().port}`, model: 'm', timeoutMs: 300 });
  const answer = await provider.summarize({ text: 'x'.repeat(30000), options: { isPrompt: true, longAnswer: true, maxTokens: 3000 } });
  assert.equal(answer.summary, 'é0 é1 é2 é3 é4');
  assert.equal(answer.finish_reason, 'stop');
  assert.equal(answer.usage.completion_tokens, 5);
  assert.equal(pieces[0].stream, true);
  await assert.rejects(provider.summarize({ text: 'SLOW', options: { isPrompt: true, longAnswer: true, maxTokens: 100 } }), /timed out/);
  assert.equal(pieces[1].options.num_ctx, pieces[0].options.num_ctx, 'a short question keeps the window, so the model is not loaded again');
  server.closeAllConnections();
  server.close();
  console.log('  PASS C8 streamed answers');

  {
    const { addMissing } = require('../services/synthesis/completeness');
    const citedSourceNumbers = (t) => [...t.matchAll(/\[Source (\d+)\]/g)].map((m) => Number(m[1]));
    const chunk = [{ textContent: 'The “river tax” is a levy on boats. The offices are the Mint and the Dock.' }];
    const items = { terms: [{ text: 'river tax', source: 1, defined: true }], figures: [] };
    const go = async (t) => (await addMissing(t, chunk, items, async () => 'The river tax is a levy on boats.', { citedSourceNumbers })).text;
    assert.equal(await go('The offices are:\n\nThe Mint\nThe Dock (TD) [Source 1]\n\nNext part.'),
      'The offices are:\n\nThe Mint\nThe Dock (TD) [Source 1]\n\nThe river tax is a levy on boats. [Source 1]\n\nNext part.', 'after a list without marks, not inside its last item');
    assert.equal(await go('There are two offices. [Source 1]\n\nNext part.'), 'There are two offices. [Source 1] The river tax is a levy on boats. [Source 1]\n\nNext part.');
    const named = { terms: [], figures: [], names: [{ name: 'Ann Lee', role: 'the author of this section', source: 1 }] };
    const list = 'The offices are:\n\n- The Mint [Source 1]\n- The Dock [Source 1]\n\nNext part.';
    assert.equal((await addMissing(list, chunk, named, async () => 'Ann Lee is the author of this section.', { citedSourceNumbers })).text,
      list.replace('\n\nNext', '\n\nAnn Lee is the author of this section. [Source 1]\n\nNext'), 'a name is no item of the list');
    console.log('  PASS C8b a sentence after a list without marks; a name after a list');
  }

  const { hasTerm } = require('../services/synthesis/fidelity');
  assert.ok(hasTerm('The Expertise Reversal (or Coherence Reversal) Effect describes it.', 'Expertise Reversal (or Coherence Reversal) Effect'));
  assert.ok(hasTerm('The Expertise Reversal Effect describes it.', 'Expertise Reversal (or Coherence Reversal) Effect'));
  assert.ok(hasTerm('It uses future observation $x_{t+1}$ at every step.', 'future observation x_t+1'));
  assert.ok(!hasTerm('It uses past observation $x_{t-1}$.', 'future observation x_t+1'));
  assert.ok(!hasTerm('The effect of expertise.', 'Expertise Reversal (or Coherence Reversal) Effect'));
  console.log('  PASS C9 a term is found however it is written');

  const { hasDialogue } = require('../services/synthesis/synthesisService')._test;
  const story = '"Someone unbolted it," Corvo said. "Why would a crew do that?" Vance demanded. "Because it calls the drone," Elena said. ';
  assert.equal(hasDialogue([{ textContent: story }]), true);
  assert.equal(hasDialogue([{ textContent: 'A "situation model" is what the reader builds. The term "schema" is older. '.repeat(20) }]), false);
  console.log('  PASS C10 a story is known by people speaking');
  console.log('completeness_test: 10 passed');
}

run().then(() => process.exit(0), (err) => {
  console.error(err);
  process.exit(1);
});
