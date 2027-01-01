import { useMemo, useState, useEffect } from 'react';
import { X, XCircle, RotateCw } from '@/components/ui/icons';
import { Job, ImportTask } from '../../types/domain';
import { useImportQueueStore } from '../../store/useImportQueueStore';
import { PipelineStepper } from './PipelineStepper';
import { ImportProgressLines } from './ImportProgressLines';
import { Badge, Button, Card, IconButton } from '../ui';

export interface ImportCinematicProps {
  task?: ImportTask | null;
  jobs?: Job[];
  activeJob?: Job | null;
  onDismiss?: () => void;
  onCancel?: () => void;
  onRetry?: () => void;
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem > 0 ? `${mins} min ${rem} s` : `${mins} min`;
}

/**
 * The running import, as a plain card: title, a status badge, and the stage list. (The name is
 * historical; there is nothing cinematic left in it.)
 */
export function ImportCinematic({ task, jobs = [], activeJob, onDismiss, onCancel, onRetry }: ImportCinematicProps) {
  const [ticker, setTicker] = useState(0);
  const storeEtaSeconds = useImportQueueStore((s) => s.etaSeconds);

  // Tick once a second so the elapsed time stays current
  useEffect(() => {
    const timer = setInterval(() => setTicker((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  const { progress, isComplete, isFailed, isCancelled, errorMessage, elapsedSeconds, etaSeconds } = useMemo(() => {
    if (task) {
      const isComplete = task.status === 'completed';
      const isFailed = task.status === 'failed' || task.status === 'interrupted';
      const isCancelled = task.status === 'cancelled';
      const progress = isComplete ? 100 : Math.max(0, Math.min(100, task.progress));
      let elapsedSeconds = 0;
      if (task.startedAt) {
        elapsedSeconds = Math.max(1, Math.round((Date.now() - new Date(task.startedAt).getTime()) / 1000));
      }
      return {
        progress,
        isComplete,
        isFailed,
        isCancelled,
        errorMessage: task.error || null,
        elapsedSeconds,
        etaSeconds: storeEtaSeconds,
      };
    }

    const hasFailed = jobs.some((j) => j.status.toLowerCase() === 'failed');
    const failedJob = jobs.find((j) => j.status.toLowerCase() === 'failed');
    const hasCompletedAny = jobs.some((j) => j.status === 'COMPLETED');
    const isComplete = !activeJob && hasCompletedAny && !hasFailed;
    return {
      progress: activeJob ? activeJob.progress : isComplete ? 100 : undefined,
      isComplete,
      isFailed: hasFailed,
      isCancelled: false,
      errorMessage: failedJob?.error || null,
      elapsedSeconds: 0,
      etaSeconds: null as number | null,
    };
    // ticker re-runs the memo so the elapsed time advances
  }, [task, jobs, activeJob, ticker, storeEtaSeconds]);

  const running = !isComplete && !isFailed && !isCancelled;
  const title = task?.sourceTitle || 'Import';

  const meta = [
    running && etaSeconds !== null ? `About ${formatDuration(etaSeconds)} left` : null,
    running && elapsedSeconds > 0 ? `${formatDuration(elapsedSeconds)} so far` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Card as="section" padding="lg" aria-label={`Importing ${title}`} className="w-full flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-head text-h4 font-bold text-ink break-words">{title}</h2>
            {isComplete ? (
              <Badge tone="ok">Done</Badge>
            ) : isFailed ? (
              <Badge tone="err">{task?.status === 'interrupted' ? 'Interrupted' : 'Failed'}</Badge>
            ) : isCancelled ? (
              <Badge icon={XCircle}>Cancelled</Badge>
            ) : (
              <Badge tone="info">Importing</Badge>
            )}
          </div>
          {running && task ? (
            <div className="mt-1">
              <ImportProgressLines task={task} elapsedSeconds={elapsedSeconds} />
            </div>
          ) : (
            <p className="text-caption text-ink-muted mt-1">
              {isComplete
                ? 'Ready in your library.'
                : isFailed
                ? 'The import stopped. Retry starts it again; nothing already saved is lost.'
                : isCancelled
                ? 'You cancelled this import. Retry starts it again.'
                : meta || 'Runs in the background. You can keep reading meanwhile.'}
            </p>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onCancel && running && (
            <Button variant="danger" size="sm" icon={XCircle} onClick={onCancel}>
              Cancel import
            </Button>
          )}
          {onRetry && (isFailed || isCancelled) && (
            <Button size="sm" icon={RotateCw} onClick={onRetry}>
              Retry
            </Button>
          )}
          {onDismiss && <IconButton icon={X} size="sm" label="Hide import progress" onClick={onDismiss} />}
        </div>
      </div>

      <div className="border-t border-line pt-4">
        <PipelineStepper
          task={task}
          jobs={jobs}
          activeJob={activeJob}
          currentStage={task?.currentStage}
          stageName={task?.stageName}
          progressPercentage={progress}
          errorMessage={isFailed ? errorMessage : null}
          status={isComplete ? 'completed' : isFailed ? 'failed' : isCancelled ? 'cancelled' : 'processing'}
        />
      </div>
    </Card>
  );
}

export default ImportCinematic;
