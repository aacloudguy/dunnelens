const os = require('os');
const OllamaProvider = require('./ollamaProvider');
const GeminiProvider = require('./geminiProvider');
const OpenRouterProvider = require('./openrouterProvider');
const aiNormalizer = require('./aiNormalizer');
const chapterRepository = require('../../repositories/chapterRepository');
const jobRepository = require('../../repositories/jobRepository');
const config = require('../../config');
const { ModelCallQueue } = require('./modelCallQueue');
const sidecarBase = require('./sidecarBase');
const modelActivity = require('./modelActivity');
const turnstile = require('./turnstile');

/** Whether a URL points at this computer: loopback, its name, or one of its own addresses. */
function isThisComputer(url) {
  let host;
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return false;
  }
  const name = os.hostname().toLowerCase();
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0' || host.startsWith('127.')) return true;
  if (host === name || host === `${name}.local` || `${host}.local` === name) return true;
  return Object.values(os.networkInterfaces()).flat().some((a) => a && a.address.toLowerCase() === host);
}

class AIService {
  constructor() {
    this.providers = new Map();
    // Whether the local model may be in graphics memory. True until the first unload: it can
    // still be loaded from an earlier run of the app.
    this._localModelLoaded = true;
    // Whether the reranker may have been left in graphics memory by withoutModelCalls().
    this._rerankerLoaded = false;
    // Every request to a local model waits its turn here (see modelCallQueue.js).
    this.localCalls = new ModelCallQueue(() => this.localCallLimit());
    this.registerProvider(new OllamaProvider());
    this.registerProvider(new GeminiProvider());
    this.registerProvider(new OpenRouterProvider());

    // The provider that "cloud" resolves to.
    // Priority: config.AI_PROVIDER if it's a cloud provider,
    //           else 'openrouter', else 'gemini'.
    this.activeCloudProvider = (() => {
      const preferred = config.AI_PROVIDER;
      const preferredProvider = this.providers.get(preferred);
      if (preferredProvider && preferredProvider.providerType === 'cloud') {
        return preferred;
      }
      if (this.providers.has('openrouter')) return 'openrouter';
      if (this.providers.has('gemini')) return 'gemini';
      return null;
    })();

    // Resolve the active provider based on config.AI_PROVIDER.
    const rawConfig = String(config.AI_PROVIDER || '').toLowerCase();
    if (rawConfig.includes('ollama') || rawConfig === 'local') {
      this.activeProviderName = 'ollama';
    } else if (rawConfig.includes('openrouter')) {
      this.activeProviderName = 'openrouter';
    } else if (rawConfig.includes('gemini')) {
      this.activeProviderName = 'gemini';
    } else {
      this.activeProviderName = this.activeCloudProvider || 'ollama';
    }
  }

  registerProvider(provider) {
    // Every language-model call goes through summarize(). Mark it on the import
    // progress, so a long wait for a slow model reads as "waiting for the
    // language model", not as a hung import (UI standard §13), record it in
    // the cost ledger, and list it for the indicator on every page (modelActivity).
    if (typeof provider.summarize === 'function' && !provider.__progressWrapped) {
      const original = provider.summarize.bind(provider);
      const importProgress = require('../ingestion/importProgress');
      const usageContext = require('./usageContext');
      provider.summarize = async (...args) => {
        const run = importProgress.modelCallStarted(provider.timeoutMs);
        const activityId = modelActivity.callAsked(this.describeWhere(provider));
        let sent = false;
        let answered = false;
        const send = async (signal) => {
          sent = true;
          importProgress.modelCallSent(run);
          modelActivity.callSent(activityId);
          if (provider.providerType === 'local') {
            await this._unloadReranker();
            this._localModelLoaded = true;
          }
          const t0 = Date.now(); // from when the request is sent: time in the queue is not latency
          const [request, ...rest] = args;
          const result = await (signal
            ? original({ ...request, options: { ...request.options, signal } }, ...rest)
            : original(...args));
          // The cost ledger (llm_usage): which book and stage come from usageContext.
          usageContext.record(provider, result, Date.now() - t0);
          return result;
        };
        try {
          // A local model's computer may be shared: turnstile waits for a turn there first.
          const result = await (provider.providerType === 'local'
            ? this.localCalls.run(() => turnstile.forModel(send))
            : send());
          answered = true;
          return result;
        } finally {
          importProgress.modelCallFinished(sent, run);
          modelActivity.callEnded(activityId, answered);
        }
      };
      provider.__progressWrapped = true;
    }
    this.providers.set(provider.getName(), provider);
  }

