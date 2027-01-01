/**
 * backend/services/ai/embedClient.js
 */

'use strict';

const config = require('../../config');
const turnstile = require('./turnstile');
const { resolveBaseUrl, waitForReady, warmModel, checkModelReady, sidecarWaitBudgetMs } = require('./sidecarBase');

const DEFAULT_BATCH_SIZE = process.env.EMBED_BATCH_SIZE ? parseInt(process.env.EMBED_BATCH_SIZE, 10) : 16;
const WARMING_RETRY_INTERVALS_MS = [
  2000, 4000, 8000, 10000, 15000, 20000, 20000, 20000, 20000, 20000, 20000, 20000,
  20000, 20000, 20000, 20000, 20000, 20000
];
// How long one embedBatch call waits for a model that the sidecar reports as
// LOADING. A cold load has taken 11-15 min from the external disk.
const WARMUP_MAX_WAIT_MS = process.env.EMBED_WARMUP_MAX_WAIT_MS
  ? parseInt(process.env.EMBED_WARMUP_MAX_WAIT_MS, 10)
  : 30 * 60 * 1000;
// While the sidecar answers SIDECAR_BUSY (its device lock taken by other
// work), a batch is retried for `options.busyMaxWaitMs`. The default 0 keeps
// the old fail-fast behaviour for callers that have a fallback (provenance,
// retrieval); import indexing opts in (semanticIndex.INDEX_BUSY_MAX_WAIT_MS),
// because a failed index batch used to fail the whole import.
const DEFAULT_BUSY_MAX_WAIT_MS = 0;
const BUSY_RETRY_DELAY_MS = 2000;

