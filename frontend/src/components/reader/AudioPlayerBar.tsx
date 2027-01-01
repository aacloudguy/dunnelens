import { Link } from 'react-router-dom';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  X,
  AlertCircle,
  Headphones,
  ReadAloud,
} from '@/components/ui/icons';
import { TtsPlayer } from '../../hooks/useTtsPlayer';
import { useVoiceLoad } from '../../hooks/useVoiceLoad';
import { Badge, Button, IconButton, Select } from '../ui';

export const TTS_VOICES = [
  { id: 'af_heart', name: 'Heart' },
  { id: 'am_adam', name: 'Adam' },
  { id: 'bf_alice', name: 'Alice' },
  { id: 'bm_george', name: 'George' },
] as const;

export const TTS_SPEEDS = [0.75, 1.0, 1.25, 1.5, 2.0] as const;

/** A speed as the player and Settings show it: 0.75×, 1×, 1.25×, 1.5×, 2×. */
export const formatSpeed = (s: number): string => `${s.toFixed(2).replace(/\.?0+$/, '')}×`;

export interface AudioPlayerBarProps {
  player: TtsPlayer;
  /** Play: starts at the marked sentence or the selected text when there is one (ReaderView). */
  onPlay: () => void;
  playTitle: string;
  onDismiss: () => void;
  isAutoScrollPaused?: boolean;
  onResumeAutoScroll?: () => void;
}

function formatRemainingTime(remainingCount: number, speed: number): string {
  if (remainingCount <= 0) return '~0s remaining';
  const effectiveSpeed = speed > 0 ? speed : 1.0;
  const totalSeconds = Math.round((remainingCount * 6) / effectiveSpeed);
  if (totalSeconds < 60) {
    return `~${totalSeconds}s remaining`;
  }
  const minutes = Math.round(totalSeconds / 60);
  return `~${minutes}m remaining`;
}

