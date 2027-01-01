import { LensReading } from '@/components/ui/icons';
import { GenerateMoreButtons } from './GenerateMoreButtons';
import { Button } from '../ui';
import { isReaderOnly } from '../../lib/shell';

/** What the tablet and phone reader says where the computer offers to compress. */
export const READER_ONLY_HINT =
  'Compress it in DunneLens on your computer, then send the book to this device again (Book page, Share and export, Send to tablet or phone).';

/**
 * The Reader when this chapter has no Lens Reading yet. It says why the view is blank and
 * offers one main action (DunneFlow design rule 21).
 */
export function SmartEmptyState({
  hasOutline,
  remaining,
  busy,
  progress,
  onGenerate,
  onBeginSmartReading,
}: {
  hasOutline: boolean;
  remaining: number;
  busy: boolean;
  progress: { synthesized: number; total: number } | null;
  onGenerate: (n: number) => void;
  onBeginSmartReading: () => void;
}) {
  // The tablet and phone reader only reads: compressing happens on the computer.
  if (isReaderOnly()) {
    return (
      <div className="not-prose font-ui flex flex-col items-center justify-center text-center py-16 px-6">
        <LensReading className="w-10 h-10 text-ink-muted mb-4" strokeWidth={1.5} aria-hidden="true" />
        <h2 className="text-h3 font-head font-bold text-ink mb-2">
          {hasOutline ? 'This chapter is not compressed yet' : 'No Lens Reading for this book yet'}
        </h2>
        <p className="text-ui text-ink-muted max-w-md m-0">{READER_ONLY_HINT}</p>
      </div>
    );
  }

  if (!hasOutline) {
    return (
      <div className="not-prose font-ui flex flex-col items-center justify-center text-center py-16 px-6">
        <LensReading className="w-10 h-10 text-ink-muted mb-4" strokeWidth={1.5} aria-hidden="true" />
        <h2 className="text-h3 font-head font-bold text-ink mb-2">
          No Lens Reading for this book yet
        </h2>
        <p className="text-ui text-ink-muted max-w-md mb-6">
          A Lens Reading is a shorter version of the book written from the original, where every
          passage links back to the paragraph it came from. The original is never changed.
        </p>
        <Button variant="main" size="lg" icon={LensReading} className="mb-3" loading={busy} onClick={onBeginSmartReading}>
          {busy ? 'Starting the Lens Reading…' : 'Begin the Lens Reading'}
        </Button>
        <p className="text-caption text-ink-muted max-w-sm m-0">
          Uses the AI provider set in Settings. If none is available, chapters are extracted from
          the source instead.
        </p>
      </div>
    );
  }

  const pct = progress && progress.total > 0
    ? Math.min(100, Math.round((progress.synthesized / progress.total) * 100))
    : 0;

  return (
    <div className="not-prose font-ui flex flex-col items-center justify-center text-center py-16 px-6">
      <LensReading className="w-10 h-10 text-ink-muted mb-4" strokeWidth={1.5} aria-hidden="true" />
      <h2 className="text-h3 font-head font-bold text-ink mb-2">
        This chapter is not compressed yet
      </h2>
      <p className="text-ui text-ink-muted max-w-md mb-6">
        Lens chapters are compressed in order. Compress the next chapters to read this one.
      </p>

      <div className="mb-4">
        <GenerateMoreButtons
          remaining={remaining}
          busy={busy}
          onGenerate={onGenerate}
        />
      </div>

      <div aria-live="polite" className="w-full max-w-xs">
        {busy && progress && (
          <div className="space-y-2 mt-2">
            <div
              role="progressbar"
              aria-label="Compressing chapters"
              aria-valuenow={progress.synthesized}
              aria-valuemin={0}
              aria-valuemax={progress.total}
              className="w-full h-1 bg-subtle rounded-full overflow-hidden"
            >
              <div
                className="h-full bg-accent transition-all duration-300 motion-reduce:transition-none"
                style={{ width: `${pct}%` }}
              />
            </div>
            <p className="text-caption text-ink-muted m-0">
              Compressed {progress.synthesized} of {progress.total}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
