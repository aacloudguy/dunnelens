/**
 * Words for the Read aloud bar while the voice model loads (DunneCorp UI standard v3, §13):
 * that it is loading, that it has not hung (a time that keeps moving), and when it will likely
 * be ready, from earlier loads on this computer (the sidecar's model-load-times.json, the median
 * of the last ten). A cold load from a slow disk took over three minutes (2026-12-11).
 * Help: "read-aloud". Tested by backend/tests/voice_load_text_test.js.
 */

import { formatDuration } from './importProgress.ts';

/** The fields of GET /api/tts/status this needs. */
export interface VoiceLoadStatus {
  modelState?: string;
  /** How long the load in progress has run, in seconds; null when not loading. */
  loadingSeconds?: number | null;
  /** Median of recent loads on this computer; null before the first one finishes. */
  typicalLoadSeconds?: number | null;
}

export interface VoiceLoadText {
  /** What is happening, announced once ("Loading the voice"). */
  label: string;
  /** Time so far and the estimate; changes every second, so it is not a live region. */
  detail: string | null;
  /** Fuller words for the tooltip. */
  title: string | null;
}

/** "45 s", "2 min 5 s": a time that visibly moves while the user waits. */
export function formatElapsed(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

/**
 * @param status the last status answer, or null before the first one
 * @param sinceAnswerSeconds seconds since that answer arrived, added to its loadingSeconds so the
 *   time moves between polls
 */
export function describeVoiceLoad(status: VoiceLoadStatus | null, sinceAnswerSeconds = 0): VoiceLoadText {
  const loading = status?.modelState === 'LOADING' && typeof status.loadingSeconds === 'number';
  if (!loading) {
    // The voice is ready and this sentence is being spoken into sound, or the status is not known yet.
    return { label: 'Preparing the voice…', detail: null, title: null };
  }
  const elapsed = status.loadingSeconds! + Math.max(0, sinceAnswerSeconds);
  const soFar = `${formatElapsed(elapsed)} so far`;
  const typical = status.typicalLoadSeconds;
  if (typeof typical !== 'number' || !(typical > 0)) {
    return {
      label: 'Loading the voice',
      detail: `${soFar} · first load on this computer; no estimate yet`,
      title: 'The voice loads once, then stays ready while you listen. The first load can take a few minutes.',
    };
  }
  const usual = `Loading the voice usually takes about ${formatDuration(typical)} on this computer.`;
  const left = typical - elapsed;
  if (left <= 0) {
    return {
      label: 'Loading the voice',
      detail: `${soFar} · longer than the usual ${formatDuration(typical)}`,
      title: `${usual} A busy or slow disk can make it take longer.`,
    };
  }
  // Whole 5 s steps under a minute, so the estimate does not flicker between polls.
  const leftWords = left < 60 ? `${Math.max(5, Math.ceil(left / 5) * 5)} s` : formatDuration(left);
  return { label: 'Loading the voice', detail: `${soFar} · about ${leftWords} left`, title: usual };
}
