import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Loader2 } from '@/components/ui/icons';
import { useCompressionRuns, type CompressionRun } from '../../hooks/useEditorial';
import { remainingLabel } from '../../lib/compressionEstimate';

function percent(run: CompressionRun): number {
  if (run.target <= 0) return 100;
  return Math.max(0, Math.min(100, Math.round(((run.done + run.failed) / run.target) * 100)));
}

function endNote(run: CompressionRun): string {
  const failed = run.failed > 0 ? `, ${run.failed} failed` : '';
  if (run.status === 'stopped') return `Stopped: ${run.done} compressed${failed}`;
  if (run.status === 'failed') return `Compression stopped: ${run.done} compressed${failed}`;
  return `Compressed ${run.done}${failed}`;
}

/**
 * "All remaining" runs in the sidebar footer, on every page: the book, "n of N" and a bar
 * while a run goes on, then a short note when it ends (the backend keeps ended runs listed
 * for 30 s). Each row links to the book, where its Stop button is. Renders nothing when idle.
 */
export function SidebarCompression({ strip = false }: { strip?: boolean }) {
  const { data } = useCompressionRuns();
  const runs = data?.runs ?? [];
  const estimate = data?.estimate ?? null;
  if (runs.length === 0) return null;

  return (
    <>
      {runs.map((run) => {
        const title = run.title || 'a book';
        const pct = percent(run);
        const running = run.status === 'running';
        const ok = run.status === 'finished' && run.failed === 0;
        const StripIcon = running ? Loader2 : ok ? CheckCircle2 : AlertCircle;
        // From earlier compressions with this model on this computer; none without history.
        const left = running && !run.stopRequested ? remainingLabel(run.target - run.done - run.failed, estimate) : null;
        return (
          <Link
            key={run.bookId}
            to={`/book/${encodeURIComponent(run.bookId)}`}
            className="shell-queue"
            aria-label={`Compressing ${title}: open the book`}
          >
            {strip ? (
              <span className="shell-queue-row" data-tone={running ? undefined : ok ? 'ok' : 'err'}>
                <StripIcon className={`shell-queue-icon${running ? ' motion-safe:animate-spin' : ''}`} aria-hidden="true" />
              </span>
            ) : null}
            <span className="shell-queue-body">
              {running ? (
                <>
                  <span className="shell-queue-row">
                    <Loader2 className="shell-queue-icon motion-safe:animate-spin" aria-hidden="true" />
                    <span className="shell-queue-title" title={title}>
                      {title}
                    </span>
                  </span>
                  <span
                    className="shell-queue-bar"
                    role="progressbar"
                    aria-label={`Compressing ${title}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={pct}
                  >
                    <span style={{ width: `${Math.max(4, pct)}%` }} />
                  </span>
                  <span className="shell-queue-meta">
                    {run.stopRequested
                      ? `Stopping after ${run.done} of ${run.target}`
                      : `Compressing ${run.done + run.failed} of ${run.target} chapters`}
                    {run.failed > 0 ? ` · ${run.failed} failed` : ''}
                  </span>
                  {left ? <span className="shell-queue-meta">{left}</span> : null}
                </>
              ) : (
                <span className="shell-queue-row" data-tone={ok ? 'ok' : 'err'}>
                  {ok ? (
                    <CheckCircle2 className="shell-queue-icon" aria-hidden="true" />
                  ) : (
                    <AlertCircle className="shell-queue-icon" aria-hidden="true" />
                  )}
                  <span className="shell-queue-title" title={title}>
                    {endNote(run)}: {title}
                  </span>
                </span>
              )}
            </span>
          </Link>
        );
      })}
    </>
  );
}
