import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Loader2 } from '@/components/ui/icons';
import { useImportQueueStore } from '../../store/useImportQueueStore';
import type { ImportTask } from '../../types/domain';
import { useImportProgressText } from '../../lib/importProgress';

const RECENT_MS = 30_000;

function finishedRecently(t: ImportTask, now: number): boolean {
  const time = t.completedAt || t.startedAt || t.createdAt;
  return Boolean(time) && now - new Date(time as string).getTime() < RECENT_MS;
}

/**
 * Import queue status in the sidebar footer: the running import with its
 * stage and progress, how many are waiting, and a short-lived note when one
 * finishes or fails. Links to the Import page, which has the full controls.
 * Renders nothing while the queue is idle. Live updates come from the queue
 * store (Layout calls fetchQueue, which opens the SSE stream). In the icon strip only the
 * state's icon shows, and the rest opens beside it on hover and focus.
 */
export function SidebarQueue({ strip = false }: { strip?: boolean }) {
  const { activeTask, queuedTasks, historyTasks } = useImportQueueStore();
  const progressText = useImportProgressText(activeTask);
  const [now, setNow] = useState(() => Date.now());
  const prevActive = useRef<ImportTask | null>(null);
  const [justFinished, setJustFinished] = useState<ImportTask | null>(null);

  useEffect(() => {
    const prev = prevActive.current;
    if (prev && !activeTask) {
      const done = historyTasks.find((t) => t.id === prev.id);
      if (done) setJustFinished(done);
    }
    prevActive.current = activeTask;
  }, [activeTask, historyTasks]);

  // Re-render while a "recent" note is showing so it disappears on time.
  useEffect(() => {
    if (!justFinished) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, [justFinished]);

  const recentFailure = historyTasks.find((t) => t.status === 'failed' && finishedRecently(t, now));
  const recentDone = justFinished?.status === 'completed' && finishedRecently(justFinished, now) ? justFinished : null;

  if (!activeTask && queuedTasks.length === 0 && !recentFailure && !recentDone) return null;

  const waiting = queuedTasks.length;
  const progress = activeTask ? Math.max(0, Math.min(100, Math.round(activeTask.progress))) : 0;

  const StripIcon = activeTask || waiting > 0 ? Loader2 : recentFailure ? AlertCircle : CheckCircle2;
  const tone = activeTask || waiting > 0 ? undefined : recentFailure ? 'err' : 'ok';

  return (
    <Link to="/import" className="shell-queue" aria-label="Import queue: open the Import page">
      {strip ? (
        <span className="shell-queue-row" data-tone={tone}>
          <StripIcon className={`shell-queue-icon${activeTask ? ' motion-safe:animate-spin' : ''}`} aria-hidden="true" />
        </span>
      ) : null}
      <span className="shell-queue-body">
        {activeTask ? (
          <>
            <span className="shell-queue-row">
              <Loader2 className="shell-queue-icon motion-safe:animate-spin" aria-hidden="true" />
              <span className="shell-queue-title" title={activeTask.sourceTitle}>
                {activeTask.sourceTitle || 'Importing'}
              </span>
            </span>
            <span
              className="shell-queue-bar"
              role="progressbar"
              aria-label={`Importing ${activeTask.sourceTitle || 'a book'}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress}
            >
              <span style={{ width: `${Math.max(4, progress)}%` }} />
            </span>
            <span className="shell-queue-meta">
              {[progressText?.step || activeTask.stageName || activeTask.stageLabel, `${progress}%`].join(' · ')}
            </span>
            <span className="shell-queue-meta" data-tone={progressText?.quiet ? 'warn' : undefined}>
              {progressText?.quiet
                ? 'No progress lately: open Import'
                : [progressText?.estimateShort, progressText?.heartbeat].filter(Boolean).join(' · ')}
            </span>
          </>
        ) : recentFailure ? (
          <span className="shell-queue-row" data-tone="err">
            <AlertCircle className="shell-queue-icon" aria-hidden="true" />
            <span className="shell-queue-title" title={recentFailure.sourceTitle}>
              Import failed: {recentFailure.sourceTitle}
            </span>
          </span>
        ) : recentDone ? (
          <span className="shell-queue-row" data-tone="ok">
            <CheckCircle2 className="shell-queue-icon" aria-hidden="true" />
            <span className="shell-queue-title" title={recentDone.sourceTitle}>
              Imported {recentDone.sourceTitle}
            </span>
          </span>
        ) : null}
        {waiting > 0 ? <span className="shell-queue-meta">{waiting} waiting</span> : null}
      </span>
    </Link>
  );
}