  /** Where a provider's model runs, for the indicator: a company, another computer, or this one. */
  describeWhere(provider) {
    if (provider.providerType !== 'local') {
      const names = { openrouter: 'OpenRouter', gemini: 'Gemini' };
      return { remote: true, name: names[provider.getName()] || provider.getName() };
    }
    if (isThisComputer(provider.baseUrl)) return { remote: false, name: null };
    try {
      return { remote: true, name: new URL(provider.baseUrl).hostname };
    } catch {
      return { remote: true, name: null };
    }
  }

  getActiveProvider() {
    let provider = this.providers.get(this.activeProviderName);
    if (!provider) {
      this.activeProviderName = this.activeCloudProvider || 'ollama';
      provider =
        this.providers.get(this.activeProviderName) ||
        this.providers.get('ollama');
    }
    return provider;
  }

  /**
   * Outer timeout for callers that race a provider call against a timer
   * (synopsis, editorial answers, bibliographic extraction). It follows the
   * active provider's own `timeoutMs` (user setting, e.g. 180 s for a slow
   * local model) plus a grace period, so the provider's own abort fires first
   * with its clearer message. Before this, those callers used a fixed 25 s and
   * every synopsis on a slow local model fell back to semantic compression.
   */
  getCallTimeoutMs(fallbackMs = 25000) {
    const provider = this.getActiveProvider();
    const ms = Number(provider && provider.timeoutMs);
    return Number.isFinite(ms) && ms > 0 ? ms + 5000 : fallbackMs;
  }

  /**
   * How many requests a local server (Ollama, LM Studio) gets at once, of every kind. It
   * usually answers one at a time: a second request waits in its queue and that wait counts
   * against the time limit, so chapters timed out behind each other (12 GB card, 2026-12-09).
   * LOCAL_LLM_CONCURRENCY raises it for a server set up for parallel requests (e.g.
   * OLLAMA_NUM_PARALLEL).
   */
  localCallLimit() {
    return Math.max(1, parseInt(process.env.LOCAL_LLM_CONCURRENCY, 10) || 1);
  }

  usesLocalModel() {
    const provider = this.getActiveProvider();
    return Boolean(provider && provider.providerType === 'local');
  }

  /**
   * Whether the language model and the reading models (sidecar) run on the same computer, and so
   * share its graphics memory. With both at work on a 12 GB card, each pushed the other's memory
   * out and source checks ran past their time limits (12 GB card, 2026-12-10), so they take turns: see
   * withoutModelCalls(), editorialService.synthesizeNextChapters() and provenanceResolver.
   */
  sharesGraphicsCard() {
    return this.usesLocalModel() && isThisComputer(this.getActiveProvider().baseUrl);
  }

  /** The provider for local models and whether its model runs on this computer (turnstile.js). */
  localModel() {
    const provider = this.providers.get('ollama');
    return { provider, isHere: isThisComputer(provider.baseUrl) };
  }

  /**
   * Runs work that uses only the reading models. On a shared graphics card it takes a turn in
   * the local model's queue, so no answer is being written meanwhile (with
   * LOCAL_LLM_CONCURRENCY above 1 others may be), and the language model is unloaded first if it
   * was used since the last such turn. The next model call unloads the reranker in return.
   * Must not call the language model itself.
   */
  async withoutModelCalls(fn) {
    if (!this.sharesGraphicsCard()) return fn();
    return this.localCalls.run(async () => {
      if (this._localModelLoaded) {
        this._localModelLoaded = false;
        const provider = this.getActiveProvider();
        if (typeof provider.unload === 'function') await provider.unload();
      }
      this._rerankerLoaded = true;
      return fn();
    });
  }

