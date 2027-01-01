import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Clock,
  ArrowUp,
  ArrowDown,
  Trash2,
  RotateCw,
  XCircle,
  BookOpen,
  FileText,
  Globe,
  Clipboard,
  Terminal,
  ChevronDown,
  ChevronUp,
  ImportTray,
  NoProvenance,
} from '@/components/ui/icons';
import { useImportQueueStore } from '../../store/useImportQueueStore';
import { PipelineStepper } from './PipelineStepper';
import { ImportProgressLines } from './ImportProgressLines';
import { formatRelativeTime } from '../../lib/relativeTime';
import { missingSourcesText } from '../../lib/importProgress';
import { toast } from '../../store/useToastStore';
import { apiClient } from '../../api/client';
import { queryClient } from '../../api/queryClient';
import type { ImportTask } from '../../types/domain';
import { Badge, Button, Card, IconButton } from '../ui';
import { EmptyState } from '../shared/EmptyState';

export function QueueManager() {
  const navigate = useNavigate();
  const {
    activeTask,
    queuedTasks,
    historyTasks,
    allTasks,
    elapsedSeconds,
    cancelTask,
    retryTask,
    reorderTasks,
    removeTask,
    clearCompleted,
    fetchQueue,
    logs,
    fetchLogs,
    clearLogs,
  } = useImportQueueStore();

  const [isLogsExpanded, setIsLogsExpanded] = useState(false);
  const logsContainerRef = useRef<HTMLDivElement>(null);

  // Auto-scroll detailed logs container to bottom when new logs arrive
  useEffect(() => {
    if (isLogsExpanded && logsContainerRef.current) {
      logsContainerRef.current.scrollTop = logsContainerRef.current.scrollHeight;
    }
  }, [logs, isLogsExpanded]);

  const handleOpenBook = async (bookId: string, taskArg?: ImportTask) => {
    const task =
      taskArg ||
      historyTasks.find((t) => t.bookId === bookId) ||
      allTasks.find((t) => t.bookId === bookId);

    const statusUpper = task?.status ? String(task.status).toUpperCase() : null;
    const isCompletedOrFailed = statusUpper === 'COMPLETED' || statusUpper === 'FAILED';

    const now = Date.now();
    const taskTime = task?.completedAt || task?.startedAt || task?.createdAt;
    const parsedTime = taskTime ? new Date(taskTime).getTime() : NaN;
    const isFresh = !Number.isNaN(parsedTime)
      ? now - parsedTime < 60_000
      : Boolean(task && statusUpper === 'COMPLETED');

    try {
      void queryClient.invalidateQueries({ queryKey: ['books'] });
      void queryClient.invalidateQueries({ queryKey: ['book', bookId] });

      const res = await apiClient<{ id?: string; book?: { id?: string } }>(`/api/books/${bookId}`);
      if (res && (res.id || res.book?.id)) {
        navigate(`/book/${bookId}`);
        return;
      }

      if (isFresh) {
        void queryClient.refetchQueries({ queryKey: ['books'], type: 'all' });
        navigate(`/book/${bookId}`);
        return;
      }

      if (isCompletedOrFailed) {
        toast.error('This book has been deleted.');
        void fetchQueue();
        return;
      }

      navigate(`/book/${bookId}`);
    } catch (err: any) {
      const isNotFound =
        err?.status === 404 ||
        err?.message?.includes('not found') ||
        err?.message?.includes('404');

      if (isNotFound) {
        if (isFresh) {
          void queryClient.refetchQueries({ queryKey: ['books'], type: 'all' });
          navigate(`/book/${bookId}`);
          return;
        }

        if (isCompletedOrFailed) {
          toast.error('This book has been deleted.');
          void fetchQueue();
          return;
        }
      }

      navigate(`/book/${bookId}`);
    }
  };

  const handleMoveUp = (index: number) => {
    if (index <= 0) return;
    const newOrder = [...queuedTasks];
    const [moved] = newOrder.splice(index, 1);
    newOrder.splice(index - 1, 0, moved);
    void reorderTasks(newOrder.map((t) => t.id));
  };

  const handleMoveDown = (index: number) => {
    if (index >= queuedTasks.length - 1) return;
    const newOrder = [...queuedTasks];
    const [moved] = newOrder.splice(index, 1);
    newOrder.splice(index + 1, 0, moved);
    void reorderTasks(newOrder.map((t) => t.id));
  };

  const sourceIcon = (type: string) => {
    switch (type) {
      case 'file':
        return FileText;
      case 'paste':
        return Clipboard;
      case 'web':
      case 'web_multi':
        return Globe;
      default:
        return BookOpen;
    }
  };

  const sourceWord = (type: string) =>
    type === 'file' ? 'File' : type === 'paste' ? 'Pasted text' : type === 'web_multi' ? 'Web pages' : type === 'web' ? 'Web page' : 'Import';


  const nothing = !activeTask && queuedTasks.length === 0 && historyTasks.length === 0;

  if (nothing) {
    return (
      <EmptyState
        icon={ImportTray}
        title="Nothing in the queue"
        body="Imports you start from a file, a web page or pasted text wait here and run one at a time. Finished and failed imports stay listed until you clear them."
      />
    );
  }

  const ActiveIcon = activeTask ? sourceIcon(activeTask.type) : FileText;

  return (
    <div className="w-full space-y-8">
      {/* ── Running now ── */}
      {activeTask && (
        <section aria-labelledby="queue-running" className="space-y-3">
          <h2 id="queue-running" className="text-h4 font-head font-bold text-ink">
            Running now
          </h2>
          <Card padding="lg" className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0 flex-1">
                <ActiveIcon className="w-5 h-5 text-ink-muted shrink-0 mt-0.5" aria-hidden="true" />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-ui font-semibold text-ink break-words" title={activeTask.sourceTitle}>
                      {activeTask.sourceTitle}
                    </h3>
                    <Badge tone="info">Importing</Badge>
                  </div>
                  <div className="mt-0.5">
                    <ImportProgressLines task={activeTask} elapsedSeconds={elapsedSeconds} prefix={sourceWord(activeTask.type)} />
                  </div>
                </div>
              </div>
              <Button variant="danger" size="sm" icon={XCircle} onClick={() => void cancelTask(activeTask.id)}>
                Cancel import
              </Button>
            </div>

            <div className="border-t border-line pt-4">
              <PipelineStepper task={activeTask} />
            </div>

            {/* Detailed log, on request */}
            <div className="border-t border-line pt-3">
              <Button
                variant="quiet"
                size="sm"
                icon={Terminal}
                trailingIcon={isLogsExpanded ? ChevronUp : ChevronDown}
                aria-expanded={isLogsExpanded}
                aria-controls="queue-log"
                onClick={() => {
                  const nextState = !isLogsExpanded;
                  setIsLogsExpanded(nextState);
                  if (nextState) void fetchLogs(activeTask.id);
                }}
              >
                {isLogsExpanded ? 'Hide log' : 'Show log'} ({logs.length} {logs.length === 1 ? 'line' : 'lines'})
              </Button>

              {isLogsExpanded && (
                <div id="queue-log" className="mt-2 rounded-md border border-line bg-subtle">
                  <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-line text-caption text-ink-muted">
                    <span>Import log</span>
                    <Button variant="quiet" size="sm" onClick={clearLogs}>
                      Clear log
                    </Button>
                  </div>
                  <div ref={logsContainerRef} className="max-h-60 overflow-y-auto p-3 space-y-1 font-mono text-micro text-ink select-text">
                    {logs.length === 0 ? (
                      <p className="text-ink-muted py-2 text-center text-caption font-ui">No log lines yet.</p>
                    ) : (
                      logs.map((log) => (
                        <div key={log.id} className="flex items-start gap-2 leading-relaxed">
                          <span className="text-ink-muted shrink-0">{new Date(log.timestamp).toLocaleTimeString()}</span>
                          <span
                            className={
                              log.level === 'error'
                                ? 'text-err font-semibold'
                                : log.level === 'warn'
                                ? 'text-ink font-semibold'
                                : 'text-ink'
                            }
                          >
                            {log.level === 'error' ? 'Error: ' : log.level === 'warn' ? 'Warning: ' : ''}
                            {log.message}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          </Card>
        </section>
      )}

      {/* ── Waiting ── */}
      {queuedTasks.length > 0 && (
        <section aria-labelledby="queue-waiting" className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="queue-waiting" className="text-h4 font-head font-bold text-ink">
              Waiting <span className="text-ink-muted font-semibold">({queuedTasks.length})</span>
            </h2>
            <span className="text-caption text-ink-muted">Imports run one at a time, top first.</span>
          </div>

          <ol className="rounded-md border border-line bg-surface divide-y divide-line">
            {queuedTasks.map((task, idx) => {
              const Icon = sourceIcon(task.type);
              const queued = task.createdAt ? formatRelativeTime(task.createdAt) : null;
              return (
                <li key={task.id} className="px-3 py-2.5 flex flex-wrap items-center gap-3">
                  <span className="w-6 text-center text-caption font-semibold text-ink-muted tabular-nums shrink-0" aria-label={`Position ${idx + 1}`}>
                    {idx + 1}
                  </span>
                  <Icon className="w-5 h-5 text-ink-muted shrink-0" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="text-ui-sm font-semibold text-ink truncate" title={task.sourceTitle}>
                      {task.sourceTitle}
                    </p>
                    <p className="text-caption text-ink-muted truncate">
                      {[
                        sourceWord(task.type),
                        task.sourceMeta?.dossierTitle ? `Into ${task.sourceMeta.dossierTitle}` : null,
                        queued ? `Added ${queued}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  <Badge icon={Clock}>Waiting</Badge>
                  <div className="flex items-center gap-1 shrink-0">
                    <IconButton icon={ArrowUp} size="sm" label="Move up in queue" disabled={idx === 0} onClick={() => handleMoveUp(idx)} />
                    <IconButton
                      icon={ArrowDown}
                      size="sm"
                      label="Move down in queue"
                      disabled={idx === queuedTasks.length - 1}
                      onClick={() => handleMoveDown(idx)}
                    />
                    <IconButton icon={Trash2} size="sm" label={`Remove ${task.sourceTitle} from queue`} onClick={() => void removeTask(task.id)} />
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {/* ── Finished ── */}
      {historyTasks.length > 0 && (
        <section aria-labelledby="queue-finished" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="queue-finished" className="text-h4 font-head font-bold text-ink">
              Finished <span className="text-ink-muted font-semibold">({historyTasks.length})</span>
            </h2>
            <Button variant="quiet" size="sm" icon={Trash2} onClick={() => void clearCompleted()}>
              Clear finished
            </Button>
          </div>

          <ul className="rounded-md border border-line bg-surface divide-y divide-line">
            {historyTasks.slice(0, 10).map((task) => {
              const isCompleted = task.status === 'completed';
              const isFailed = task.status === 'failed' || task.status === 'interrupted';
              const Icon = sourceIcon(task.type);
              const rel = formatRelativeTime(task.completedAt || task.startedAt || task.createdAt);
              const when = rel ? (rel === 'just now' ? 'Just now' : rel.charAt(0).toUpperCase() + rel.slice(1)) : null;
              const missingSources = isCompleted ? missingSourcesText(task) : null;
              const meta = isFailed
                ? (task.error || 'The import stopped before it finished').replace(/\.$/, '')
                : missingSources || sourceWord(task.type);

              return (
                <li key={task.id} className="px-3 py-2.5 flex flex-wrap items-center gap-3">
                  <Icon className="w-5 h-5 text-ink-muted shrink-0" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="text-ui-sm font-semibold text-ink truncate" title={task.sourceTitle}>
                      {task.sourceTitle}
                    </p>
                    <p className={`text-caption truncate ${isFailed ? 'text-err' : 'text-ink-muted'}`} title={meta}>
                      {[meta, when].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  {missingSources ? (
                    <Badge tone="warn" icon={NoProvenance}>Sources incomplete</Badge>
                  ) : isCompleted ? (
                    <Badge tone="ok">Done</Badge>
                  ) : isFailed ? (
                    <Badge tone="err">{task.status === 'interrupted' ? 'Interrupted' : 'Failed'}</Badge>
                  ) : (
                    <Badge icon={XCircle}>Cancelled</Badge>
                  )}
                  <div className="flex items-center gap-1 shrink-0">
                    {isCompleted && task.bookId && (
                      <Button size="sm" icon={BookOpen} onClick={() => void handleOpenBook(task.bookId!, task)}>
                        Open book
                      </Button>
                    )}
                    {!isCompleted && (
                      <Button size="sm" icon={RotateCw} onClick={() => void retryTask(task.id)}>
                        Retry
                      </Button>
                    )}
                    <IconButton icon={Trash2} size="sm" label={`Remove ${task.sourceTitle} from the list`} onClick={() => void removeTask(task.id)} />
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

export default QueueManager;
