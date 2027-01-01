import { Check, XCircle, AlertTriangle } from '@/components/ui/icons';
import { Job, ImportTask, PipelineStageNumber } from '../../types/domain';
import { cx } from '../ui';

export interface PipelineStepperProps {
  currentStage?: number;
  stageName?: string;
  progressPercentage?: number;
  status?: string;
  errorMessage?: string | null;
  task?: ImportTask | null;
  jobs?: Job[];
  activeJob?: Job | null;
  /** Kept for callers; the stage list is always a vertical list now. */
  orientation?: 'horizontal' | 'vertical' | 'responsive';
  /** Shows the determinate bar, but only when a real percentage is known. */
  showProgressTrack?: boolean;
  /** Announce stage changes in a polite live region. Turn off where another view already announces them. */
  announce?: boolean;
  className?: string;
}

type StageState = 'waiting' | 'working' | 'done' | 'failed' | 'stopped' | 'interrupted' | 'notrun';

/** The five pipeline stages, in plain words (stage numbers match ImportTask.currentStage). */
const STAGES: { index: PipelineStageNumber; label: string }[] = [
  { index: 1, label: 'Reading the source' },
  { index: 2, label: 'Indexing passages' },
  { index: 3, label: 'Sorting sections' },
  { index: 4, label: 'Planning chapters' },
  { index: 5, label: 'Writing the Lens Reading' },
];

const STATE_WORD: Record<StageState, string> = {
  waiting: 'Waiting',
  working: 'Working…',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Cancelled',
  interrupted: 'Interrupted',
  notrun: 'Not run',
};

function Mark({ state }: { state: StageState }) {
  if (state === 'done') return <Check className="w-4 h-4" strokeWidth={2.75} aria-hidden="true" />;
  if (state === 'working') return <span className="ui-spinner text-ui-sm" aria-hidden="true" />;
  if (state === 'failed') return <XCircle className="w-4 h-4" strokeWidth={2.25} aria-hidden="true" />;
  if (state === 'stopped' || state === 'interrupted') return <AlertTriangle className="w-4 h-4" strokeWidth={2.25} aria-hidden="true" />;
  return <span className="w-2 h-2 rounded-full border border-current" aria-hidden="true" />;
}

/**
 * The import pipeline as a calm stage list, like the splash: each stage has a mark and a status
 * word, the active stage is announced politely, and a determinate bar appears only when the task
 * reports a real percentage.
 */
