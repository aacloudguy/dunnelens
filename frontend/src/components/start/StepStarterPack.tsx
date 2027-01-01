import React, { useState, useEffect, useRef } from 'react';
import {
  Sparkles,
  History,
  Cpu,
  Download,
  BookOpen,
  Cat,
  Compass,
  Brain,
} from '@/components/ui/icons';
import { STARTER_ARCHETYPES, ArchetypeBook } from './types';
import { useSoundStore } from '../../store/useSoundStore';
import { apiFetch } from '../../api/client';
import { queryClient } from '../../api/queryClient';
import { useImportQueueStore } from '../../store/useImportQueueStore';
import { Badge, Button } from '../ui';

const STARTER_MD_FILES = [
  '/samples/md/the_curious_world_of_cats.md',
  '/samples/md/the_art_and_science_of_reading.md',
  '/samples/md/the_asterion_expedition.md',
  '/samples/md/machine_learning_field_notes.md',
];

const STARTER_BOOKS_METADATA: Record<string, { title: string; author: string; contentType: string }> = {
  '/samples/md/the_curious_world_of_cats.md': {
    title: 'The Curious World of Cats',
    author: 'DunneLens Publishing',
    contentType: 'textbook',
  },
  '/samples/md/the_art_and_science_of_reading.md': {
    title: 'The Art and Science of Reading',
    author: 'DunneLens Publishing',
    contentType: 'textbook',
  },
  '/samples/md/the_asterion_expedition.md': {
    title: 'The Asterion Expedition',
    author: 'DunneLens Publishing',
    contentType: 'novel',
  },
  '/samples/md/machine_learning_field_notes.md': {
    title: 'Machine Learning Field Notes',
    author: 'DunneLens Publishing',
    contentType: 'textbook',
  },
};

interface StepStarterPackProps {
  status: 'idle' | 'installing' | 'installed' | 'skipped';
  progress: number;
  setStatus: (status: 'idle' | 'installing' | 'installed' | 'skipped') => void;
  setProgress: (progress: number) => void;
}

