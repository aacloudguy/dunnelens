import React, { useState, useRef, useEffect, useId } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ChevronDown, LensReading, Square } from '@/components/ui/icons';
import { ApiError, apiClient } from '../../api/client';
import { useCompressionStatus, type CompressionRun } from '../../hooks/useEditorial';
import { useSoundEffects } from '../../hooks/useSoundEffects';
import { estimateBasis, estimateLabel } from '../../lib/compressionEstimate';
import { Button, IconButton } from '../ui';

export interface ChapterSynthesisButtonProps {
  bookId: string;
  generatedCount: number;
  totalCount: number;
  onComplete?: () => void;
  /** Raise it as the view's one main action (when there is nothing to read yet). Flat by default. */
  main?: boolean;
}

function chapters(n: number): string {
  return `${n} ${n === 1 ? 'chapter' : 'chapters'}`;
}

/** What to say when an "All remaining" run ends. */
function runEndMessage(run: CompressionRun): string {
  const failed = run.failed > 0 ? ` ${chapters(run.failed)} could not be compressed: use Compress failed chapters again.` : '';
  if (run.status === 'stopped') return `Stopped. ${chapters(run.done)} ready.${failed}`;
  if (run.status === 'failed') return `Compression stopped: ${run.error || 'an error'}. ${chapters(run.done)} ready.`;
  return `${chapters(run.done)} ready.${failed}`;
}

/**
 * Compress button for a book's Lens chapters. "Next N" asks the backend for one batch;
 * "All remaining" starts a backend run that goes on until every pending chapter is done
 * (POST /editorial/synthesize-all), with Stop. Its state comes from the backend's progress,
 * so leaving the page and coming back shows the run still going; the sidebar shows it on
 * every page (SidebarCompression).
 */
