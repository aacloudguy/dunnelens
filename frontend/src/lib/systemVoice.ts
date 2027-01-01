/**
 * The device's own voice, for read aloud in the iPad/iPhone/Android reader (useSystemSpeech).
 *
 * - iOS (WKWebView): the Web Speech API, speechSynthesis.
 * - Android: the System WebView has no speechSynthesis, so MainActivity.kt exposes Android's
 *   TextToSpeech as window.DunneLensSpeech and reports each utterance's end through
 *   window.__dunnelensSpeech(id, event). Android's engine cannot pause: pause() says so and
 *   the caller stops instead, then starts the sentence again.
 */
import { isAppleWebKit, webSpeechRate } from './speechRate';

export type VoiceEvents = { end: () => void; error: (kind: string) => void };

export interface SystemVoice {
  speak(text: string, rate: number, on: VoiceEvents): void;
  cancel(): void;
  /** False when the voice cannot pause (the caller stops instead). */
  pause(): boolean;
  resume(): void;
  readonly paused: boolean;
}

type AndroidSpeech = {
  status(): string;
  speak(id: string, text: string, rate: number): boolean;
  stop(): void;
};

declare global {
  interface Window {
    DunneLensSpeech?: AndroidSpeech;
    __dunnelensSpeech?: (id: string, event: string) => void;
  }
}

/**
 * After a paused synth is cancelled, WebKit stays paused and drops the next utterance (it
 * "ends" at once, unspoken). Resuming fixes that only once the cancel has settled: speaking
 * at once worked 1 time in 4, speaking 50-300 ms later 3 in 3 (macOS WKWebView, 2026-12-13).
 */
const SETTLE_AFTER_PAUSED_CANCEL_MS = 150;

function webVoice(synth: SpeechSynthesis): SystemVoice {
  // Apple's voices speed up much faster than the rate says (see speechRate.ts).
  const appleWebKit = isAppleWebKit();
  let settleUntil = 0;
  let pending: ReturnType<typeof setTimeout> | null = null;
  return {
    speak(text, rate, on) {
      const u = new SpeechSynthesisUtterance(text);
      u.rate = webSpeechRate(rate, appleWebKit);
      u.onend = () => on.end();
      u.onerror = (e) => on.error(e.error);
      const wait = settleUntil - Date.now();
      if (wait <= 0) {
        synth.speak(u);
        return;
      }
      pending = setTimeout(() => {
        pending = null;
        synth.speak(u);
      }, wait);
    },
    cancel() {
      if (pending !== null) {
        clearTimeout(pending);
        pending = null;
      }
      synth.cancel();
      if (synth.paused) {
        synth.resume();
        settleUntil = Date.now() + SETTLE_AFTER_PAUSED_CANCEL_MS;
      }
    },
    pause() {
      synth.pause();
      return true;
    },
    resume: () => synth.resume(),
    get paused() {
      return synth.paused;
    },
  };
}

function androidVoice(bridge: AndroidSpeech): SystemVoice {
  let seq = 0;
  const waiting = new Map<string, VoiceEvents>();
  window.__dunnelensSpeech = (id, event) => {
    const on = waiting.get(id);
    if (!on) return;
    waiting.delete(id);
    if (event === 'end') on.end();
    else on.error(event === 'stopped' ? 'interrupted' : event);
  };
  return {
    speak(text, rate, on) {
      seq += 1;
      const id = `u${seq}`;
      waiting.set(id, on);
      if (!bridge.speak(id, text, rate)) {
        waiting.delete(id);
        on.error('unavailable');
      }
    },
    cancel() {
      waiting.clear();
      bridge.stop();
    },
    pause: () => false,
    resume: () => {},
    paused: false,
  };
}

let cached: SystemVoice | null | undefined;

/** The device's voice, or null when there is none. */
export function systemVoice(): SystemVoice | null {
  if (cached !== undefined) return cached;
  if (typeof window === 'undefined') return null;
  const bridge = window.DunneLensSpeech;
  if ('speechSynthesis' in window) cached = webVoice(window.speechSynthesis);
  else if (bridge && bridge.status() !== 'none') cached = androidVoice(bridge);
  else cached = null;
  return cached;
}
