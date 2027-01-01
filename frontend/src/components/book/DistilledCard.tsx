import { Button, Card } from '../ui';
import { useTurnHold } from '../../hooks/useModelActivity';
import type { useDistilledBook } from '../../hooks/useDistilled';

const chapters = (n: number) => (n === 1 ? '1 chapter' : `${n} chapters`);

/** The distilled version of a whole book: how many chapters have one, and making the rest. */
export function DistilledCard({ status, start, stop, sending, failed }: ReturnType<typeof useDistilledBook>) {
  const hold = useTurnHold();
  if (!status) return null;
  const { running, stopping, done, total, minutesLeft, ready, stale, left, error, failed: unread } = status;
  const made = ready + stale;
  const all = ready + left; // `left` counts the old ones too
  const problem = failed?.message ?? error;
  return (
    <Card padding="md" className="space-y-3">
      <p className="m-0 text-caption text-ink-muted">
        Each chapter as a few short facts, at most half as long as the Lens Reading, which does not change. To read one, choose <strong>Distilled</strong> in the Reader.
      </p>
      {running ? (
        <div className="space-y-2">
          <p className="m-0 text-ui-sm text-ink">
            {stopping ? 'Stopping after this chapter…' : `Distilling: ${done} of ${chapters(total)} done${minutesLeft ? `, about ${minutesLeft} min left` : ''}`}
          </p>
          <div
            role="progressbar"
            aria-label="Distilling the book"
            aria-valuenow={done}
            aria-valuemin={0}
            aria-valuemax={total}
            className="w-full h-1 bg-subtle rounded-full overflow-hidden"
          >
            <div className="h-full bg-accent transition-all duration-300 motion-reduce:transition-none" style={{ width: `${total ? (100 * done) / total : 0}%` }} />
          </div>
          {hold && !stopping && <p className="m-0 text-caption text-ink-muted">{hold}</p>}
          {!stopping && <Button size="sm" onClick={stop} disabled={sending}>Stop</Button>}
        </div>
      ) : (
        <>
          {problem && <p role="alert" className="m-0 text-ui-sm text-err">Distilling stopped: {problem} Chapters done so far are kept.</p>}
          {!problem && unread > 0 && <p role="alert" className="m-0 text-ui-sm text-err">{chapters(unread)} could not be distilled. You can try again.</p>}
          {made > 0 && (
            <p className="m-0 text-ui-sm text-ink">
              {made === all ? 'Every chapter that is long enough has one.' : `${made} of ${chapters(all)} ${made === 1 ? 'has' : 'have'} one.`}
              {stale > 0 && ` The Lens Reading of ${chapters(stale)} has changed since.`}
            </p>
          )}
          {left > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={start} disabled={sending}>{made === 0 ? 'Distill the book' : `Distill ${chapters(left)}${left === stale ? ' again' : ''}`}</Button>
              {minutesLeft !== null && <span className="text-caption text-ink-muted">about {minutesLeft} min</span>}
            </div>
          )}
        </>
      )}
    </Card>
  );
}