  /**
   * Takes the reranker off a shared graphics card before the language model answers. After a
   * source check the sidecar held 3.9 GB, so a third of gemma4:12b went to system RAM and it
   * wrote 6 tokens a second; without the reranker, 107 (12 GB card, 2026-12-10). The search model
   * stays, so searches stay quick. Best effort: the answer is asked for either way.
   */
  async _unloadReranker() {
    if (!this._rerankerLoaded) return;
    this._rerankerLoaded = false;
    const { ok, status, error } = await sidecarBase.unloadModel('reranker');
    if (ok) return;
    this._rerankerLoaded = status === 409; // in use, for example by a search: try at the next call
    console.warn(`[AIService] Could not unload the reranker: ${error || `HTTP ${status}`}`);
  }

  /** How many chapters may be written at once. Cloud providers answer in parallel. */
  synthesisConcurrency() {
    if (this.usesLocalModel()) return this.localCallLimit();
    return config.OPENROUTER_CONCURRENCY || 2;
  }

  setActiveProvider(name) {
    const resolvedName = this.resolveModeToProvider(name);
    if (!this.providers.has(resolvedName)) {
      throw new Error(`Cannot switch to unknown provider: ${resolvedName}`);
    }
    this.activeProviderName = resolvedName;
  }

  setProcessingMode(mode) {
    const providerName = this.resolveModeToProvider(mode);
    this.setActiveProvider(providerName);
    const provider = this.providers.get(providerName);
    const activeMode = provider
      ? provider.providerType
      : providerName === 'ollama'
        ? 'local'
        : 'cloud';
    return {
      activeMode,
      activeProvider: this.activeProviderName,
    };
  }

  resolveModeToProvider(modeOrProvider) {
    if (!modeOrProvider) return this.activeProviderName;
    const lower = String(modeOrProvider).toLowerCase().trim();

    // Local-only aliases
    if (lower === 'local' || lower === 'local ai' || lower.includes('ollama')) {
      return 'ollama';
    }

    // Generic cloud — resolves to the configured cloud provider
    if (lower === 'cloud' || lower === 'cloud ai') {
      return this.activeCloudProvider || this.activeProviderName;
    }

    // Explicit provider name (openrouter, gemini, etc.)
    if (this.providers.has(lower)) return lower;

    return this.activeProviderName;
  }

  async getStatus() {
    const results = {};
    for (const [name, provider] of this.providers.entries()) {
      const health = await provider.checkHealth().catch((err) => ({
        available: false,
        provider: name,
        message: err.message,
      }));
      results[name] = {
        ...health,
        providerType: provider.providerType || 'cloud',
      };
    }
    const currentProvider = this.providers.get(this.activeProviderName);
    const activeMode = currentProvider
      ? currentProvider.providerType
      : this.activeProviderName === 'ollama'
        ? 'local'
        : 'cloud';
    return {
      activeProvider: this.activeProviderName,
      activeMode,
      providers: results,
    };
  }

  /**
   * Summarizes a chapter, separates original content from generated representation,
   * normalizes output into canonical blocks, and tracks lifecycle via a ProcessingJob.
   */
  // Cost ledger: the call is charged to the chapter's book as 'summary'.
  async summarizeChapter(chapterId, options = {}) {
    const chapter = chapterRepository.getById(chapterId);
    if (!chapter) {
      throw new Error(`Chapter not found with ID: ${chapterId}`);
    }
    const usageContext = require('./usageContext');
    return usageContext.withBook(chapter.book_id, () => this._summarizeChapterUnmetered(chapter, options), 'summary');
  }

