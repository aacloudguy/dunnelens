import { useEffect, useState } from 'react';
import { apiFetch } from '../api/client';
import { describeVoiceLoad, type VoiceLoadStatus, type VoiceLoadText } from '../lib/voiceLoad';

const POLL_MS = 2000;

/**
 * While Read aloud waits for its first sentence (`active`), asks the voice's status every 2 s
 * (GET /api/tts/status?cache=0, which skips the cache walk) and ticks every second between
 * answers, so the time shown keeps moving. A failed, slow or DOWN answer keeps the last one: the
 * sidecar can answer slowly while it loads. Returns null when not active.
 */
export function useVoiceLoad(active: boolean): VoiceLoadText | null {
  const [answer, setAnswer] = useState<{ status: VoiceLoadStatus; at: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) {
      setAnswer(null);
      return;
    }
    let stopped = false;
    let inFlight = false;
    const ask = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const res = await apiFetch('/api/tts/status?cache=0');
        const status = res.ok ? ((await res.json()) as VoiceLoadStatus) : null;
        // DOWN: the sidecar did not answer Node within its 2 s limit (busy loading). Not news.
        if (status && status.modelState !== 'DOWN' && !stopped) setAnswer({ status, at: Date.now() });
      } catch {
        // Keep the last answer; the next poll tries again.
      } finally {
        inFlight = false;
      }
    };
    ask();
    const poll = setInterval(ask, POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      stopped = true;
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [active]);

  if (!active) return null;
  return describeVoiceLoad(answer?.status ?? null, answer ? (now - answer.at) / 1000 : 0);
}
