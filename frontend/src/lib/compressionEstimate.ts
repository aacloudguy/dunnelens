/**
 * How long compressing chapters will likely take (DunneCorp UI standard v3, §13), from
 * earlier compressions with the same model on this computer: the `estimate` that
 * GET /api/books/:id/editorial/progress and /api/books/compression-runs serve
 * (backend/services/synthesis/compressionEstimate.js). With no history there is no figure,
 * never a made-up one. Help: "How do I get the rest of the chapters written?".
 */

import { formatDuration } from './importProgress.ts';

export interface CompressionEstimate {
  provider: string | null;
  model: string | null;
  /** Seconds per chapter in a batch of one chapter. */
  perChapterSingle: number | null;
  /** Seconds per chapter in a batch of two or more (chapters can run side by side). */
  perChapterMulti: number | null;
  /** How many earlier batches the figures come from. */
  basisBatches: number;
  /** `no_history`: nothing timed yet with this model; `no_model`: no language model set up. */
  reason: string | null;
}

/** Likely seconds to compress `count` chapters, or null when there is no basis. */
export function estimateSeconds(count: number, estimate: CompressionEstimate | null | undefined): number | null {
  if (!estimate || estimate.reason || count <= 0) return null;
  const perChapter = count === 1 ? estimate.perChapterSingle : estimate.perChapterMulti;
  if (perChapter === null || !Number.isFinite(perChapter) || perChapter <= 0) return null;
  return perChapter * count;
}

/** "about 6 min" for a menu item, or null when there is no basis. */
export function estimateLabel(count: number, estimate: CompressionEstimate | null | undefined): string | null {
  const seconds = estimateSeconds(count, estimate);
  return seconds === null ? null : `about ${formatDuration(seconds)}`;
}

/** "about 20 min left" for a running "All remaining" run, or null. */
export function remainingLabel(remaining: number, estimate: CompressionEstimate | null | undefined): string | null {
  const seconds = estimateSeconds(remaining, estimate);
  return seconds === null ? null : `about ${formatDuration(seconds)} left`;
}

/** What the estimates are based on, for the menu's tooltip. */
export function estimateBasis(estimate: CompressionEstimate | null | undefined): string {
  if (!estimate || estimate.reason === 'no_model') {
    return 'No time estimate: no language model is set up.';
  }
  const model = estimate.model || 'this model';
  if (estimate.reason || estimate.basisBatches <= 0) {
    return `No time estimate yet: nothing has been compressed with ${model} on this computer.`;
  }
  const n = estimate.basisBatches;
  return `Times are measured from ${n === 1 ? '1 earlier compression' : `the last ${n} compressions`} with ${model} on this computer.`;
}
