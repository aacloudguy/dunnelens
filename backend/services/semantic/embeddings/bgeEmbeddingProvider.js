const EmbeddingProvider = require('./embeddingProvider');
const embedClient = require('../../ai/embedClient');

const EMBEDDING_DIM = 1024;
async function embed(texts, options = {}) {
  const isSingle = typeof texts === 'string';
  const input = isSingle ? [texts] : (Array.isArray(texts) ? texts : [String(texts)]);
  
  // BGE-M3 runs in the Python sidecar only (pinned, hash-verified weights).
  const res = await embedClient.embedBatch(input, options);
  if (isSingle) {
    const single = res.embeddings[0];
    single.dims = EMBEDDING_DIM;
    return single;
  }
  const list = res.embeddings;
  list.dims = [list.length, EMBEDDING_DIM];
  return list;
}

async function warmup() {
  {
    const elapsed = require('../../ai/turnstile').stopwatch();
    while (elapsed() < 300000) {
      try {
        await embedClient.embedBatch(['warmup'], { timeoutMs: 300000 });
        return true;
      } catch (err) {
        const msg = err?.message || String(err || '');
        const causeMsg = err?.cause?.message || '';
        const code = err?.code || err?.cause?.code || '';
        const isTransient =
          code === 'EMBED_MODEL_WARMING' ||
          code === 'EMBED_MODEL_UNAVAILABLE' ||
          code === 'ECONNREFUSED' ||
          code === 'ECONNRESET' ||
          msg.includes('warming up') ||
          msg.includes('not available') ||
          msg.includes('fetch failed') ||
          causeMsg.includes('ECONNREFUSED');

        if (isTransient) {
          await new Promise((r) => setTimeout(r, 1000));
        } else {
          throw err;
        }
      }
    }
    console.warn('[Boot] Background BGE-M3 warmup exceeded 5m, proceeding lazily.');
    return false;
  }
}

class BgeEmbeddingProvider extends EmbeddingProvider {
  constructor() {
    super();
    this.dimension = EMBEDDING_DIM;
  }

  getName() {
    return 'BGE-M3 (1024d, Python sidecar)';
  }

  getDimension() {
    return this.dimension;
  }

  async embedText(text, options = {}) {
    if (!text || typeof text !== 'string') return new Array(this.dimension).fill(0);
    const result = await embed(text, options);
    return result;
  }

  async embedBatch(texts, options = {}) {
    if (!Array.isArray(texts) || texts.length === 0) return [];
    return embed(texts, options);
  }

  async warmup() {
    return warmup();
  }
}

const defaultProviderInstance = new BgeEmbeddingProvider();

module.exports = {
  BgeEmbeddingProvider,
  bgeProvider: defaultProviderInstance,
  bgeEmbeddingProvider: defaultProviderInstance,
  embed,
  warmup,
  EMBEDDING_DIM,
  getName: () => defaultProviderInstance.getName(),
  getDimension: () => defaultProviderInstance.getDimension(),
  embedText: (text, opt) => defaultProviderInstance.embedText(text, opt),
  embedBatch: (texts, opt) => defaultProviderInstance.embedBatch(texts, opt),
  cosineSimilarity: (a, b) => defaultProviderInstance.cosineSimilarity(a, b),
};
