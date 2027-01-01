const AIProvider = require('./aiProvider');
const config = require('../../config');
const { buildPrompts } = require('./promptShape');

class OllamaProvider extends AIProvider {
  constructor(options = {}) {
    super();
    this.providerType = 'local';
    this.baseUrl = options.baseUrl || config.OLLAMA_BASE_URL;
    this.model = options.model || config.OLLAMA_MODEL;
    this.timeoutMs = options.timeoutMs || config.OLLAMA_TIMEOUT_MS;
  }

  getName() {
    return 'ollama';
  }

  async checkHealth() {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);

      const res = await fetch(`${this.baseUrl}/api/tags`, {
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (!res.ok) {
        return {
          available: false,
          provider: this.getName(),
          model: this.model,
          message: `Ollama returned HTTP status ${res.status}`,
        };
      }

      const data = await res.json();
      const models = Array.isArray(data.models) ? data.models.map((m) => m.name) : [];
      const hasModel = models.some((m) => m.startsWith(this.model));

      return {
        available: true,
        provider: this.getName(),
        model: this.model,
        installedModels: models,
        modelReady: hasModel,
        message: hasModel
          ? `Ollama online with model '${this.model}' ready.`
          : `Ollama online, but model '${this.model}' is not in [${models.join(', ')}]. Run 'ollama pull ${this.model}' to download it.`,
      };
    } catch (err) {
      let friendlyMsg = err.message;
      if (err.name === 'AbortError') {
        friendlyMsg = `Connection to Ollama at ${this.baseUrl} timed out.`;
      } else if (err.code === 'ECONNREFUSED' || err.message.includes('fetch failed')) {
        friendlyMsg = `Could not connect to Ollama at ${this.baseUrl}. Ensure Ollama daemon is running ('ollama serve' or 'ollama run ${this.model}').`;
      }

      return {
        available: false,
        provider: this.getName(),
        model: this.model,
        message: friendlyMsg,
      };
    }
  }