  async _summarizeChapterUnmetered(chapter, options = {}) {
    const chapterId = chapter.id;

    const requested = options.mode || options.provider || this.activeProviderName;
    const providerName = this.resolveModeToProvider(requested);
    const provider = this.providers.get(providerName);

    if (!provider) {
      throw new Error(
        `Requested AI Provider '${providerName}' is not registered. Available: ${[...this.providers.keys()].join(', ')}`
      );
    }

    const mode = providerName === 'ollama' ? 'local' : 'cloud';
    const startTime = Date.now();

    // 1. Create Processing Job
    const job = jobRepository.create({
      book_id: chapter.book_id,
      chapter_id: chapter.id,
      type: 'SUMMARIZE',
      status: 'PROCESSING',
      progress: 10,
    });

    try {
      // 2. Execute AI Provider Summarization
      const result = await provider.summarize({
        text: chapter.content,
        title: chapter.title,
        options,
      });

      const durationMs = result.durationMs || (Date.now() - startTime);

      // 3. Normalize AI output into canonical blocks (preventing raw markdown leakage)
      const canonicalBlocks = aiNormalizer.normalize(result.summary);

      // Token count estimates based on standard ~1.3 tokens/word heuristic
      const origWordCount =
        chapter.word_count ||
        (chapter.content ? chapter.content.split(/\s+/).length : 0);
      const summaryWordCount = result.summary
        ? result.summary.split(/\s+/).length
        : 0;
      const inputTokensEst = Math.round(origWordCount * 1.35);
      const outputTokensEst = Math.round(summaryWordCount * 1.35);

      // 4. Save as distinct representation (Never overwriting original immutable content!)
      const representation = chapterRepository.saveRepresentation({
        chapterId: chapter.id,
        bookId: chapter.book_id,
        type: 'SUMMARY',
        content: result.summary,
        metadata: {
          provider: result.provider || providerName,
          model:
            result.model ||
            (providerName === 'gemini' ? 'gemini-3.8-flash' : 'llama3'),
          mode,
          durationMs,
          jobId: job.id,
          generatedAt: new Date().toISOString(),
          originalWordCount: origWordCount,
          summaryWordCount,
          inputTokensEst,
          outputTokensEst,
          canonicalBlocks,
        },
      });

      // 5. Complete Job
      jobRepository.complete(job.id);

      return {
        representation,
        canonicalBlocks,
        mode,
        job: jobRepository.getById(job.id),
      };
    } catch (err) {
      // Record failure on job
      jobRepository.fail(job.id, err);
      // Explicit error preservation with context
      err.provider = providerName;
      err.mode = mode;
      throw err;
    }
  }

  /**
   * Standalone text summarization (supporting legacy /generate-summary and raw tests)
   */
  async summarizeText(text, title = '', options = {}) {
    const requested = options.mode || options.provider || this.activeProviderName;
    const providerName = this.resolveModeToProvider(requested);
    const provider = this.providers.get(providerName);
    if (!provider) {
      throw new Error(`Requested AI Provider '${providerName}' is not registered.`);
    }
    const result = await provider.summarize({ text, title, options });
    return result;
  }

  isAvailable() {
    const provider = this.getActiveProvider();
    if (!provider) return false;
    if (typeof provider.isAvailable === 'function') {
      return provider.isAvailable();
    }
    if (this.activeProviderName === 'gemini') {
      return !!process.env.GEMINI_API_KEY;
    }
    return true;
  }

  async generateText(prompt, options = {}) {
    const requested = options.mode || options.provider || this.activeProviderName;
    const providerName = this.resolveModeToProvider(requested);
    const provider = this.providers.get(providerName);
    if (!provider) {
      throw new Error(`Requested AI Provider '${providerName}' is not registered.`);
    }
    const call = () => provider.summarize({
      text: prompt,
      title: options.title || '',
      options: { ...options, isPrompt: true },
    });
    // options.usageStage names the pipeline stage in the cost ledger (llm_usage).
    const usageContext = require('./usageContext');
    const result = options.usageStage ? await usageContext.withStage(options.usageStage, call) : await call();
    return {
      text: result.summary,
      provider: result.provider || providerName,
      model: result.model,
      finish_reason: result.finish_reason || 'stop',
    };
  }
}

module.exports = new AIService();