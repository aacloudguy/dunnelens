import { CheckCircle2, LensReading } from '@/components/ui/icons';
import { Button } from '../ui';

/**
 * Compress the next Lens chapters. The smallest count is the view's one main (raised) action;
 * larger batches are flat. Counts larger than what is left stay visible but disabled, and
 * the reason is written out, not only shown in a tooltip.
 */
export function GenerateMoreButtons({
  remaining,
  onGenerate,
  counts = [1, 3, 5, 10],
  busy = false,
  disabled = false,
  onStop,
}: {
  remaining: number;
  onGenerate: (n: number) => void;
  counts?: number[];
  busy?: boolean;
  disabled?: boolean;
  onStop?: () => void;
}) {
  if (remaining === 0) {
    return (
      <p className="inline-flex items-center gap-1.5 text-caption text-ink-muted m-0 select-none">
        <CheckCircle2 className="w-4 h-4 text-ok" aria-hidden="true" />
        Every Lens chapter is ready.
      </p>
    );
  }

  const isGroupDisabled = disabled || busy;
  const anyExceeded = counts.some((n) => n > remaining);

  return (
    <div className="flex flex-col items-center gap-2">
      <div
        role="group"
        aria-label="Compress more Lens chapters"
        aria-busy={busy}
        className="inline-flex items-center justify-center gap-2 flex-wrap"
      >
        {counts.map((n, i) => {
          const isCountExceeded = n > remaining;
          const isDisabled = isGroupDisabled || isCountExceeded;
          const isPrimary = i === 0;

          return (
            <Button
              key={n}
              size={isPrimary ? 'md' : 'sm'}
              variant={isPrimary ? 'main' : 'outline'}
              icon={isPrimary ? LensReading : undefined}
              disabled={isDisabled}
              loading={isPrimary && busy}
              title={isCountExceeded ? `Only ${remaining} left` : undefined}
              onClick={() => onGenerate(n)}
            >
              {isPrimary
                ? n === 1
                  ? 'Compress the next chapter'
                  : `Compress the next ${n}`
                : `Next ${n}`}
            </Button>
          );
        })}

        {busy && onStop && (
          <Button variant="quiet" size="sm" onClick={onStop}>
            Stop
          </Button>
        )}
      </div>
      {anyExceeded && !busy && (
        <p className="m-0 text-caption text-ink-muted">
          {remaining === 1 ? 'Only 1 chapter is left to compress.' : `Only ${remaining} chapters are left to compress.`}
        </p>
      )}
    </div>
  );
}