  /**
   * One chat completion. Mirrors OpenRouterProvider.summarize(): the pipeline's own prompts
   * (options.isPrompt and friends) go through unchanged and untruncated, maxTokens and
   * temperature are honoured, `reasoning: { enabled: false }` turns thinking off, and the
   * finish reason is reported so aiRetryGuard can see truncation.
   *
   * options.longAnswer: the answer comes in pieces, and the time limit is for the wait between
   * them. A long chapter on a slow computer may take longer than the limit in all, and Node's
   * fetch gives up after 5 minutes without an answer whatever the limit is.
   */
  async summarize({ text, title = '', options = {} }) {
    const startTime = Date.now();
    const modelToUse = options.model || this.model;

    if (!text || typeof text !== 'string' || text.trim().length === 0) {
      throw new Error('No content provided for summarization.');
    }

    const { systemPrompt, userPrompt } = buildPrompts(text, title, options);
    const numPredict = options.maxTokens ?? 4096;
    const body = {
      model: modelToUse,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      stream: options.longAnswer === true,
      options: {
        num_predict: numPredict,
        temperature: options.temperature ?? 0.7,
        num_ctx: this._windowFor(systemPrompt.length + userPrompt.length, numPredict),
      },
    };
    if (options.reasoning && options.reasoning.enabled === false) {
      body.think = false;
    }

    const controller = new AbortController();
    let timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const goesOn = () => {
      clearTimeout(timeout);
      timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    };
    // options.signal: the owner of the model's computer stopped DunneLens (turnstile.js).
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;

    try {
      let response = await this._post(body, signal);

      // Models without a thinking mode reject the `think` field: ask once more without it.
      if (!response.ok && response.status === 400 && 'think' in body) {
        const errText = await response.text().catch(() => '');
        if (/think/i.test(errText)) {
          delete body.think;
          response = await this._post(body, signal);
        } else {
          throw new Error(`Ollama API error (HTTP 400): ${errText || response.statusText}`);
        }
      }

      if (!body.stream || !response.ok) clearTimeout(timeout);

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        const httpErr = new Error(`Ollama API error (HTTP ${response.status}): ${errText || response.statusText}`);
        httpErr.status = response.status;
        throw httpErr;
      }

      const result = body.stream ? await readPieces(response, goesOn) : await response.json();
      clearTimeout(timeout);
      const message = result.message || {};
      const outputText = stripInlineThinking(typeof message.content === 'string' ? message.content : '');

      if (!outputText) {
        const thinkingChars = typeof message.thinking === 'string' ? message.thinking.length : 0;
        throw new Error(
          `Ollama returned an empty response (done_reason=${result.done_reason || 'unknown'}, thinking=${thinkingChars} chars).`
        );
      }

      return {
        summary: outputText,
        model: result.model || modelToUse,
        provider: this.getName(),
        finish_reason: result.done_reason === 'length' ? 'length' : 'stop',
        usage: {
          prompt_tokens: result.prompt_eval_count,
          completion_tokens: result.eval_count,
        },
        durationMs: Date.now() - startTime,
        metadata: {
          totalDuration: result.total_duration,
          loadDuration: result.load_duration,
          promptEvalCount: result.prompt_eval_count,
          evalCount: result.eval_count,
        },
      };
    } catch (err) {
      clearTimeout(timeout);
      if (err.name === 'AbortError') {
        throw new Error(`Ollama summarization request timed out after ${this.timeoutMs / 1000}s.`);
      }
      if (err.code === 'ECONNREFUSED' || (err.message || '').includes('fetch failed')) {
        throw new Error(`Ollama is not reachable at ${this.baseUrl}. Please ensure Ollama is running ('ollama run ${this.model}') or verify your OLLAMA_BASE_URL configuration.`);
      }
      throw err;
    }
  }

  /**
   * Asks Ollama to take the model out of memory, so the reading models can use the graphics card.
   * Ollama lets a running answer finish first, and loads the model again at the next request.
   * @returns {Promise<boolean>} false when it could not (the caller carries on either way)
   */
  async unload() {
    try {
      const res = await fetch(`${this.baseUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ model: this.model, keep_alive: 0 }),
      });
      await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return true;
    } catch (err) {
      console.warn(`[Ollama] Could not unload ${this.model}: ${err.message}`);
      return false;
    }
  }

  /**
   * The context window for a call. Another size makes Ollama load the model again (6-7 s), so
   * the short questions about a chapter stay in the window the chapter was written in.
   */
  _windowFor(promptChars, numPredict) {
    const now = Date.now();
    const last = this._window && now - this._window.at < WINDOW_KEPT_MS ? Math.min(this._window.size, WINDOW_KEPT_MAX) : 0;
    const size = Math.max(contextWindowFor(promptChars, numPredict), last);
    this._window = { size, at: now };
    return size;
  }

  _post(body, signal) {
    return fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify(body),
    });
  }
}

const WINDOW_KEPT_MS = 5 * 60000; // Ollama's own keep_alive
const WINDOW_KEPT_MAX = 16384; // a rare larger one is not kept: it takes memory from every later call

/** A streamed answer (one JSON object per line) put together as the one object Ollama sends without streaming. */
async function readPieces(response, onPiece) {
  const decoder = new TextDecoder();
  let rest = '';
  let content = '';
  let thinking = '';
  let last = {};
  const take = (line) => {
    if (!line.trim()) return;
    const piece = JSON.parse(line);
    if (piece.error) throw new Error(`Ollama API error: ${piece.error}`);
    content += piece.message?.content || '';
    thinking += piece.message?.thinking || '';
    last = piece;
  };
  for await (const bytes of response.body) {
    onPiece();
    rest += decoder.decode(bytes, { stream: true });
    const lines = rest.split('\n');
    rest = lines.pop();
    lines.forEach(take);
  }
  take(rest + decoder.decode());
  // A server that does not stream sends one object, perhaps without `done`.
  if (last.done === false) throw new Error('Ollama stopped in the middle of its answer.');
  return { ...last, message: { content, thinking } };
}

/**
 * Ollama's default context is small and silently drops the start of a longer prompt, so size
 * it from the prompt: about 3 characters per token plus the output budget. Ollama reloads the
 * model whenever num_ctx changes (6-7 s for a 12B model on a 3080 Ti, measured 2026-12-09), so
 * the size is one of a few steps, 8192 doubling up to OLLAMA_NUM_CTX_MAX, not a 1024 multiple.
 */
function contextWindowFor(promptChars, numPredict) {
  const max = Math.max(8192, config.OLLAMA_NUM_CTX_MAX);
  const wanted = Math.ceil(promptChars / 3) + Math.max(0, numPredict);
  let size = 8192;
  while (size < wanted && size < max) size *= 2;
  return Math.min(max, size);
}

/** Some models put their reasoning inline as a leading <think>…</think> block. */
function stripInlineThinking(content) {
  return content.replace(/^\s*<think>[\s\S]*?<\/think>/i, '').trim();
}

module.exports = OllamaProvider;
module.exports.contextWindowFor = contextWindowFor;