export function AudioPlayerBar({
  player,
  onPlay,
  playTitle,
  onDismiss,
  isAutoScrollPaused,
  onResumeAutoScroll,
}: AudioPlayerBarProps) {
  // The read-aloud keys (Space, [ and ]) live in ReaderView, so Space can start reading while this bar is closed.
  // While the first sentence waits: is the voice loading, for how long, and how long it usually takes here.
  const voiceLoad = useVoiceLoad(player.isWarming && !player.systemVoice);

  const currentSentenceNum =
    player.activeSentenceIndex !== null ? player.activeSentenceIndex + 1 : 1;
  const sentenceDisplay =
    player.totalSentences > 0
      ? `Sentence ${currentSentenceNum} of ${player.totalSentences}`
      : 'Sentence 0 of 0';

  const remainingSentences =
    player.activeSentenceIndex !== null
      ? Math.max(0, player.totalSentences - player.activeSentenceIndex)
      : player.totalSentences;

  const timeRemainingDisplay = formatRemainingTime(
    remainingSentences,
    player.speed
  );

  // While the voice loads, its moving time sits where "Sentence 1 of 19" will be, so the bar keeps
  // the same rows when reading starts (a long pill used to push the progress line onto row 2, then
  // it jumped back). On a phone the progress line is hidden, so the time shows on the notice row.
  const loadDetail = player.isWarming ? voiceLoad?.detail ?? null : null;

  return (
    <div
      role="region"
      aria-label="Read aloud"
      className="w-full flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2 bg-surface border border-line rounded-lg shadow-sm text-ui-sm text-ink"
    >
      {/* Start: what this bar is, then Play/Pause, Step Backward, Step Forward */}
      <div className="flex items-center gap-1">
        <span className="hidden md:inline-flex items-center gap-1.5 pe-2 me-1 border-e border-line text-caption font-semibold text-ink-muted select-none">
          <ReadAloud className="w-5 h-5" aria-hidden="true" />
          Read aloud
        </span>
        {player.isWarming ? (
          <div
            className="inline-flex items-center gap-2 px-2.5 rounded-md bg-subtle text-caption text-ink select-none whitespace-nowrap min-h-[2.25rem]"
            title={voiceLoad?.title ?? undefined}
          >
            <span className="ui-spinner" aria-hidden="true" />
            {/* Announced once; the moving time (loadDetail, in the progress slot) is not a live region (§11, §13). */}
            <span role="status">{voiceLoad?.label ?? 'Preparing the voice…'}</span>
          </div>
        ) : (
          <IconButton
            icon={player.isPlaying ? Pause : Play}
            label={player.isPlaying ? 'Pause playback' : 'Start playback'}
            title={player.isPlaying ? 'Pause (Space)' : playTitle}
            disabled={player.totalSentences === 0}
            onClick={() => (player.isPlaying ? player.pause() : onPlay())}
          />
        )}

        <IconButton
          icon={SkipBack}
          label="Previous sentence"
          title="Previous sentence ([)"
          disabled={player.totalSentences === 0 || (player.activeSentenceIndex ?? 0) <= 0}
          onClick={player.stepBackward}
        />

        <IconButton
          icon={SkipForward}
          label="Next sentence"
          title="Next sentence (])"
          disabled={
            player.totalSentences === 0 ||
            (player.activeSentenceIndex !== null && player.activeSentenceIndex >= player.totalSentences - 1)
          }
          onClick={player.stepForward}
        />
      </div>

      {/* Middle: Progress & status feedback. On a phone the bar is one row, so the
          progress line is left out and the middle shows only a notice, on its own row. */}
      <div
        className={`${
          (isAutoScrollPaused && player.isPlaying) || player.error || loadDetail ? 'flex' : 'hidden sm:flex'
        } max-sm:order-last max-sm:w-full flex-wrap items-center gap-2 text-caption tabular-nums text-ink-muted select-none`}
      >
        {loadDetail ? (
          <span title={voiceLoad?.title ?? undefined}>{loadDetail}</span>
        ) : (
          <>
            <span className="hidden sm:inline">{sentenceDisplay}</span>
            <span className="hidden sm:inline" aria-hidden="true">·</span>
            <span className="hidden sm:inline">{timeRemainingDisplay}</span>
          </>
        )}

        {/* Auto-scroll paused indicator */}
        {isAutoScrollPaused && player.isPlaying && (
          <Button variant="quiet" size="sm" title="Auto-scroll paused. Click to center on current sentence." onClick={onResumeAutoScroll}>
            Auto-scroll paused. Resume
          </Button>
        )}

        {/* Error notifications */}
        {player.error === 'model_not_installed' ? (
          <Badge tone="warn" icon={AlertCircle}>
            The voice model is not installed.
            <Link to="/settings" className="underline font-semibold">
              Open Settings
            </Link>
          </Badge>
        ) : player.error ? (
          <Badge tone="err" className="max-w-xs" title={player.error} role="alert">
            <span className="truncate">Read aloud stopped: {player.error}</span>
          </Badge>
        ) : null}
      </div>

      {/* Right: Auto-advance, Speed, Voice, Dismiss */}
      <div className="flex items-center gap-2">
        {/* Auto-advance Toggle */}
        <Button
          size="sm"
          icon={Headphones}
          pressed={player.autoAdvance}
          title="Automatically continue to the next chapter"
          onClick={() => player.setAutoAdvance(!player.autoAdvance)}
        >
          <span className="max-sm:sr-only">Auto-advance</span>
        </Button>

        {/* Speed Selector */}
        <Select size="sm" className="!w-auto tabular-nums" value={player.speed} onChange={(e) => player.setSpeed(Number(e.target.value))} aria-label="Playback speed">
          {TTS_SPEEDS.map((s) => (
            <option key={s} value={s}>
              {formatSpeed(s)}
            </option>
          ))}
        </Select>

        {/* Voice Selector (Kokoro voices on the desktop; the iPad/iPhone reader uses the system voice) */}
        {player.systemVoice ? (
          <span className="hidden sm:inline text-caption text-ink-muted">System voice</span>
        ) : (
          <Select size="sm" className="!w-auto" value={player.voice} onChange={(e) => player.setVoice(e.target.value)} aria-label="Voice">
            {TTS_VOICES.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </Select>
        )}

        {/* Dismiss Button */}
        <IconButton icon={X} label="Close read aloud" onClick={onDismiss} />
      </div>
    </div>
  );
}
