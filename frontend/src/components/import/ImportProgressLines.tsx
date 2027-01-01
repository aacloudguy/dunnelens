import { AlertCircle } from '@/components/ui/icons';
import type { ImportTask } from '../../types/domain';
import { formatDuration, useImportProgressText } from '../../lib/importProgress';
import { Badge } from '../ui';

/**
 * The running import in words (UI standard v3 §13): the step, that it is
 * alive, and the estimate from earlier imports on this computer. When it goes
 * quiet for longer than expected, a warning says so and what to do. Only that
 * warning is announced to screen readers; the ticking heartbeat is not.
 */
export function ImportProgressLines({ task, elapsedSeconds, prefix }: { task: ImportTask; elapsedSeconds?: number; prefix?: string | null }) {
  const text = useImportProgressText(task);
  if (!text) return null;

  const first = [prefix, text.step, text.heartbeat].filter(Boolean).join(' · ');
  const second = [text.estimate, elapsedSeconds && elapsedSeconds > 0 ? `${formatDuration(elapsedSeconds)} so far` : null]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="space-y-1">
      <p className="text-caption text-ink-muted">{first}</p>
      {second ? <p className="text-caption text-ink-muted">{second}</p> : null}
      <div role="status" aria-live="polite">
        {text.quiet ? (
          <p className="text-caption text-ink flex flex-wrap items-center gap-2 pt-1">
            <Badge tone="warn" icon={AlertCircle}>No progress</Badge>
            <span>{text.quietMessage}</span>
          </p>
        ) : null}
      </div>
    </div>
  );
}