export const ChapterSynthesisButton: React.FC<ChapterSynthesisButtonProps> = ({
  bookId,
  generatedCount,
  totalCount,
  onComplete,
  main = false,
}) => {
  const queryClient = useQueryClient();
  const dropdownRef = useRef<HTMLDivElement>(null);
  const basisId = useId();
  const { playClick } = useSoundEffects();

  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const { data: progress } = useCompressionStatus(bookId);
  const run = progress?.run ?? null;
  const runActive = run?.status === 'running';
  const batch = progress?.batch ?? null;
  const estimate = progress?.estimate ?? null;

  const refreshBook = () => {
    queryClient.invalidateQueries({ queryKey: ['smart-chapters'] });
    queryClient.invalidateQueries({ queryKey: ['chapters'] });
    queryClient.invalidateQueries({ queryKey: ['editorial', bookId] });
    queryClient.invalidateQueries({ queryKey: ['book', bookId] });
    queryClient.invalidateQueries({ queryKey: ['books'] });
    queryClient.invalidateQueries({ queryKey: ['book-synopsis'] });
    try {
      window.dispatchEvent(new CustomEvent('dunnelens:books-changed'));
    } catch {}
  };
  const refreshStatus = () => {
    queryClient.invalidateQueries({ queryKey: ['editorial-progress', bookId] });
    queryClient.invalidateQueries({ queryKey: ['compression-runs'] });
  };

  // While compressing, show each chapter in the list as it finishes; when a run ends, say how it went.
  const synthesized = progress?.synthesized ?? 0;
  const seenSynthesized = useRef(synthesized);
  useEffect(() => {
    if (synthesized !== seenSynthesized.current) {
      seenSynthesized.current = synthesized;
      refreshBook();
    }
  }, [synthesized]); // eslint-disable-line react-hooks/exhaustive-deps

  const seenRunStatus = useRef<string | null>(null);
  useEffect(() => {
    const status = run?.status ?? null;
    if (seenRunStatus.current === 'running' && status && status !== 'running' && run) {
      setToast(runEndMessage(run));
      refreshBook();
      queryClient.invalidateQueries({ queryKey: ['compression-runs'] });
      onComplete?.();
    }
    seenRunStatus.current = status;
  }, [run?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  // Toast auto-clear (longer for a run's result, which may name failures)
  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 8000);
      return () => clearTimeout(timer);
    }
  }, [toast]);

  // Click outside to close dropdown
  useEffect(() => {
    if (!isDropdownOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsDropdownOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsDropdownOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isDropdownOpen]);

  const remainingCount = Math.max(0, totalCount - generatedCount);
  const primaryCount = Math.min(3, remainingCount > 0 ? remainingCount : 3);

  // "Next N": one batch (the backend takes 1, 3, 5 or 10).
  const nextMutation = useMutation<{ synthesizedCount?: number; failedCount?: number; modelUnavailable?: string }, Error, number>({
    mutationFn: (count) =>
      apiClient(`/api/books/${bookId}/editorial/synthesize-next`, { method: 'POST', body: JSON.stringify({ count }) }),
    onMutate: (count) => {
      setToast(`Compressing ${chapters(count)}…`);
      setTimeout(refreshStatus, 300);
    },
    onSuccess: (data, count) => {
      const done = data.synthesizedCount ?? count;
      const failed = data.failedCount ? ` ${chapters(data.failedCount)} could not be compressed.` : '';
      const why = data.modelUnavailable ? ` ${data.modelUnavailable}` : '';
      setToast(`${chapters(done)} ready.${failed}${why}`);
      refreshBook();
      onComplete?.();
    },
    onError: async (err) => {
      // In line for a shared computer this request can stay open for an hour. When only the
      // connection was lost, the backend goes on, and its progress shows here.
      if (!(err instanceof ApiError)) {
        const now = await apiClient<{ batch?: unknown }>(`/api/books/${bookId}/editorial/progress`).catch(() => null);
        if (now?.batch) {
          setToast('Still compressing. This goes on in the background; you can leave this page.');
          return;
        }
      }
      setToast(err.message || 'Compression failed');
    },
    onSettled: refreshStatus,
  });

  // "All remaining": starts the backend run and returns at once.
  const allMutation = useMutation<{ run: CompressionRun }, Error>({
    mutationFn: () => apiClient(`/api/books/${bookId}/editorial/synthesize-all`, { method: 'POST', body: '{}' }),
    onSuccess: (data) => {
      seenRunStatus.current = 'running';
      setToast(`Compressing ${chapters(data.run.target)}. This goes on in the background; you can leave this page.`);
    },
    onError: (err) => setToast(err.message || 'Compression failed'),
    onSettled: refreshStatus,
  });

  const stopMutation = useMutation<unknown, Error>({
    mutationFn: () => apiClient(`/api/books/${bookId}/editorial/synthesize-all`, { method: 'DELETE' }),
    onError: (err) => setToast(err.message || 'Could not stop'),
    onSettled: refreshStatus,
  });

  const busy =
    runActive || Boolean(batch) || progress?.status === 'generating' || nextMutation.isPending || allMutation.isPending;

  const handleSynthesize = (count: number) => {
    if (busy || count <= 0) return;
    playClick();
    setIsDropdownOpen(false);
    nextMutation.mutate(count);
  };
  const handleAll = () => {
    if (busy || remainingCount <= 0) return;
    playClick();
    setIsDropdownOpen(false);
    allMutation.mutate();
  };

  const toastNode = toast ? (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-6 right-6 z-50 flex items-center gap-2 px-4 py-2.5 rounded-lg border border-line bg-surface text-ink text-ui-sm shadow-lg transition-all animate-fade-in max-w-sm"
    >
      <LensReading className="w-4 h-4 text-accent-ink shrink-0" aria-hidden="true" />
      <span>{toast}</span>
    </div>
  ) : null;

  if (totalCount <= 0) {
    return toastNode;
  }

  // If already fully generated
  if (generatedCount >= totalCount && !busy) {
    return (
      <>
        <span className="inline-flex items-center gap-1.5 text-caption text-ink-muted font-medium select-none">
          <CheckCircle2 className="w-4 h-4 text-ok" aria-hidden="true" />
          All {totalCount} Lens chapters are ready
        </span>
        {toastNode}
      </>
    );
  }

  // "Compressing n of N…" from the backend: the run's counts, else the batch's.
  let label = `Compress next ${primaryCount}`;
  if (runActive && run) {
    label = run.stopRequested
      ? `Stopping after ${run.done} of ${run.target}…`
      : `Compressing ${run.done + run.failed} of ${run.target}…`;
  } else if (batch) {
    label = `Compressing ${batch.done} of ${batch.target}…`;
  } else if (busy) {
    label = 'Compressing…';
  }

  return (
    <>
      <div className="relative inline-flex items-stretch gap-2" ref={dropdownRef}>
        {/* Split button: primary action plus a menu of counts */}
        <div className="inline-flex items-stretch">
          <Button
            variant={main ? 'main' : 'outline'}
            className="!rounded-e-none"
            icon={busy ? undefined : LensReading}
            loading={busy}
            title={busy ? label : `Compress the next ${chapters(primaryCount)}`}
            onClick={() => handleSynthesize(primaryCount)}
          >
            {label}
          </Button>
          <IconButton
            variant={main ? 'main' : 'outline'}
            icon={ChevronDown}
            label="Choose how many chapters to compress"
            className={main ? '!rounded-s-none border-s border-on-brand/30' : '!rounded-s-none -ms-px'}
            disabled={busy}
            aria-haspopup="menu"
            aria-expanded={isDropdownOpen}
            onClick={() => setIsDropdownOpen((prev) => !prev)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIsDropdownOpen(true);
              }
            }}
          />
        </div>

        {runActive && run && !run.stopRequested ? (
          <Button
            variant="outline"
            icon={Square}
            loading={stopMutation.isPending}
            title="Stop after the chapters being compressed now. The rest stay as they are."
            onClick={() => stopMutation.mutate()}
          >
            Stop
          </Button>
        ) : null}

        {/* Dropdown Menu */}
        {isDropdownOpen && (
          <div
            className="absolute start-0 top-full mt-1.5 w-72 rounded-lg bg-surface border border-line-strong shadow-xl py-1 z-50 text-ink text-ui-sm divide-y divide-line animate-fade-in"
            role="menu"
            aria-orientation="vertical"
            aria-describedby={basisId}
          >
            <div className="py-1">
              {[1, 3, 5, 10].map((n) => {
                const time = estimateLabel(n, estimate);
                const note = [n === 3 ? 'default' : null, time].filter(Boolean).join(' · ');
                return (
                  <button
                    key={n}
                    type="button"
                    role="menuitem"
                    onClick={() => handleSynthesize(n)}
                    className={`w-full text-start px-3.5 py-2 hover:bg-subtle transition-colors flex items-center justify-between gap-3${n === 3 ? ' font-bold' : ''}`}
                  >
                    <span>Next {chapters(n)}</span>
                    {note ? <span className="text-caption text-ink-muted font-normal">{note}</span> : null}
                  </button>
                );
              })}
            </div>

            <div className="py-1">
              <button
                type="button"
                role="menuitem"
                onClick={handleAll}
                className="w-full text-start px-3.5 py-2 hover:bg-subtle transition-colors flex flex-col text-accent-ink font-semibold"
              >
                <span>All remaining ({chapters(remainingCount)})</span>
                <span className="text-caption text-ink-muted font-normal">
                  {[estimateLabel(remainingCount, estimate), 'runs in the background'].filter(Boolean).join(' · ')}
                </span>
              </button>
            </div>
            <p id={basisId} role="none" className="px-3.5 py-2 text-caption text-ink-muted">
              {estimateBasis(estimate)}
            </p>
          </div>
        )}
      </div>

      {toastNode}
    </>
  );
};

export default ChapterSynthesisButton;
