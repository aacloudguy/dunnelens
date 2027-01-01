/**
 * backend/tests/f_ollama_provider_test.js
 *
 * The Ollama provider must serve the Lens pipeline the way the OpenRouter provider does
 * (2026-11-28: it wrapped every pipeline prompt in a summary prompt cut to 15,000 characters
 * and never turned thinking off, so a whole import fell back with "empty response").
 *
 * T1: an isPrompt call goes to /api/chat with the prompt unchanged and uncut, plus
 *     num_predict, temperature and a num_ctx that fits the prompt
 * T2: reasoning {enabled:false} sends think:false; a 400 "does not support thinking"
 *     is retried once without it
 * T3: done_reason 'length' is reported as finish_reason 'length'
 * T4: empty content throws, naming done_reason and the thinking length
 * T5: a leading <think>…</think> block is removed
 * T6: OpenRouter and Ollama build the same messages (shared promptShape)
 * T7: plain text (no isPrompt) gets the summary prompt and the 32,000-character cut
 * T8: num_ctx is one of a few steps (8192, 16384, 32768): Ollama reloads the model on every
 *     change, so 1024-token steps made requests of different sizes reload it again and again
 */

'use strict';

const assert = require('assert');
const OllamaProvider = require('../services/ai/ollamaProvider');
const { contextWindowFor } = OllamaProvider;
const OpenRouterProvider = require('../services/ai/openrouterProvider');
const { SUMMARY_TEXT_LIMIT } = require('../services/ai/promptShape');

function okResponse(payload) {
  return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
}

function chatPayload(content, extra = {}) {
  return { model: 'test-model', message: { role: 'assistant', content }, done_reason: 'stop', eval_count: 5, prompt_eval_count: 9, ...extra };
}

function provider() {
  return new OllamaProvider({ baseUrl: 'http://127.0.0.1:11434', model: 'test-model', timeoutMs: 5000 });
}

