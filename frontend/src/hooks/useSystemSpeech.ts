import { useCallback, useEffect, useRef, useState } from 'react';
import {
  clearPendingAdvance,
  getPendingAdvance,
  isPendingAdvanceFor,
  type TtsPlayer,
  type UseTtsPlayerOptions,
} from './useTtsPlayer';
import { systemVoice } from '../lib/systemVoice';

/**
 * Read aloud with the device's own voice (lib/systemVoice: the Web Speech API on iPad/iPhone,
 * Android's TextToSpeech through MainActivity.kt), for the reader companion, where the desktop's
 * Kokoro voice does not exist. Same interface as useTtsPlayer, one utterance per sentence,
 * so the Reader's highlighting, stepping and auto-advance work unchanged.
 */
export function useSystemSpeech(
  sentences: string[],
  bookId: string,
  chapterId: string,
  options?: UseTtsPlayerOptions,
): TtsPlayer {
  const synth = systemVoice();
  const [isPlaying, setIsPlaying] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const [speed, setSpeedState] = useState(1);
  // The Reader remounts per chapter: arriving by auto-advance keeps it on.
  const [autoAdvance, setAutoAdvanceState] = useState(() => {
    // Only a fresh token: one left from an earlier visit must not turn Auto-advance on.
    return isPendingAdvanceFor(getPendingAdvance(), bookId, chapterId);
  });
  const autoAdvanceRef = useRef(autoAdvance);
  autoAdvanceRef.current = autoAdvance;
  const setAutoAdvance = useCallback((on: boolean) => {
    autoAdvanceRef.current = on;
    setAutoAdvanceState(on);
  }, []);
  const [error, setError] = useState<string | null>(
    synth ? null : 'This device has no system voice available to read aloud.',
  );
  const session = useRef(0);
  // The last sentence of a selection being read; null when reading on to the end.
  const lastIndexRef = useRef<number | null>(null);
  const sentencesRef = useRef(sentences);
  sentencesRef.current = sentences;
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const playerRef = useRef<TtsPlayer | null>(null);

  const cancel = useCallback(() => {
    session.current += 1;
    synth?.cancel();
  }, [synth]);

  const speakFrom = useCallback(
    (index: number, last: number | null = null) => {
      if (!synth) return;
      cancel();
      // Speaking in this chapter uses up an auto-advance into it, so a later pause stays paused.
      clearPendingAdvance();
      lastIndexRef.current = last;
      const mine = session.current;
      const say = (i: number): void => {
        if (mine !== session.current) return;
        const list = sentencesRef.current;
        const isSelectionRead = last !== null && i > last;
        if (i >= list.length || isSelectionRead) {
          lastIndexRef.current = null;
          setIsPlaying(false);
          setActive(null);
          // Go on to the next chapter only with Auto-advance on.
          if (autoAdvanceRef.current && !isSelectionRead) {
            (playerRef.current?.onChapterComplete ?? optionsRef.current?.onChapterComplete)?.();
          }
          return;
        }
        const text = (list[i] || '').trim();
        if (!text) return say(i + 1);
        setActive(i);
        synth.speak(text, speedRef.current, {
          end: () => say(i + 1),
          error: (kind) => {
            if (mine !== session.current || kind === 'interrupted' || kind === 'canceled') return;
            setError(
              kind === 'unavailable'
                ? 'No text-to-speech voice is ready on this device. Choose one in the system settings under Text-to-speech.'
                : 'The system voice stopped unexpectedly.',
            );
            setIsPlaying(false);
          },
        });
      };
      setError(null);
      setIsPlaying(true);
      say(Math.max(0, index));
    },
    [synth, cancel],
  );

  // Stop speaking when the chapter or book changes, or the Reader closes.
  useEffect(() => () => cancel(), [bookId, chapterId, cancel]);

  const player: TtsPlayer = {
    isPlaying,
    isWarming: false,
    autoScroll: true,
    activeSentenceIndex: active,
    totalSentences: sentences.length,
    currentDurationMs: 0,
    speed,
    voice: 'system',
    autoAdvance,
    systemVoice: true,
    setAutoAdvance,
    resumeAtSentence0: () => speakFrom(0),
    onChapterComplete: options?.onChapterComplete,
    play: (startIndex?: number) => {
      if (startIndex === undefined && synth?.paused) {
        synth.resume();
        setIsPlaying(true);
        return;
      }
      // A voice that cannot pause starts its sentence again, still within the selection.
      speakFrom(startIndex ?? active ?? 0, startIndex === undefined ? lastIndexRef.current : null);
    },
    pause: () => {
      // A voice that cannot pause (Android) stops; play() then starts the sentence again.
      clearPendingAdvance();
      if (synth && !synth.pause()) cancel();
      setIsPlaying(false);
    },
    stop: () => {
      clearPendingAdvance();
      cancel();
      lastIndexRef.current = null;
      setIsPlaying(false);
      setActive(null);
    },
    // A click on a sentence or the title reads from there, as on the desktop (useTtsPlayer); it
    // used to only move the highlight while stopped. speak() runs inside the tap, as iOS requires.
    seekToSentence: (i: number) => speakFrom(i),
    playRange: (first: number, last: number) => speakFrom(first, Math.max(first, last)),
    stepForward: () => speakFrom(Math.min((active ?? -1) + 1, sentences.length - 1)),
    stepBackward: () => speakFrom(Math.max((active ?? 1) - 1, 0)),
    setSpeed: (s: number) => {
      setSpeedState(s);
      speedRef.current = s;
      if (isPlaying && active !== null) speakFrom(active, lastIndexRef.current);
    },
    setVoice: () => {},
    error,
  };
  playerRef.current = player;
  return player;
}
