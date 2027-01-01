import { create } from 'zustand';
import { apiClient, apiFetch, sseUrl } from '../api/client';
import { queryClient } from '../api/queryClient';
import { ImportTask, RawImportTask, normalizeImportTask } from '../types/domain';
import { playSuccessSound } from '../hooks/useSoundEffects';
import { askReplaceDuplicate } from './useModalStore';
import { toast } from './useToastStore';
import { errorMessage as failure } from '../lib/errorMessage';

/** Thrown when the user cancels a duplicate import: callers say nothing, it is not an error. */
export class ImportCancelledError extends Error {
  constructor() {
    super('Import cancelled');
    this.name = 'ImportCancelledError';
  }
}

interface QueueApiResponse {
  success: boolean;
  active: RawImportTask | null;
  queued: RawImportTask[];
  history: RawImportTask[];
  totalCount: number;
  pendingCount: number;
}

export interface ImportLogEntry {
  id: string | number;
  taskId?: string | null;
  timestamp: string;
  level?: string;
  message: string;
}

interface ImportQueueState {
  activeTask: ImportTask | null;
  queuedTasks: ImportTask[];
  historyTasks: ImportTask[];
  allTasks: ImportTask[];
  totalCount: number;
  pendingCount: number;
  isLoading: boolean;
  isPolling: boolean;
  hasActiveWork: boolean;
  etaSeconds: number | null;
  elapsedSeconds: number;
  logs: ImportLogEntry[];

  // Actions
  fetchQueue: () => Promise<void>;
  initSSE: () => void;
  fetchLogs: (taskId?: string) => Promise<void>;
  clearLogs: () => void;
  enqueueFiles: (files: File[], dossierId?: string, replace?: boolean) => Promise<ImportTask[]>;
  enqueuePaste: (data: {
    title: string;
    author?: string;
    text: string;
    dossierId?: string;
    dossierTitle?: string;
    isNewDossier?: boolean;
    replace?: boolean;
  }) => Promise<ImportTask>;
  enqueueWeb: (data: {
    url: string;
    title?: string;
    author?: string;
    dossierId?: string;
    description?: string;
    contentType?: string;
  }) => Promise<ImportTask>;
  enqueueWebMulti: (data: {
    sources: { url: string; title: string }[];
    title?: string;
    dossierId?: string;
    description?: string;
    contentType?: string;
  }) => Promise<ImportTask>;
  cancelTask: (id: string) => Promise<boolean>;
  retryTask: (id: string) => Promise<ImportTask | null>;
  reorderTasks: (taskIds: string[]) => Promise<void>;
  removeTask: (id: string) => Promise<boolean>;
  clearCompleted: () => Promise<void>;
}

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let sseSource: EventSource | null = null;
let sseRetryTimer: ReturnType<typeof setTimeout> | null = null;