async function runTests() {
  console.log('================================================================');
  console.log('RUNNING OLLAMA PROVIDER PARITY TESTS');
  console.log('================================================================\n');

  const origFetch = global.fetch;
  let passed = 0;

  try {
    // T1
    {
      const calls = [];
      global.fetch = async (url, opts) => {
        calls.push({ url, body: JSON.parse(opts.body) });
        return okResponse(chatPayload('Lens text [Source 1].'));
      };
      const prompt = 'SOURCE MATERIAL:\n' + 'Gregor woke. '.repeat(3100) + '\nFINAL CONSTRAINT: end here.';
      assert.ok(prompt.length > 40000);
      const res = await provider().summarize({ text: prompt, options: { isPrompt: true, maxTokens: 1200, temperature: 0.3 } });
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0].url, 'http://127.0.0.1:11434/api/chat');
      const { body } = calls[0];
      assert.strictEqual(body.stream, false);
      assert.strictEqual(body.messages[0].role, 'system');
      assert.strictEqual(body.messages[1].content, prompt, 'pipeline prompt must reach the model unchanged and uncut');
      assert.strictEqual(body.options.num_predict, 1200);
      assert.strictEqual(body.options.temperature, 0.3);
      assert.ok(body.options.num_ctx >= Math.ceil(prompt.length / 3) + 1200, `num_ctx ${body.options.num_ctx} too small`);
      assert.ok(!('think' in body), 'think is only sent when reasoning is disabled');
      assert.strictEqual(res.summary, 'Lens text [Source 1].');
      assert.strictEqual(res.provider, 'ollama');
      assert.strictEqual(res.model, 'test-model');
      assert.strictEqual(res.finish_reason, 'stop');
      assert.deepStrictEqual(res.usage, { prompt_tokens: 9, completion_tokens: 5 });
      console.log('  ✓ T1 isPrompt goes through unchanged with num_predict, temperature, num_ctx');
      passed++;
    }

    // T2
    {
      const bodies = [];
      global.fetch = async (url, opts) => {
        const body = JSON.parse(opts.body);
        bodies.push(body);
        if ('think' in body) {
          return { ok: false, status: 400, statusText: 'Bad Request', text: async () => '{"error":"\\"test-model\\" does not support thinking"}' };
        }
        return okResponse(chatPayload('ok'));
      };
      const res = await provider().summarize({ text: 'p', options: { isPrompt: true, reasoning: { enabled: false } } });
      assert.strictEqual(bodies.length, 2);
      assert.strictEqual(bodies[0].think, false);
      assert.ok(!('think' in bodies[1]));
      assert.strictEqual(res.summary, 'ok');

      // A 400 for another reason is not retried.
      bodies.length = 0;
      global.fetch = async (url, opts) => {
        bodies.push(JSON.parse(opts.body));
        return { ok: false, status: 400, statusText: 'Bad Request', text: async () => '{"error":"model not found"}' };
      };
      await assert.rejects(
        provider().summarize({ text: 'p', options: { isPrompt: true, reasoning: { enabled: false } } }),
        /HTTP 400.*model not found/
      );
      assert.strictEqual(bodies.length, 1);
      console.log('  ✓ T2 think:false sent; retried once without it only for a thinking error');
      passed++;
    }

    // T3
    {
      global.fetch = async () => okResponse(chatPayload('cut off mid', { done_reason: 'length' }));
      const res = await provider().summarize({ text: 'p', options: { isPrompt: true } });
      assert.strictEqual(res.finish_reason, 'length');
      console.log('  ✓ T3 done_reason length is reported');
      passed++;
    }

    // T4
    {
      global.fetch = async () => okResponse({ model: 'm', message: { content: '', thinking: 'x'.repeat(1690) }, done_reason: 'length' });
      await assert.rejects(
        provider().summarize({ text: 'p', options: { isPrompt: true } }),
        (err) => /empty response/.test(err.message) && /done_reason=length/.test(err.message) && /thinking=1690 chars/.test(err.message)
      );
      console.log('  ✓ T4 empty response names done_reason and thinking length');
      passed++;
    }

    // T5
    {
      global.fetch = async () => okResponse(chatPayload('<think>\nlet me plan\n</think>\n\nThe answer.'));
      const res = await provider().summarize({ text: 'p', options: { isPrompt: true } });
      assert.strictEqual(res.summary, 'The answer.');
      console.log('  ✓ T5 inline <think> block removed');
      passed++;
    }

    // T6
    {
      const cases = [
        ['plain text to summarise', 'Title', { task: 'synopsis', contentType: 'novel' }],
        ['a full pipeline prompt', '', { isPrompt: true }],
        ['GROUNDED SOURCE MATERIAL: x', '', {}],
      ];
      for (const [text, title, options] of cases) {
        let orMessages;
        let olMessages;
        global.fetch = async (url, opts) => {
          const body = JSON.parse(opts.body);
          if (url.includes('openrouter')) {
            orMessages = body.messages;
            return okResponse({ choices: [{ message: { content: 'x' }, finish_reason: 'stop' }] });
          }
          olMessages = body.messages;
          return okResponse(chatPayload('x'));
        };
        await new OpenRouterProvider({ apiKey: 'sk-test-0000', model: 'm', timeoutMs: 5000 }).summarize({ text, title, options });
        await provider().summarize({ text, title, options });
        assert.deepStrictEqual(olMessages, orMessages);
      }
      console.log('  ✓ T6 OpenRouter and Ollama build identical messages');
      passed++;
    }

    // T7
    {
      let body;
      global.fetch = async (url, opts) => {
        body = JSON.parse(opts.body);
        return okResponse(chatPayload('summary'));
      };
      const text = 'word '.repeat(10000);
      await provider().summarize({ text, title: 'Book' });
      assert.match(body.messages[0].content, /faithful summary/);
      assert.match(body.messages[1].content, /^Document Title: Book/);
      assert.ok(body.messages[1].content.includes(text.slice(0, SUMMARY_TEXT_LIMIT)));
      assert.ok(!body.messages[1].content.includes(text.slice(0, SUMMARY_TEXT_LIMIT + 5)));
      assert.strictEqual(body.options.num_predict, 4096);
      assert.strictEqual(body.options.temperature, 0.7);
      console.log('  ✓ T7 plain text gets the summary prompt and the 32k cut');
      passed++;
    }

    // T8
    {
      const sizes = new Set();
      for (let chars = 0; chars <= 120000; chars += 1500) {
        for (const out of [60, 600, 1400, 4096, 5000]) {
          const n = contextWindowFor(chars, out);
          sizes.add(n);
          if (n < 32768) assert.ok(n >= Math.ceil(chars / 3) + out, `num_ctx ${n} too small for ${chars} chars + ${out}`);
        }
      }
      assert.deepStrictEqual([...sizes].sort((a, b) => a - b), [8192, 16384, 32768]);
      console.log('  ✓ T8 num_ctx uses three steps only');
      passed++;
    }
  } finally {
    global.fetch = origFetch;
  }

  console.log(`\n${passed}/8 passed`);
}

runTests().catch((err) => {
  console.error('❌ Ollama provider test failed:', err);
  process.exit(1);
});
