import React, { useState, useEffect, useRef } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { FileUp, Globe, Clipboard, ListOrdered, CheckCircle2, AlertCircle, ArrowRight, ImportTray } from '@/components/ui/icons';
import { ImportDropzone } from '../components/import/ImportDropzone';
import { ImportCinematic } from '../components/import/ImportCinematic';
import { QueueManager } from '../components/import/QueueManager';
import { WebImportTab } from '../components/import/WebImportTab';
import { PasteImportTab } from '../components/import/PasteImportTab';
import { ImportCancelledError, useImportQueueStore } from '../store/useImportQueueStore';
import { missingSourcesText } from '../lib/importProgress';
import { toast } from '../store/useToastStore';
import { Book } from '../types/domain';
import { Button } from '../components/ui';
import type { IconComponent } from '@/components/ui/icons';

type TabKey = 'file' | 'web' | 'paste' | 'queue';

const TABS: { key: TabKey; label: string; icon: IconComponent }[] = [
  { key: 'file', label: 'File', icon: FileUp },
  { key: 'web', label: 'Web page', icon: Globe },
  { key: 'paste', label: 'Pasted text', icon: Clipboard },
  { key: 'queue', label: 'Queue', icon: ListOrdered },
];

export function ImportRoute() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const {
    activeTask,
    pendingCount,
    enqueueFiles,
    cancelTask,
    retryTask,
    fetchQueue,
  } = useImportQueueStore();

  // Resolve active tab from URL param; default to 'file'
  const rawTab = searchParams.get('tab') as TabKey | null;
  const activeTab: TabKey =
    rawTab === 'web' || rawTab === 'paste' || rawTab === 'queue' ? rawTab : 'file';

  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccessMessage, setUploadSuccessMessage] = useState<string | null>(null);

  // Poll queue upon mount
  useEffect(() => {
    void fetchQueue();
  }, [fetchQueue]);

  const setTab = (tab: TabKey) => {
    if (tab === 'file') {
      setSearchParams({}, { replace: false });
    } else {
      setSearchParams({ tab }, { replace: false });
    }
    setUploadError(null);
  };

  // Keyboard navigation for tablist
  const tablistRef = useRef<HTMLDivElement>(null);
  const handleTablistKeyDown = (e: React.KeyboardEvent) => {
    const tabs = tablistRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    if (!tabs) return;
    const currentIndex = TABS.findIndex((t) => t.key === activeTab);
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = (currentIndex + 1) % TABS.length;
      setTab(TABS[next].key);
      tabs[next]?.focus();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const prev = (currentIndex - 1 + TABS.length) % TABS.length;
      setTab(TABS[prev].key);
      tabs[prev]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const idx = e.key === 'Home' ? 0 : TABS.length - 1;
      setTab(TABS[idx].key);
      tabs[idx]?.focus();
    }
  };

  // Handle files dropped/selected
  const handleFiles = async (files: File[]) => {
    if (!files || files.length === 0) return;
    setUploadError(null);
    setUploadSuccessMessage(null);

    try {
      const tasks = await enqueueFiles(files);
      queryClient.invalidateQueries({ queryKey: ['books'] });
      const firstTitle = tasks[0]?.sourceTitle || files[0]?.name || 'Document';
      const msg = tasks.length === 1
        ? `Import started in background: ${firstTitle}`
        : `Import started in background: ${tasks.length} files added to queue`;
      toast.success(msg);
      setTab('queue');
    } catch (err) {
      if (err instanceof ImportCancelledError) return;
      const errMessage = err instanceof Error ? err.message : 'Could not start importing the files.';
      setUploadError(errMessage);
      toast.error(errMessage);
    }
  };

  const handleImportSuccess = (book: Book) => {
    queryClient.invalidateQueries({ queryKey: ['books'] });
    toast.success(`Import started in background: ${book.title}`);
    setTab('queue');
  };

  return (
    <div className="w-full max-w-4xl mx-auto py-2 space-y-6">
      {/* ── Page header ── */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="max-w-2xl">
          <h1 className="font-head text-h1 font-extrabold text-ink tracking-tight">Add to library</h1>
          <p className="text-ui text-ink-muted mt-1">
            Import a book, paper or article. DunneLens keeps the original text and writes a Lens Reading from it in the background.
          </p>
        </div>

        {pendingCount > 0 && activeTab !== 'queue' && (
          <Button variant="quiet" size="sm" icon={ImportTray} className="self-start sm:self-auto shrink-0" onClick={() => setTab('queue')}>
            {pendingCount} {pendingCount === 1 ? 'import' : 'imports'} in the queue
          </Button>
        )}
      </div>

      {/* ── The running import (the Queue tab shows it in full instead) ── */}
      {activeTask && activeTab !== 'queue' && (
        <div className="space-y-3">
          <ImportCinematic
            task={activeTask}
            onCancel={() => void cancelTask(activeTask.id)}
            onRetry={() => void retryTask(activeTask.id)}
          />

          {activeTask.status === 'completed' && activeTask.bookId && (
            <div className="p-3 rounded-md border border-line bg-surface flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0 text-ui-sm">
                <CheckCircle2 className="w-5 h-5 text-ok shrink-0" aria-hidden="true" />
                <span className="font-semibold text-ink truncate">“{activeTask.sourceTitle}” is ready in your library.</span>
                {missingSourcesText(activeTask) && <span className="text-ink-muted">{missingSourcesText(activeTask)}.</span>}
              </div>
              <Button size="sm" trailingIcon={ArrowRight} onClick={() => navigate(`/book/${activeTask.bookId}`)}>
                Open book
              </Button>
            </div>
          )}
        </div>
      )}

      {/* ── Feedback ── */}
      {uploadSuccessMessage && (
        <div role="status" className="rounded-md border border-line bg-surface p-3 flex items-center gap-2.5 text-ui-sm text-ink">
          <CheckCircle2 className="w-4 h-4 text-ok shrink-0" aria-hidden="true" />
          <span>{uploadSuccessMessage}</span>
        </div>
      )}

      {uploadError && (
        <div role="alert" className="rounded-md border border-err/40 bg-err/10 p-3 flex items-center gap-2.5 text-ui-sm text-ink">
          <AlertCircle className="w-4 h-4 text-err shrink-0" aria-hidden="true" />
          <span>
            <strong className="text-err">Couldn’t add the files.</strong> {uploadError}
          </span>
        </div>
      )}

      {/* ── Tabs ── */}
      <div
        ref={tablistRef}
        role="tablist"
        aria-label="Import from"
        className="flex flex-wrap items-end gap-1 border-b border-line"
        onKeyDown={handleTablistKeyDown}
      >
        {TABS.map((tab) => {
          const isCurrent = tab.key === activeTab;
          const Icon = tab.icon;
          const isQueueTab = tab.key === 'queue';

          return (
            <button
              key={tab.key}
              id={`tab-${tab.key}`}
              role="tab"
              aria-selected={isCurrent}
              aria-controls={`tabpanel-${tab.key}`}
              tabIndex={isCurrent ? 0 : -1}
              onClick={() => setTab(tab.key)}
              type="button"
              className={`inline-flex items-center gap-2 min-h-[2.5rem] px-3.5 rounded-t-md text-ui-sm select-none transition-colors ${
                isCurrent
                  ? 'bg-select-wash text-select-ink font-extrabold shadow-[inset_0_-0.1875rem_0_rgb(var(--select-bar))]'
                  : 'text-ink-muted font-semibold hover:text-ink hover:bg-subtle'
              }`}
            >
              <Icon className="w-4 h-4" aria-hidden="true" />
              <span>{tab.label}</span>
              {isQueueTab && pendingCount > 0 && (
                <span className="px-1.5 rounded-pill text-micro font-bold tabular-nums bg-chip-bg text-chip-ink">
                  {pendingCount}
                  <span className="sr-only"> waiting or running</span>
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* ── Tab panels ── */}
      <div id={`tabpanel-${activeTab}`} role="tabpanel" aria-labelledby={`tab-${activeTab}`}>
        {activeTab === 'file' && (
          <div className="space-y-4 max-w-xl mx-auto pt-2">
            <ImportDropzone onFiles={handleFiles} multiple={true} mainAction />
            <p className="text-caption text-ink-muted">
              You can add several files at once. They wait in the queue and import one at a time, so you can keep reading while they run.
            </p>
          </div>
        )}

        {activeTab === 'web' && <WebImportTab onSuccess={handleImportSuccess} />}

        {activeTab === 'paste' && <PasteImportTab onSuccess={handleImportSuccess} />}

        {activeTab === 'queue' && (
          <div className="pt-2">
            <QueueManager />
          </div>
        )}
      </div>
    </div>
  );
}

export default ImportRoute;