function setupSSE(set: any, get: any) {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;
  if (sseSource && sseSource.readyState !== EventSource.CLOSED) return;

  try {
    const url = sseUrl('/api/import/queue/events');
    const es = new EventSource(url);
    sseSource = es;

    es.addEventListener('telemetry', (e: MessageEvent) => {
      try {
        const data = JSON.parse(e.data);
        if (!data || !data.taskId) return;
        set((state: ImportQueueState) => {
          if (state.activeTask && state.activeTask.id === data.taskId) {
            const updatedActive: ImportTask = {
              ...state.activeTask,
              currentStage: data.currentStage ?? state.activeTask.currentStage,
              stageName: data.stageName ?? state.activeTask.stageName,
              progressPercentage: data.progressPercentage ?? state.activeTask.progressPercentage,
              progress: data.progressPercentage ?? state.activeTask.progress,
              status: data.status ?? state.activeTask.status,
              stage: data.stage ?? state.activeTask.stage,
              stageLabel: data.stageLabel ?? state.activeTask.stageLabel,
            };
            return { activeTask: updatedActive, hasActiveWork: true };
          } else if (!state.activeTask && data.status !== 'completed') {
            // Task active before fetchQueue finished - trigger immediate fetchQueue to sync full task
            void get().fetchQueue();
          }
          return state;
        });
      } catch (err) {
        console.warn('[useImportQueueStore] SSE telemetry parse error:', err);
      }
    });

    es.addEventListener('queue', (e: MessageEvent) => {
      try {
        const queueData = JSON.parse(e.data);
        if (queueData) {
          if (queueData.active) {
            const active = normalizeImportTask(queueData.active);
            set({
              activeTask: active,
              pendingCount: (queueData.queued?.length || 0) + 1,
              hasActiveWork: true,
            });
          }
          void get().fetchQueue();
        }
      } catch (err) {
        console.warn('[useImportQueueStore] SSE queue parse error:', err);
      }
    });

    es.addEventListener('log', (e: MessageEvent) => {
      try {
        const log = JSON.parse(e.data);
        if (!log || !log.message) return;
        set((state: ImportQueueState) => {
          if (state.logs.some((l) => l.id === log.id)) return state;
          const next = [...state.logs, log];
          if (next.length > 250) next.shift();
          return { logs: next };
        });
      } catch (err) {
        console.warn('[useImportQueueStore] SSE log parse error:', err);
      }
    });

    es.onerror = () => {
      try {
        es.close();
      } catch (_) {}
      sseSource = null;
      if (sseRetryTimer) clearTimeout(sseRetryTimer);
      sseRetryTimer = setTimeout(() => {
        setupSSE(set, get);
      }, 5000);
    };
  } catch (err) {
    console.warn('[useImportQueueStore] Failed to establish SSE connection:', err);
  }
}