export const StepStarterPack: React.FC<StepStarterPackProps> = ({
  status,
  progress,
  setStatus,
  setProgress,
}) => {
  const playSound = useSoundStore((s) => s.playSound);
  const [progressLabel, setProgressLabel] = useState<string>('Processing in background...');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const isInstallingRef = useRef(false);

  const handleInstallStarterPack = async () => {
    if (isInstallingRef.current) return;
    isInstallingRef.current = true;
    setErrorMessage(null);
    playSound('ui.button.primary');
    setStatus('installing');
    setProgress(0);
    setProgressLabel('Processing in background...');

    try {
      for (let i = 0; i < STARTER_MD_FILES.length; i++) {
        const url = STARTER_MD_FILES[i];
        const filename = url.split('/').pop() || `book_${i + 1}.md`;
        setProgressLabel(`Processing in background... (${i + 1}/${STARTER_MD_FILES.length})`);

        const fileRes = await fetch(url);
        if (!fileRes.ok) {
          throw new Error(`Failed to fetch ${url} (${fileRes.status})`);
        }
        const blob = await fileRes.blob();
        const file = new File([blob], filename, { type: 'text/markdown' });

        const meta = STARTER_BOOKS_METADATA[url] || {
          title: filename.replace(/\.md$/i, '').replace(/[_-]/g, ' '),
          author: 'DunneLens Publishing',
          contentType: 'novel',
        };

        const formData = new FormData();
        formData.append('files', file);
        formData.append('title', meta.title);
        formData.append('author', meta.author);
        formData.append('replace', 'true');
        formData.append('contentType', meta.contentType);

        const importRes = await apiFetch('/api/import/queue/files', {
          method: 'POST',
          body: formData,
        });

        if (!importRes.ok && importRes.status !== 409) {
          throw new Error(`Import failed for ${filename} (${importRes.status})`);
        }

        setProgress(Math.round(((i + 1) / STARTER_MD_FILES.length) * 100));
      }

      setProgress(100);
      setStatus('installed');
      playSound('operation.success');
      queryClient.invalidateQueries({ queryKey: ['books'] });
      void useImportQueueStore.getState().fetchQueue();
    } catch (err: unknown) {
      console.error('[StarterPack] Error installing starter pack:', err);
      setStatus('idle');
      setProgress(0);
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to install starter library. Please try again.'
      );
      playSound('ui.button.secondary');
    } finally {
      isInstallingRef.current = false;
    }
  };

  useEffect(() => {
    if (status === 'installing' && !isInstallingRef.current) {
      void handleInstallStarterPack();
    }
  }, [status]);

  const renderIcon = (name: ArchetypeBook['iconName']) => {
    switch (name) {
      case 'sparkles':
        return <Sparkles className="w-4 h-4 text-accent-ink" aria-hidden="true" />;
      case 'history':
        return <History className="w-4 h-4 text-accent-ink" aria-hidden="true" />;
      case 'cpu':
        return <Cpu className="w-4 h-4 text-accent-ink" aria-hidden="true" />;
      case 'cat':
        return <Cat className="w-4 h-4 text-accent-ink" aria-hidden="true" />;
      case 'book':
        return <BookOpen className="w-4 h-4 text-accent-ink" aria-hidden="true" />;
      case 'compass':
        return <Compass className="w-4 h-4 text-accent-ink" aria-hidden="true" />;
      case 'brain':
        return <Brain className="w-4 h-4 text-accent-ink" aria-hidden="true" />;
      default:
        return <BookOpen className="w-4 h-4 text-accent-ink" aria-hidden="true" />;
    }
  };

  return (
    <div className="flex flex-col">
      {/* One card per sample book that installs (STARTER_MD_FILES). */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 my-auto max-h-[300px] overflow-y-auto pr-1">
        {STARTER_ARCHETYPES.map((book) => (
          <div
            key={book.id}
            className="flex flex-col justify-between p-3 rounded-xl border border-line/60 bg-[rgb(var(--surface)/0.50)] text-left hover:border-line transition-all duration-200"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span
                  className={`text-[0.625rem] font-mono font-semibold px-2 py-0.5 rounded-md border ${book.badgeColor}`}
                >
                  {book.badge}
                </span>
                {renderIcon(book.iconName)}
              </div>

              <div>
                <h4 className="text-xs font-semibold text-ink line-clamp-1 font-display">
                  {book.title}
                </h4>
                <p className="text-[10px] text-ink-muted line-clamp-1">{book.subtitle}</p>
              </div>

              <p className="text-[11px] text-ink-muted leading-relaxed line-clamp-2">
                {book.description}
              </p>
            </div>

            {/* Feature Pills */}
            <div className="pt-2 border-t border-line/40 flex flex-wrap gap-1 mt-2">
              {book.features.map((f, i) => (
                <span
                  key={i}
                  className="text-[9px] px-1.5 py-0.5 rounded bg-[rgb(var(--subtle)/0.60)] text-ink-muted"
                >
                  {f}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Action / Progress Area */}
      <div className="mt-4 pt-3 border-t border-line/40 flex flex-col items-center gap-2">
        {status === 'idle' && (
          <div className="flex flex-col items-center gap-2">
            {errorMessage && (
              <div role="alert" className="text-caption text-err bg-err/10 border border-err/30 px-3 py-1.5 rounded-xl max-w-md text-center">
                {errorMessage}
              </div>
            )}
            <Button variant="main" icon={Download} onClick={handleInstallStarterPack}>
              {errorMessage ? 'Retry starter library installation' : 'Install starter library'}
            </Button>
            <Button
              variant="quiet"
              size="sm"
              onClick={() => {
                playSound('ui.button.secondary');
                setStatus('skipped');
              }}
            >
              Skip this step (start with an empty library)
            </Button>
          </div>
        )}

        {status === 'skipped' && (
          <div className="flex items-center gap-3 py-1">
            <span className="text-xs text-ink-muted">Starting with clean, empty library.</span>
            <Button variant="quiet" size="sm" onClick={handleInstallStarterPack}>
              Install starter pack anyway
            </Button>
          </div>
        )}

        {status === 'installing' && (
          <div className="w-full max-w-md space-y-2 py-1">
            <div className="flex justify-between items-center text-xs">
              <span className="text-ink font-medium">{progressLabel}</span>
              <span className="text-accent-ink font-mono font-semibold">{progress}%</span>
            </div>
            <div className="w-full h-2 rounded-full bg-subtle overflow-hidden">
              <div
                className="h-full bg-accent transition-all duration-150 rounded-full shadow-sm shadow-accent/40"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
        )}

        {status === 'installed' && (
          <Badge tone="ok" role="status">Starter library ready</Badge>
        )}
      </div>
    </div>
  );
};