export function PipelineStepper({
  currentStage,
  progressPercentage,
  status: statusProp,
  errorMessage,
  task,
  jobs = [],
  activeJob,
  showProgressTrack = true,
  announce = true,
  className = '',
}: PipelineStepperProps) {
  let isComplete = false;
  let isFailed = false;
  let isInterrupted = false;
  let isCancelled = false;

  const resolvedStatus = (statusProp || task?.status || (activeJob ? activeJob.status : '')).toLowerCase();
  if (resolvedStatus === 'completed') isComplete = true;
  else if (resolvedStatus === 'failed') isFailed = true;
  else if (resolvedStatus === 'interrupted') isInterrupted = true;
  else if (resolvedStatus === 'cancelled') isCancelled = true;

  // Fallback to the jobs array when no task is given
  if (!task && jobs.length > 0 && !activeJob) {
    const hasCompletedAny = jobs.some((j) => j.status === 'COMPLETED');
    const hasFailedAny = jobs.some((j) => j.status.toLowerCase() === 'failed');
    const hasInterruptedAny = jobs.some((j) => j.status.toUpperCase() === 'INTERRUPTED');
    if (hasCompletedAny && !hasFailedAny && !hasInterruptedAny) isComplete = true;
    else if (hasFailedAny) isFailed = true;
    else if (hasInterruptedAny) isInterrupted = true;
  }

  let resolvedStage: PipelineStageNumber = 1;
  if (typeof currentStage === 'number' && currentStage >= 1 && currentStage <= 5) {
    resolvedStage = Math.round(currentStage) as PipelineStageNumber;
  } else if (task && typeof task.currentStage === 'number' && task.currentStage >= 1 && task.currentStage <= 5) {
    resolvedStage = task.currentStage;
  } else if (activeJob) {
    const jobType = activeJob.type;
    if (jobType === 'INGEST' || jobType === 'WEB_IMPORT') resolvedStage = 1;
    else if (jobType === 'SEMANTIC_INDEX') resolvedStage = 2;
    else if (jobType === 'CLASSIFICATION') resolvedStage = 3;
    else if (jobType === 'SYNOPSIS' || jobType === 'OUTLINE') resolvedStage = 4;
    else if (jobType === 'SYNTHESIS') resolvedStage = 5;
  } else if (task?.stage) {
    const s = task.stage as string;
    if (['synthesis', 'synthesizing', 'attribution', 'ready', 'done'].includes(s)) resolvedStage = 5;
    else if (['outline', 'synopsis', 'planning'].includes(s)) resolvedStage = 4;
    else if (['classify', 'classification'].includes(s)) resolvedStage = 3;
    else if (['semantic_index', 'indexing'].includes(s)) resolvedStage = 2;
    else resolvedStage = 1;
  }
  if (isComplete) resolvedStage = 5;

  // Only a percentage the backend reported counts; no invented progress.
  const reported = progressPercentage ?? task?.progressPercentage ?? task?.progress ?? (activeJob ? activeJob.progress : undefined);
  const knownProgress = typeof reported === 'number' && Number.isFinite(reported) ? Math.min(100, Math.max(0, Math.round(reported))) : null;
  const isHalted = isFailed || isInterrupted || isCancelled;

  const items = STAGES.map((s) => {
    let state: StageState;
    if (isComplete || s.index < resolvedStage) state = 'done';
    else if (s.index === resolvedStage) {
      state = isFailed ? 'failed' : isCancelled ? 'stopped' : isInterrupted ? 'interrupted' : 'working';
    } else state = isHalted ? 'notrun' : 'waiting';
    return { ...s, state };
  });

  const active = items.find((i) => i.index === resolvedStage)!;
  const announcement = isComplete
    ? 'Import finished. All stages done.'
    : `Stage ${resolvedStage} of 5, ${active.label}: ${STATE_WORD[active.state].replace('…', '')}.`;

  return (
    <div className={cx('w-full max-w-xl flex flex-col gap-3', className)} role="group" aria-label="Import stages">
      <ol className="flex flex-col gap-1.5">
        {items.map((item) => (
          <li
            key={item.index}
            aria-current={item.state === 'working' ? 'step' : undefined}
            className={cx(
              'grid grid-cols-[1.25rem_1fr_auto] items-center gap-2.5 text-ui-sm',
              item.state === 'working' && 'text-ink font-semibold',
              item.state === 'done' && 'text-ink',
              item.state === 'failed' && 'text-err font-bold',
              (item.state === 'stopped' || item.state === 'interrupted') && 'text-ink font-semibold',
              (item.state === 'waiting' || item.state === 'notrun') && 'text-ink-muted',
            )}
          >
            <span
              className={cx(
                'flex items-center justify-center',
                item.state === 'done' && 'text-ok',
                item.state === 'working' && 'text-accent-ink',
                item.state === 'interrupted' && 'text-warn',
              )}
            >
              <Mark state={item.state} />
            </span>
            <span className="min-w-0">{item.label}</span>
            <span className={cx('text-caption font-semibold', item.state === 'done' && 'text-ok')}>
              {STATE_WORD[item.state]}
            </span>
          </li>
        ))}
      </ol>

      {errorMessage && (
        <p className="text-caption text-err" role="alert">
          {errorMessage}
        </p>
      )}

      {showProgressTrack && knownProgress !== null && !isComplete && !isHalted && (
        <div className="flex items-center gap-3">
          <div
            className="flex-1 h-1.5 rounded-pill bg-subtle overflow-hidden border border-line"
            role="progressbar"
            aria-valuenow={knownProgress}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Import progress"
          >
            <div className="h-full bg-accent transition-[width] duration-200 ease-out" style={{ width: `${knownProgress}%` }} />
          </div>
          <span className="text-caption font-semibold text-ink tabular-nums">{knownProgress}%</span>
        </div>
      )}

      {announce && (
        <p className="sr-only" aria-live="polite">
          {announcement}
        </p>
      )}
    </div>
  );
}

export default PipelineStepper;
