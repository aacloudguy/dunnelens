import { useState, type ReactNode } from 'react';
import { AlertCircle, CheckCircle2, ChevronDown, ChevronRight, Clock, LensReading, RotateCw, X } from '@/components/ui/icons';
import { SmartChapter } from '../../types/domain';
import { formatRelativeTime } from '../../lib/relativeTime';
import { playUiSound } from '../../audio/soundPlayer';
import { Badge, Button, IconButton, ListRow } from '../ui';
import { TitleText } from '../shared/TitleText';

export interface SmartChapterListProps {
  smartChapters: SmartChapter[];
  resynthesizingId?: string | null;
  onResynthesize: (smartChapterId: string) => Promise<void> | void;
  resynthesizeToast?: string | null;
  onDismissToast?: () => void;
  bookId?: string;
  /**
   * Fold each run of two or more queued chapters into one row, "8 more chapters waiting to be
   * compressed", with a disclosure that lists them (off while the list is filtered).
   */
  foldQueued?: boolean;
  /** Shown at the end of a folded row, e.g. a Compress now button. */
  queuedAction?: ReactNode;
}

type Item = { kind: 'chapter'; sc: SmartChapter } | { kind: 'queued'; chapters: SmartChapter[] };

/** Consecutive pending chapters become one 'queued' item when there are at least two of them. */
function foldPending(list: SmartChapter[]): Item[] {
  const items: Item[] = [];
  let run: SmartChapter[] = [];
  const flush = () => {
    if (run.length >= 2) items.push({ kind: 'queued', chapters: run });
    else run.forEach((sc) => items.push({ kind: 'chapter', sc }));
    run = [];
  };
  for (const sc of list) {
    if (sc.status === 'pending') run.push(sc);
    else {
      flush();
      items.push({ kind: 'chapter', sc });
    }
  }
  flush();
  return items;
}

function chapterTitle(sc: SmartChapter): string {
  if (sc.status === 'generated' && sc.title) {
    return sc.title.startsWith(`Chapter ${sc.sequence}: `) ? sc.title : `Chapter ${sc.sequence}: ${sc.title}`;
  }
  return `Chapter ${sc.sequence}`;
}

/**
 * The Lens chapters of a book. Written chapters are rows that open in the Reader; chapters that
 * are queued, being written or failed are plain rows that say so in words.
 */