async function embedBatch(texts, options = {}) {
  if (!Array.isArray(texts) || texts.length === 0) {
    return Object.assign([], {
      status: 'success',
      embeddings: [],
      model: 'bge-m3-python-fp32',
      dims: 1024,
    });
  }

  const baseUrl = typeof options === 'string' ? options : options?.baseUrl;
  const targetUrl = resolveBaseUrl(baseUrl);
  const timeoutMs = (typeof options === 'object' && options?.timeoutMs)
    ? options.timeoutMs
    : (config.PYTHON_SIDECAR_TIMEOUT_MS || 90000);
  const retryIntervals = (typeof options === 'object' && options?.retryIntervals)
    ? options.retryIntervals
    : WARMING_RETRY_INTERVALS_MS;
  const maxRetries = (typeof options === 'object' && options?.maxWarmingRetries !== undefined)
    ? options.maxWarmingRetries
    : retryIntervals.length;
  const batchSize = (typeof options === 'object' && options?.batchSize)
    ? options.batchSize
    : DEFAULT_BATCH_SIZE;

  const warmupMaxWaitMs = (typeof options === 'object' && options?.warmupMaxWaitMs)
    ? options.warmupMaxWaitMs
    : WARMUP_MAX_WAIT_MS;
  let warmupDeadline = null;
  let loggedWarming = false;
  const busyMaxWaitMs = (typeof options === 'object' && options?.busyMaxWaitMs !== undefined)
    ? options.busyMaxWaitMs
    : DEFAULT_BUSY_MAX_WAIT_MS;

  const allEmbeddings = [];
  let lastModel = 'bge-m3-python-fp32';
  let lastDims = 1024;

  const readyWaitMs = (typeof options === 'object' && options?.timeoutMs) ? options.timeoutMs : 90000;
  const isReady = (readyWaitMs !== 90000)
    ? await waitForReady(targetUrl, readyWaitMs)
    : await waitForReady(targetUrl, 90000);

  if (!isReady) {
    const unavailableErr = new Error(
      `Python sidecar is not available at ${targetUrl}: server not ready within ${readyWaitMs}ms`
    );
    unavailableErr.code = 'EMBED_MODEL_UNAVAILABLE';
    throw unavailableErr;
  }

  // Proactively warm embed model if unloaded/idle, respecting backpressure
  try {
    const embedStatus = await checkModelReady('embed', targetUrl, 2000);
    if (embedStatus.state === 'LOADED' && embedStatus.in_flight >= 4) {
      await new Promise((r) => setTimeout(r, 400 + Math.random() * 400));
      await checkModelReady('embed', targetUrl, 2000);
    } else if (!embedStatus.ready && embedStatus.state !== 'DOWN') {
      await warmModel('embed', targetUrl, { timeoutMs });
    }
  } catch (_warmErr) {
    // Non-blocking: batch fetch loop handles on-demand loading or retry
  }

  const totalBatches = Math.ceil(texts.length / batchSize);
  const embedStartTime = Date.now();
  if (totalBatches > 1) {
    console.log(
      `[Embed] Starting embedding for ${texts.length} chunks across ${totalBatches} batches (batchSize=${batchSize})...`
    );
  }

  for (let i = 0; i < texts.length; i += batchSize) {
    const chunkTexts = texts.slice(i, i + batchSize);
    const batchIndex = Math.floor(i / batchSize) + 1;
    const batchT0 = Date.now();
    let attempt = 0;
    let busyDeadline = null;

    while (true) {
      let res;
      try {
        res = await turnstile.forReading(() => fetch(`${targetUrl}/v1/embed/batch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ texts: chunkTexts, max_wait_ms: sidecarWaitBudgetMs(timeoutMs) }),
          signal: AbortSignal.timeout(timeoutMs),
        }));
      } catch (err) {
        const isReset =
          err?.code === 'ECONNRESET' ||
          err?.cause?.code === 'ECONNRESET' ||
          (typeof err?.message === 'string' && err.message.includes('ECONNRESET')) ||
          (typeof err?.cause?.message === 'string' && err.cause.message.includes('ECONNRESET'));

        if (isReset && attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, retryIntervals[attempt]));
          attempt++;
          continue;
        }

        const unavailableErr = new Error(
          'Embedding model via the Python sidecar is unavailable. Please ensure the sidecar is running.'
        );
        unavailableErr.code = 'EMBED_MODEL_UNAVAILABLE';
        unavailableErr.cause = err;
        throw unavailableErr;
      }

      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.embeddings)) {
          for (let k = 0; k < data.embeddings.length; k++) {
            allEmbeddings.push(data.embeddings[k]);
          }
        }
        if (data.model) lastModel = data.model;
        if (data.dims) lastDims = data.dims;

        if (totalBatches > 1) {
          const batchSec = (Date.now() - batchT0) / 1000;
          const elapsedSec = (Date.now() - embedStartTime) / 1000;
          const avgSec = elapsedSec / batchIndex;
          const remaining = totalBatches - batchIndex;
          const etaSec = Math.round(avgSec * remaining);
          console.log(
            `[Embed] Batch ${batchIndex}/${totalBatches} complete (${chunkTexts.length} chunks in ${batchSec.toFixed(2)}s) | Elapsed: ${elapsedSec.toFixed(1)}s | ETA: ${etaSec}s`
          );
          require('../ingestion/importProgress').note(`Indexing: batch ${batchIndex} of ${totalBatches}`);
        }
        break;
      }


      if (res.status === 503) {
        let isWarming = true;
        let bodyCode = null;
        try {
          const body = await res.json();
          bodyCode = body.code;
          if (body.code !== undefined && body.code !== 'EMBED_MODEL_WARMING' && body.code !== 'MODEL_WARMING') {
            isWarming = false;
          }
        } catch (_) { }
        if (bodyCode === 'SIDECAR_BUSY') {
          if (busyDeadline === null) busyDeadline = Date.now() + busyMaxWaitMs;
          if (Date.now() < busyDeadline) {
            console.log(`[Embed] Sidecar busy; retrying batch ${batchIndex}/${totalBatches}.`);
            await new Promise((r) => setTimeout(r, BUSY_RETRY_DELAY_MS));
            continue;
          }
          const err = new Error('Embedding skipped: sidecar device stayed busy');
          err.code = 'EMBED_SIDECAR_BUSY';
          throw err;
        }
        if (isWarming) {
          if (attempt >= maxRetries) {
            const err = new Error('Embedding model is still warming up');
            err.code = 'EMBED_MODEL_WARMING';
            throw err;
          }
          attempt++;

          // Trigger warming in case model was in UNLOADED state
          warmModel('embed', targetUrl, { fireAndForget: true }).catch(() => {});

          // Wait for the embed model to finish loading before retrying this batch.
          // A cold BGE-M3 load can take 10+ minutes (torch imports slowly from a
          // USB disk), so while the sidecar reports LOADING we keep waiting, up
          // to warmupMaxWaitMs, without spending the retry budget. Any other
          // state (DOWN, UNLOADED, unknown) does spend it.
          if (warmupDeadline === null) warmupDeadline = Date.now() + warmupMaxWaitMs;
          let modelReady = false;
          let poll = 0;

          while (Date.now() < warmupDeadline) {
            const delay = retryIntervals.length
              ? retryIntervals[Math.min(poll, retryIntervals.length - 1)]
              : 2000;
            poll++;
            await new Promise((r) => setTimeout(r, delay));

            const status = await checkModelReady('embed', targetUrl, 5000);
            if (status.state === 'LOADED') {
              modelReady = true;
              break;
            }
            if (status.state === 'LOADING') {
              if (!loggedWarming) {
                loggedWarming = true;
                console.log('[Embed] BGE-M3 is still loading in the sidecar; waiting for it before embedding.');
              }
              require('../ingestion/importProgress').note('Loading the search model');
              continue;
            }
            if (status.state === 'UNLOADED') {
              warmModel('embed', targetUrl, { fireAndForget: true }).catch(() => {});
            }
            if (attempt >= maxRetries) break;
            attempt++;
          }

          if (modelReady || (attempt < maxRetries && Date.now() < warmupDeadline)) {
            continue; // Retry this specific batch now that model is ready
          }

          const err = new Error('Embedding model is still warming up');
          err.code = 'EMBED_MODEL_WARMING';
          throw err;
        } else {
          console.error(`[embedClient] 503 but not warming! code=${bodyCode}`);
          const err = new Error('Embedding computation failed in sidecar');
          err.code = 'EMBED_PROCESSING_FAILED';
          err.sidecarCode = bodyCode;
          throw err;
        }
      }

      if (res.status >= 500) {
        console.error(`[embedClient] 500+ error: status=${res.status}`);
        const err = new Error('Embedding computation failed in sidecar');
        err.code = 'EMBED_PROCESSING_FAILED';
        throw err;
      }

      const err = new Error(`Embedding computation failed with status ${res.status}`);
      err.code = 'EMBED_PROCESSING_FAILED';
      throw err;
    }
  }

  return Object.assign([...allEmbeddings], {
    status: 'success',
    embeddings: allEmbeddings,
    model: lastModel,
    dims: lastDims,
  });
}

module.exports = {
  embedBatch,
  WARMING_RETRY_INTERVALS_MS,
};
