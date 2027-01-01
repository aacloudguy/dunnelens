const { BgeEmbeddingProvider, warmup, EMBEDDING_DIM } = require('./bgeEmbeddingProvider');
const LocalEmbeddingProvider = require('./localEmbeddingProvider');
const CloudEmbeddingProvider = require('./cloudEmbeddingProvider');
const semanticChunkRepository = require('../../../repositories/semanticChunkRepository');

class EmbeddingService {
  constructor() {
    this.bgeProvider = new BgeEmbeddingProvider();
    this.legacyProvider = new LocalEmbeddingProvider();
    this.cloudProvider = new CloudEmbeddingProvider();

    // Default to BGE-M3 1024d
    this.activeProvider = this.bgeProvider;
    this.localProvider = this.bgeProvider;
    this.embeddingCache = new Map();
    this.EMBEDDING_DIM = EMBEDDING_DIM;
  }

  setProvider(type) {
    if (type === 'cloud' && process.env.GEMINI_API_KEY) {
      this.activeProvider = this.cloudProvider;
    } else if (type === 'legacy' || type === 'deterministic') {
      this.activeProvider = this.legacyProvider;
    } else {
      this.activeProvider = this.bgeProvider;
    }
  }

  getDimension() {
    return this.activeProvider.getDimension();
  }

  getProviderName() {
    return this.activeProvider.getName();
  }

  async warmup() {
    return this.bgeProvider.warmup();
  }

  async embedText(text, options = {}) {
    return this.activeProvider.embedText(text, options);
  }

  /**
   * Many texts in one sidecar request (the client splits it into batches of
   * EMBED_BATCH_SIZE). Same vectors as embedText per text, in order; an empty
   * or non-string text gets embedText's zero vector without being sent.
   * One request for a chapter's sentences took 0.28 s where one request per
   * sentence took 4.8 s (15 sentences, M1).
   */
  async embedTexts(texts, options = {}) {
    if (!Array.isArray(texts) || texts.length === 0) return [];
    const results = new Array(texts.length);
    const sendIdx = [];
    const send = [];
    texts.forEach((text, i) => {
      if (!text || typeof text !== 'string') {
        results[i] = new Array(this.getDimension()).fill(0);
      } else {
        sendIdx.push(i);
        send.push(text);
      }
    });
    if (send.length > 0) {
      const vectors = await this.activeProvider.embedBatch(send, options);
      if (!Array.isArray(vectors) || vectors.length !== send.length) {
        throw new Error(`embedTexts: expected ${send.length} vectors, got ${Array.isArray(vectors) ? vectors.length : typeof vectors}`);
      }
      sendIdx.forEach((idx, j) => { results[idx] = vectors[j]; });
    }
    return results;
  }

  async embedChunk(chunk) {
    if (!chunk) return null;

    const currentDim = this.getDimension();

    if (chunk.contentHash && this.embeddingCache.has(chunk.contentHash)) {
      const cached = this.embeddingCache.get(chunk.contentHash);
      if (cached && Array.isArray(cached) && cached.length === currentDim) {
        return cached;
      }
    }

    if (chunk.contentHash) {
      const existing = semanticChunkRepository.findByHash(chunk.contentHash);
      if (existing && existing.embedding && Array.isArray(existing.embedding) && existing.embedding.length === currentDim) {
        this.embeddingCache.set(chunk.contentHash, existing.embedding);
        return existing.embedding;
      }
    }

    const textToEmbed = chunk.sectionHeading
      ? '[' + chunk.sectionHeading + '] ' + chunk.textContent
      : chunk.textContent;

    const vector = await this.activeProvider.embedText(textToEmbed);

    if (chunk.contentHash && vector) {
      this.embeddingCache.set(chunk.contentHash, vector);
    }

    return vector;
  }

  async embedChunks(chunks, options = {}) {
    if (!Array.isArray(chunks)) return [];
    if (chunks.length === 0) return [];

    const currentDim = this.activeProvider.getDimension();
    const results = new Array(chunks.length);
    const uncachedIndices = [];
    const uncachedTexts = [];

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      let cachedVector = null;

      if (chunk.contentHash && this.embeddingCache.has(chunk.contentHash)) {
        const cached = this.embeddingCache.get(chunk.contentHash);
        if (cached && Array.isArray(cached) && cached.length === currentDim) {
          cachedVector = cached;
        }
      }

      if (!cachedVector && chunk.contentHash) {
        const existing = semanticChunkRepository.findByHash(chunk.contentHash);
        if (existing && existing.embedding && Array.isArray(existing.embedding) && existing.embedding.length === currentDim) {
          this.embeddingCache.set(chunk.contentHash, existing.embedding);
          cachedVector = existing.embedding;
        }
      }

      if (cachedVector) {
        results[i] = cachedVector;
      } else {
        const textToEmbed = chunk.sectionHeading
          ? '[' + chunk.sectionHeading + '] ' + chunk.textContent
          : chunk.textContent;
        uncachedIndices.push(i);
        uncachedTexts.push(textToEmbed);
      }
    }

    if (uncachedTexts.length > 0) {
      const vectors = await this.activeProvider.embedBatch(uncachedTexts, options);
      for (let j = 0; j < uncachedIndices.length; j++) {
        const originalIdx = uncachedIndices[j];
        const vector = Array.isArray(vectors) ? vectors[j] : null;
        results[originalIdx] = vector;

        const chunk = chunks[originalIdx];
        if (chunk.contentHash && vector) {
          this.embeddingCache.set(chunk.contentHash, vector);
        }
      }
    }

    return chunks.map((chunk, i) => ({
      ...chunk,
      embedding: results[i],
    }));
  }

  cosineSimilarity(vecA, vecB) {
    return this.activeProvider.cosineSimilarity(vecA, vecB);
  }
}

const serviceInstance = new EmbeddingService();
serviceInstance.warmup = () => serviceInstance.bgeProvider.warmup();
serviceInstance.EMBEDDING_DIM = EMBEDDING_DIM;

module.exports = serviceInstance;