export function SmartChapterList({
  smartChapters,
  resynthesizingId,
  onResynthesize,
  resynthesizeToast,
  onDismissToast,
  bookId,
  foldQueued = false,
  queuedAction,
}: SmartChapterListProps) {
  const [openRuns, setOpenRuns] = useState<Set<string>>(() => new Set());
  if (smartChapters.length === 0) {
    return (
      <div className="py-8 text-center">
        <p className="text-ui-sm font-semibold text-ink m-0">No Lens chapters yet</p>
        <p className="text-caption text-ink-muted mt-1 mb-0">
          The book has no editorial plan yet. Compress the first chapters and they will be listed here.
        </p>
      </div>
    );
  }

  return (
    <>
      {resynthesizeToast && (
        <div
          role="alert"
          className="mb-4 p-3 rounded-lg border border-err/30 bg-err/10 text-ink text-caption flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <AlertCircle className="w-4 h-4 shrink-0 text-err" aria-hidden="true" />
            <span className="truncate">{resynthesizeToast}</span>
          </div>
          {onDismissToast && (
            <IconButton icon={X} size="sm" label="Dismiss" className="shrink-0" onClick={onDismissToast} />
          )}
        </div>
      )}
      <ol role="list" className="space-y-0.5" aria-label="Lens chapters">
        {(foldQueued ? foldPending(smartChapters) : smartChapters.map((sc): Item => ({ kind: 'chapter', sc }))).map((item) => {
          if (item.kind === 'queued') {
            const first = item.chapters[0];
            const last = item.chapters[item.chapters.length - 1];
            const runKey = first.id;
            const isOpen = openRuns.has(runKey);
            const listId = `queued-${runKey}`;
            const n = item.chapters.length;
            return (
              <li key={runKey}>
                <div className="ui-row hover:!bg-transparent items-start">
                  <Clock className="ui-row-icon opacity-50" aria-hidden="true" />
                  <span className="ui-row-main">
                    <span className="ui-row-title text-ink-muted !whitespace-normal">
                      {n} more chapters waiting to be compressed
                    </span>
                    <span className="ui-row-meta">Chapters {first.sequence} to {last.sequence}</span>
                    {/* Under the words, not beside them: at phone width the title keeps the whole row. */}
                    <span className="mt-1.5 flex flex-wrap items-center gap-2">
                    {queuedAction}
                    <Button
                      variant="quiet"
                      size="sm"
                      icon={isOpen ? ChevronDown : ChevronRight}
                      aria-expanded={isOpen}
                      aria-controls={listId}
                      onClick={() =>
                        setOpenRuns((prev) => {
                          const next = new Set(prev);
                          if (next.has(runKey)) next.delete(runKey);
                          else next.add(runKey);
                          return next;
                        })
                      }
                    >
                      {isOpen ? 'Hide them' : 'Show them'}
                    </Button>
                    </span>
                  </span>
                </div>
                {isOpen ? (
                  <ol role="list" id={listId} className="space-y-0.5 ps-6" aria-label={`Chapters ${first.sequence} to ${last.sequence}, waiting`}>
                    {item.chapters.map(renderChapter)}
                  </ol>
                ) : null}
              </li>
            );
          }
          return renderChapter(item.sc);
        })}
      </ol>
    </>
  );

  function renderChapter(sc: SmartChapter) {
    const isGenerated = sc.status === 'generated';
    const isGenerating = sc.status === 'generating';
    const isPending = sc.status === 'pending';
    const isFailed = sc.status === 'failed';
    const isChapterResynthesizing = resynthesizingId === sc.id;
    const title = chapterTitle(sc);
    const targetBookId = bookId || sc.bookId;

    const meta = sc.readAt
      ? `Read ${formatRelativeTime(sc.readAt)}`
      : sc.openedAt
      ? `Opened ${formatRelativeTime(sc.openedAt)}`
      : isGenerated
      ? 'Not opened yet'
      : isPending
      ? 'Queued: not compressed yet'
      : isFailed
      ? 'Compression failed'
      : undefined;

    if (isGenerated) {
      return (
        <li key={sc.id}>
          <ListRow
            to={`/read/${targetBookId}/${sc.id}`}
            icon={sc.readAt ? CheckCircle2 : LensReading}
            title={<TitleText title={title} />}
            meta={meta}
            end={
              isChapterResynthesizing ? (
                <Badge tone="info" icon={null}>
                  <span className="ui-spinner" aria-hidden="true" />
                  Compressing…
                </Badge>
              ) : undefined
            }
            onClick={() => playUiSound('ui.button.primary')}
          />
        </li>
      );
    }

    const badge = isGenerating || isChapterResynthesizing ? (
      <Badge tone="info" icon={null}>
        <span className="ui-spinner" aria-hidden="true" />
        Compressing…
      </Badge>
    ) : isPending ? (
      <Badge tone="neutral" icon={Clock}>Queued</Badge>
    ) : isFailed ? (
      <>
        <Badge tone="err">Failed</Badge>
        <Button
          size="sm"
          icon={RotateCw}
          onClick={async (e) => {
            e.preventDefault();
            e.stopPropagation();
            await onResynthesize(sc.id);
          }}
        >
          Try again
        </Button>
      </>
    ) : null;

    // Not openable yet: the row recipe without a link or button, and no hover fill.
    return (
      <li key={sc.id}>
        <div className="ui-row hover:!bg-transparent">
          <LensReading className="ui-row-icon opacity-50" aria-hidden="true" />
          <span className="ui-row-main">
            <span className="ui-row-title text-ink-muted"><TitleText title={title} /></span>
            {meta ? <span className="ui-row-meta">{meta}</span> : null}
          </span>
          <span className="ui-row-end">{badge}</span>
        </div>
      </li>
    );
  }
}

export default SmartChapterList;
