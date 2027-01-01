/**
 * How long compressing chapters will likely take, measured on THIS computer.
 *
 * Every call of editorialService.synthesizeNextChapters is one batch: the import's first
 * chapters, "Compress next N", and each batch of 10 inside "All remaining". A clean batch
 * (no failures, no Stop, one provider and model throughout) is recorded in the
 * compression_batches table with its wall-clock time. Timing whole batches rather than single
 * chapters captures parallelism: a local model on one GPU writes chapters one after another,
 * a cloud model side by side, and only the batch's own clock tells the two apart.
 *
 * The estimate is the median seconds per chapter over recent batches with the model synthesis
 * would use now, kept apart for single-chapter batches (no parallelism possible) and larger
 * ones. With no such batches there is no estimate (reason 'no_history'), never a made-up
 * figure (DunneCorp ui.md §13).
 */

const crypto = require('crypto');
const { getDatabase } = require('../../db/database');

const HISTORY_LIMIT = 30; // most recent batches per model and group
const CACHE_TTL_MS = 60_000;

let cache = new Map(); // `${provider}\u0000${model}` -> { at, value }

function median(values) {
  const v = values.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

function invalidate() {
  cache = new Map();
}

/**
 * Records one batch if it is a clean sample. `chapters` are the per-chapter outcomes:
 * { status: 'completed'|'failed'|'stopped'|'skipped', provider?, model? }.
 * @returns {boolean} whether a row was written
 */
function recordBatch({ bookId, requested, concurrency, wallMs, chapters }) {
  const list = Array.isArray(chapters) ? chapters : [];
  const completed = list.filter((c) => c && c.status === 'completed');
  if (completed.length === 0) return false;
  // A failure or a Stop cuts the batch short or pads it with waiting: not a fair sample.
  if (list.some((c) => c && (c.status === 'failed' || c.status === 'stopped'))) return false;
  const provider = completed[0].provider;
  const model = completed[0].model;
  if (!provider || !model) return false;
  if (completed.some((c) => c.provider !== provider || c.model !== model)) return false;
  const ms = Math.round(Number(wallMs));
  if (!Number.isFinite(ms) || ms <= 0) return false;

  try {
    getDatabase().prepare(`
      INSERT INTO compression_batches
        (id, book_id, provider, model, requested, completed, concurrency, wall_ms, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      String(bookId),
      String(provider),
      String(model),
      Number(requested) || completed.length,
      completed.length,
      Math.max(1, Number(concurrency) || 1),
      ms,
      new Date().toISOString(),
    );
  } catch (err) {
    console.warn(`[CompressionEstimate] Could not record a batch: ${err.message}`);
    return false;
  }
  invalidate();
  return true;
}

/**
 * Seconds per chapter for one provider and model, from this computer's history.
 * @returns {{ perChapterSingle: number|null, perChapterMulti: number|null, basisBatches: number }}
 */
function secondsPerChapter(provider, model) {
  const key = `${provider}\u0000${model}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;

  let single = [];
  let multi = [];
  try {
    const db = getDatabase();
    const rows = (op) => db.prepare(`
      SELECT wall_ms, completed FROM compression_batches
      WHERE provider = ? AND model = ? AND completed ${op} 1
      ORDER BY created_at DESC LIMIT ?
    `).all(provider, model, HISTORY_LIMIT);
    single = rows('=').map((r) => r.wall_ms / 1000 / r.completed);
    multi = rows('>').map((r) => r.wall_ms / 1000 / r.completed);
  } catch (_) {
    single = [];
    multi = [];
  }
  const s = median(single);
  const m = median(multi);
  const value = {
    // An empty group borrows the other's figure: rough, but better than nothing once
    // there is some history with this model.
    perChapterSingle: s ?? m,
    perChapterMulti: m ?? s,
    basisBatches: single.length + multi.length,
  };
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** The provider and model synthesis would use if a chapter were compressed now. */
function currentModel() {
  try {
    const aiService = require('../ai/aiService');
    // No model: synthesisService falls back to the deterministic compressor, whose chapters
    // are marked fell_back and never timed, so there is nothing to estimate from.
    if (!aiService.isAvailable()) return null;
    const provider = aiService.getActiveProvider();
    if (!provider) return null;
    const name = typeof provider.getName === 'function' ? provider.getName() : aiService.activeProviderName;
    return name && provider.model ? { provider: name, model: provider.model } : null;
  } catch (_) {
    return null;
  }
}

/**
 * The estimate served with GET /api/books/:id/editorial/progress.
 * @returns {{ provider: string|null, model: string|null, perChapterSingle: number|null,
 *   perChapterMulti: number|null, basisBatches: number, reason: string|null }}
 */
function current() {
  const now = currentModel();
  if (!now) {
    return { provider: null, model: null, perChapterSingle: null, perChapterMulti: null, basisBatches: 0, reason: 'no_model' };
  }
  const rates = secondsPerChapter(now.provider, now.model);
  const round = (x) => (x === null ? null : Math.round(x * 10) / 10);
  return {
    provider: now.provider,
    model: now.model,
    perChapterSingle: round(rates.perChapterSingle),
    perChapterMulti: round(rates.perChapterMulti),
    basisBatches: rates.basisBatches,
    reason: rates.basisBatches === 0 ? 'no_history' : null,
  };
}

module.exports = { recordBatch, secondsPerChapter, current, invalidate, median };