export const useImportQueueStore = create<ImportQueueState>((set, get) => {
  // The estimate comes from the backend, from earlier imports on this computer
  // (services/ingestion/importProgress.js; UI standard v3 §13). It replaced a
  // rate extrapolated from this import's own progress ticks, which jump in
  // fixed steps per stage and so gave confident but unfounded numbers.
  const calculateEta = (activeTask: ImportTask | null): { etaSeconds: number | null; elapsedSeconds: number } => {
    if (!activeTask || !activeTask.startedAt) return { etaSeconds: null, elapsedSeconds: 0 };
    const elapsedSeconds = Math.max(0, Math.round((Date.now() - new Date(activeTask.startedAt).getTime()) / 1000));
    const remaining = activeTask.progressInfo?.estimate?.remainingSec;
    return { etaSeconds: typeof remaining === 'number' ? remaining : null, elapsedSeconds };
  };

  const scheduleNextPoll = (hasPendingWork: boolean) => {
    if (pollTimer) clearTimeout(pollTimer);
    const interval = hasPendingWork ? 1000 : 5000;
    pollTimer = setTimeout(() => {
      void get().fetchQueue();
    }, interval);
  };

  return {
    activeTask: null,
    queuedTasks: [],
    historyTasks: [],
    allTasks: [],
    totalCount: 0,
    pendingCount: 0,
    isLoading: false,
    isPolling: false,
    hasActiveWork: false,
    etaSeconds: null,
    elapsedSeconds: 0,
    logs: [],

    initSSE: () => setupSSE(set, get),

    fetchLogs: async (taskId?: string) => {
      try {
        const url = taskId ? `/api/import/queue/${taskId}/logs` : '/api/import/queue/logs';
        const res = await apiClient<{ success: boolean; logs: ImportLogEntry[] }>(url);
        if (res && Array.isArray(res.logs)) {
          set((state) => {
            const merged = [...state.logs];
            const seen = new Set(merged.map((l) => l.id));
            for (const item of res.logs) {
              if (!seen.has(item.id)) {
                merged.push(item);
                seen.add(item.id);
              }
            }
            merged.sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0));
            return { logs: merged.slice(-250) };
          });
        }
      } catch (err) {
        console.warn('[useImportQueueStore] fetchLogs error:', err);
      }
    },

    clearLogs: () => set({ logs: [] }),

    fetchQueue: async () => {
      setupSSE(set, get);
      try {
        const res = await apiClient<QueueApiResponse>('/api/import/queue');
        const active = res.active ? normalizeImportTask(res.active) : null;
        const queued = (res.queued || []).map(normalizeImportTask);
        const rawHistory = (res.history || []).map(normalizeImportTask);
        const booksQueryState = queryClient.getQueryState(['books']);
        const isBooksRefetching =
          queryClient.isFetching({ queryKey: ['books'] }) > 0 ||
          Boolean(booksQueryState?.isInvalidated);

        const booksCache = queryClient.getQueryData<any>(['books']);
        const cachedBookList = Array.isArray(booksCache)
          ? booksCache
          : Array.isArray(booksCache?.books)
          ? booksCache.books
          : null;
        const knownBookIds = cachedBookList ? new Set(cachedBookList.map((b: any) => b.id)) : null;

        const prevActiveTaskId = get().activeTask?.id;
        const now = Date.now();

        const history = rawHistory.filter((t) => {
          if (['completed', 'failed', 'cancelled', 'interrupted'].includes(t.status)) {
            const bId = t.bookId || (t as any).book_id;
            // Protect newly finished tasks during the React Query cache refetch window
            if (isBooksRefetching) return true;
            if (t.id === prevActiveTaskId) return true;
            if (t.completedAt && now - new Date(t.completedAt).getTime() < 60000) return true;

            // When books cache is settled, prune tasks for deleted books
            if (bId && knownBookIds && !knownBookIds.has(bId)) {
              return false;
            }
          }
          return true;
        });

        const allTasks = [...(active ? [active] : []), ...queued, ...history];
        const pendingCount = queued.length + (active ? 1 : 0);
        const { etaSeconds, elapsedSeconds } = calculateEta(active);

        // Compute hasActiveWork: active OR queued OR recentFailed (within 30s)
        const recentFailed = history.some((t) => {
          const time = t.completedAt || t.startedAt || t.createdAt;
          return t.status === 'failed' && time && now - new Date(time).getTime() < 30000;
        });
        const hasActiveWork = Boolean(active || queued.length > 0 || recentFailed);

        const prevActive = get().activeTask;
        const prevPending = get().pendingCount;
        const prevCompletedIds = new Set(
          (get().historyTasks || []).filter((t) => t.status === 'completed').map((t) => t.id)
        );
        const hasNewlyCompletedTask = history.some(
          (t) => t.status === 'completed' && !prevCompletedIds.has(t.id)
        );
        const prevCompletedCount = (get().historyTasks || []).filter((t) => t.status === 'completed').length;
        const curCompletedCount = history.filter((t) => t.status === 'completed').length;
        const taskJustFinished =
          hasNewlyCompletedTask ||
          Boolean(prevActive && !active) ||
          curCompletedCount > prevCompletedCount ||
          (prevPending > 0 && pendingCount === 0);

        if (taskJustFinished) {
          if (curCompletedCount > prevCompletedCount || hasNewlyCompletedTask) {
            playSuccessSound();
          }
          queryClient.invalidateQueries({ queryKey: ['books'] });
          queryClient.invalidateQueries({ queryKey: ['book'] });
          queryClient.invalidateQueries({ queryKey: ['chapters'] });
          queryClient.invalidateQueries({ queryKey: ['chapter'] });
          queryClient.invalidateQueries({ queryKey: ['smart-chapters'] });
          queryClient.invalidateQueries({ queryKey: ['editorial'] });
          queryClient.invalidateQueries({ queryKey: ['editorial-progress'] });
          queryClient.invalidateQueries({ queryKey: ['book-lifecycle'] });
          queryClient.invalidateQueries({ queryKey: ['sources'] });
          queryClient.invalidateQueries({ queryKey: ['book-synopsis'] });
          queryClient.invalidateQueries({ queryKey: ['resume-target'] });
          try {
            window.dispatchEvent(new CustomEvent('dunnelens:books-changed'));
          } catch {}
        }

        set({
          activeTask: active,
          queuedTasks: queued,
          historyTasks: history,
          allTasks,
          totalCount: res.totalCount || allTasks.length,
          pendingCount,
          etaSeconds,
          elapsedSeconds,
          hasActiveWork,
        });

        scheduleNextPoll(pendingCount > 0);
      } catch (err) {
        console.warn('[useImportQueueStore] fetchQueue error:', err);
        scheduleNextPoll(false);
      }
    },

    enqueueFiles: async (files: File[], dossierId?: string, replace?: boolean) => {
      const formData = new FormData();
      for (const file of files) {
        formData.append('files', file);
      }
      if (dossierId) formData.append('dossierId', dossierId);
      if (replace) formData.append('replace', 'true');


      const res = await apiFetch('/api/import/queue/files', {
        method: 'POST',
        body: formData,
      });

      if (res.status === 409) {
        const errJson = await res.json().catch(() => ({}));
        const shouldReplace = await askReplaceDuplicate(errJson.existingBookTitle, errJson.existingBookDetails);
        if (shouldReplace) {
          return get().enqueueFiles(files, dossierId, true);
        }
        throw new ImportCancelledError();
      }

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || `Upload failed with status ${res.status}`);
      }

      const json = (await res.json()) as { success: boolean; tasks: RawImportTask[] };
      const tasks = (json.tasks || []).map(normalizeImportTask);
      void get().fetchQueue();
      return tasks;
    },

    enqueuePaste: async (data) => {
      try {
        const res = await apiClient<{ success: boolean; task: RawImportTask }>('/api/import/queue/paste', {
          method: 'POST',
          body: JSON.stringify(data),
        });
        const task = normalizeImportTask(res.task);
        void get().fetchQueue();
        return task;
      } catch (err: any) {
        if (err?.status === 409 || err?.message?.includes('already exists')) {
          const shouldReplace = await askReplaceDuplicate(err?.data?.existingBookTitle, err?.data?.existingBookDetails);
          if (shouldReplace) {
            return get().enqueuePaste({ ...data, replace: true });
          }
          throw new ImportCancelledError();
        }
        throw err;
      }
    },

    enqueueWeb: async (data) => {
      const res = await apiClient<{ success: boolean; task: RawImportTask }>('/api/import/queue/web', {
        method: 'POST',
        body: JSON.stringify(data),
      });
      const task = normalizeImportTask(res.task);
      void get().fetchQueue();
      return task;
    },

    enqueueWebMulti: async (data) => {
      const res = await apiClient<{ success: boolean; task: RawImportTask }>('/api/import/queue/web-multi', {
        method: 'POST',
        body: JSON.stringify(data),
      });
      const task = normalizeImportTask(res.task);
      void get().fetchQueue();
      return task;
    },

    cancelTask: async (id: string) => {
      try {
        const res = await apiClient<{ success: boolean }>(`/api/import/queue/${id}/cancel`, {
          method: 'POST',
        });
        void get().fetchQueue();
        return res.success;
      } catch (err) {
        console.warn('cancelTask error:', err);
        toast.error(failure(err, 'The import could not be cancelled. Try again in a moment.'));
        return false;
      }
    },

    retryTask: async (id: string) => {
      try {
        const res = await apiClient<{ success: boolean; task: RawImportTask }>(`/api/import/queue/${id}/retry`, {
          method: 'POST',
        });
        const task = normalizeImportTask(res.task);
        void get().fetchQueue();
        return task;
      } catch (err) {
        console.warn('retryTask error:', err);
        toast.error(failure(err, 'The import could not be started again.'));
        return null;
      }
    },

    reorderTasks: async (taskIds: string[]) => {
      try {
        await apiClient('/api/import/queue/reorder', {
          method: 'POST',
          body: JSON.stringify({ taskIds }),
        });
        void get().fetchQueue();
      } catch (err) {
        console.warn('reorderTasks error:', err);
        toast.error(failure(err, 'The queue order could not be changed.'));
      }
    },

    removeTask: async (id: string) => {
      try {
        const res = await apiClient<{ success: boolean }>(`/api/import/queue/${id}`, {
          method: 'DELETE',
        });
        void get().fetchQueue();
        return res.success;
      } catch (err) {
        console.warn('removeTask error:', err);
        toast.error(failure(err, 'The import could not be removed from the list.'));
        return false;
      }
    },

    clearCompleted: async () => {
      try {
        await apiClient('/api/import/queue/clear-completed', {
          method: 'POST',
        });
        void get().fetchQueue();
      } catch (err) {
        console.warn('clearCompleted error:', err);
        toast.error(failure(err, 'The finished imports could not be cleared.'));
      }
    },
  };
});
