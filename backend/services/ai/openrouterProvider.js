const AIProvider = require('./aiProvider');
const config = require('../../config');
const { buildPrompts } = require('./promptShape');

/**
 * Server-Side OpenRouter Provider for DunneLens
 * Integrates OpenRouter's OpenAI-compatible completions API using native fetch.
 * Default model: deepseek/deepseek-v4-flash
 */
const LONG_ANSWER_TIMES = 4;

class OpenRouterProvider extends AIProvider {
  constructor(options = {}) {
    super();
    this.providerType = 'cloud';
    this.model = options.model || config.OPENROUTER_MODEL;
    this.apiKey = options.apiKey || config.OPENROUTER_API_KEY;
    this.timeoutMs = options.timeoutMs || config.OPENROUTER_TIMEOUT_MS;
  }

  getName() {
    return 'openrouter';
  }

  isAvailable() {
    return Boolean(this.apiKey);
  }

  async checkHealth() {
    if (!this.apiKey) {
      return {
        available: false,
        provider: this.getName(),
        providerType: this.providerType,
        model: this.model,
        message: 'OPENROUTER_API_KEY is not configured in server environment.',
      };
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);

      const res = await fetch('https://openrouter.ai/api/v1/models', {
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
        },
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (!res.ok) {
        return {
          available: false,
          provider: this.getName(),
          providerType: this.providerType,
          model: this.model,
          message: `OpenRouter returned HTTP status ${res.status}`,
        };
      }

      return {
        available: true,
        provider: this.getName(),
        providerType: this.providerType,
        model: this.model,
        message: `OpenRouter Cloud API configured and ready with model '${this.model}'.`,
      };
    } catch (err) {
      return {
        available: true, // Key is configured; network/timeout on check does not prevent attempts
        provider: this.getName(),
        providerType: this.providerType,
        model: this.model,
        message: `OpenRouter key configured (${err.message}).`,
      };
    }
  }

  async summarize({ text, title = '', options = {} }) {
    if (!this.apiKey) {
      throw new Error(
        'OpenRouter API key is not configured. Please configure OPENROUTER_API_KEY in the server environment.'
      );
    }

    if (!text || text.trim() === '') {
      throw new Error('No readable text provided for summarization.');
    }

    const modelToUse = options.model || this.model;
    const startTime = Date.now();

    const { systemPrompt, userPrompt } = buildPrompts(text, title, options);

    const controller = new AbortController();
    // options.longAnswer: a whole chapter takes a model longer to write than a short answer.
    const limitMs = options.longAnswer === true ? this.timeoutMs * LONG_ANSWER_TIMES : this.timeoutMs;
    const timeout = setTimeout(() => controller.abort(), limitMs);

    try {
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          'X-OpenRouter-Title': 'DunneLens',
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: modelToUse,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: options.temperature ?? 0.7,
          max_tokens: options.maxTokens ?? 4096,
          ...(options.reasoning ? { reasoning: options.reasoning } : {}),
          // Ask for the call's cost in usage.cost, for the cost ledger (llm_usage).
          usage: { include: true },
        }),
      });

      clearTimeout(timeout);

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        const httpErr = new Error(`OpenRouter ${response.status}: ${errText}`);
        httpErr.status = response.status;
        throw httpErr;
      }

      const data = await response.json();
      const choice = data.choices && data.choices[0];
      const summaryText = choice?.message?.content ? choice.message.content.trim() : '';

      if (!summaryText) {
        throw new Error('OpenRouter model returned an empty response.');
      }

      const durationMs = Date.now() - startTime;

      return {
        summary: summaryText,
        provider: this.getName(),
        model: data.model || modelToUse,
        finish_reason: choice?.finish_reason || 'stop',
        usage: data.usage,
        durationMs,
      };
    } catch (err) {
      clearTimeout(timeout);
      if (err.name === 'AbortError') {
        throw new Error(`OpenRouter request timed out after ${limitMs}ms`);
      }
      const wrapped = new Error(`OpenRouter summarization failed: ${err.message}`);
      // callOpenRouterWithBackoff retries on 429 and 5xx; it needs the status.
      if (err.status) wrapped.status = err.status;
      throw wrapped;
    }
  }
}

/**
   * Calls `fn` with exponential backoff + jitter on retryable HTTP
   * errors (429, 5xx). Non-retryable errors propagate immediately.
   *
   * Wait times: base * 2^attempt + random(0, 500) ms.
   * Default: 3 attempts (initial + 2 retries).
   *
   * Phase 5.7.2 Session 3b-1.
   *
   * @param {() => Promise<any>} fn
   * @param {number} [maxAttempts=3]
   * @returns {Promise<any>}
   */
  async function callOpenRouterWithBackoff(fn, maxAttempts = 3) {
    const config = require('../../config');
    const baseMs = config.SYNTHESIS_BACKOFF_BASE_MS || 2000;
    let lastErr;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastErr = err;
        const status = err?.status || err?.response?.status;
        const retryable = status === 429 || (status >= 500 && status < 600);
        if (!retryable || attempt === maxAttempts - 1) throw err;
        const waitMs = baseMs * Math.pow(2, attempt) + Math.random() * 500;
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
    throw lastErr;
  }

module.exports = OpenRouterProvider;
module.exports.callOpenRouterWithBackoff = callOpenRouterWithBackoff;

