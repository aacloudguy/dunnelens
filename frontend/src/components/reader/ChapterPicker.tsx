import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Clock } from '@/components/ui/icons';
import { Badge, cx } from '../ui';
import type { ControlSize } from '../ui';
import { TitleText } from '../shared/TitleText';

/** Words for a Lens chapter that cannot be opened yet; colour is never the only signal. */
function statusBadge(status: string) {
  if (status === 'failed') return <Badge tone="err">Failed</Badge>;
  if (status === 'generating') return <Badge tone="info" icon={null}><span className="ui-spinner" aria-hidden="true" />Compressing</Badge>;
  return <Badge tone="neutral" icon={Clock}>Not compressed yet</Badge>;
}

export interface ChapterPickerItem {
  id: string;
  number: number;
  title: string;
  status?: string;
}

/**
 * "Chapter n of m": a button that opens the list of chapters (listbox). Used by the Reader's top row
 * (opens down) and the bottom chapter bar (opens up).
 *
 * Keyboard in the list: arrows, Home/End, Enter opens the chapter, Escape closes and returns focus;
 * typing a number moves to that chapter (digits typed within a second add up: 1 then 2 is 12).
 */
export function ChapterPicker({
  chapters,
  currentId,
  onNavigate,
  opens = 'down',
  size = 'md',
  className,
  wordClassName,
}: {
  chapters: ChapterPickerItem[];
  currentId: string;
  onNavigate: (chapterId: string) => void;
  opens?: 'up' | 'down';
  size?: ControlSize;
  className?: string;
  /** For the word "Chapter": hides it where the row is narrow (the name for screen readers keeps it). */
  wordClassName?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const typed = useRef<{ digits: string; at: number }>({ digits: '', at: 0 });

  const currentIndex = chapters.findIndex((c) => c.id === currentId);
  const n = currentIndex !== -1 ? currentIndex + 1 : 1;
  const m = chapters.length;

  const [highlightedIndex, setHighlightedIndex] = useState(currentIndex >= 0 ? currentIndex : 0);

  useEffect(() => {
    if (currentIndex >= 0) setHighlightedIndex(currentIndex);
  }, [currentIndex]);

  useEffect(() => {
    if (!isOpen) return;
    function handleClickOutside(e: MouseEvent) {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node) &&
        triggerRef.current &&
        !triggerRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) itemRefs.current[highlightedIndex]?.focus();
  }, [isOpen, highlightedIndex]);

  const choose = (idx: number) => {
    const ch = chapters[idx];
    if (!ch) return;
    onNavigate(ch.id);
    setIsOpen(false);
    triggerRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) return;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setHighlightedIndex((prev) => (prev + 1) % chapters.length);
        break;
      case 'ArrowUp':
        e.preventDefault();
        setHighlightedIndex((prev) => (prev - 1 + chapters.length) % chapters.length);
        break;
      case 'Home':
        e.preventDefault();
        setHighlightedIndex(0);
        break;
      case 'End':
        e.preventDefault();
        setHighlightedIndex(chapters.length - 1);
        break;
      case 'Enter':
        e.preventDefault();
        choose(highlightedIndex);
        break;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        setIsOpen(false);
        triggerRef.current?.focus();
        break;
      default:
        if (/^[0-9]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          const now = Date.now();
          const digits = (now - typed.current.at < 1000 ? typed.current.digits : '') + e.key;
          typed.current = { digits, at: now };
          const wanted = parseInt(digits, 10);
          const idx = chapters.findIndex((c) => c.number === wanted);
          if (idx !== -1) setHighlightedIndex(idx);
        }
    }
  };

  const Chevron = opens === 'up' ? ChevronUp : ChevronDown;

  return (
    <div className={cx('relative', className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        className="ui-btn tabular-nums"
        data-variant="quiet"
        data-size={size}
        aria-label={`Chapter ${n} of ${m}. Choose a chapter`}
        onClick={() => {
          setIsOpen((prev) => !prev);
          if (!isOpen && currentIndex >= 0) setHighlightedIndex(currentIndex);
        }}
        onKeyDown={(e) => {
          if (!isOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            setIsOpen(true);
          }
        }}
      >
        <span><span className={wordClassName}>Chapter </span>{n} of {m}</span>
        <Chevron aria-hidden="true" strokeWidth={2} />
      </button>

      {isOpen && (
        <div
          ref={popoverRef}
          className={cx(
            'absolute w-72 md:w-96 max-w-[calc(100vw-2rem)] max-h-80 overflow-y-auto bg-surface border border-line-strong rounded-lg shadow-lg p-1 z-30',
            opens === 'up' ? 'bottom-full mb-2 left-1/2 -translate-x-1/2' : 'top-full mt-2 start-0',
          )}
        >
          <ul role="listbox" aria-label="Chapters" tabIndex={-1} onKeyDown={handleKeyDown} className="space-y-0.5 outline-none">
            {chapters.map((ch, idx) => {
              const isActive = ch.id === currentId;
              const isHighlighted = highlightedIndex === idx;
              const isNonGenerated = ch.status && ch.status !== 'generated';
              const displayTitle = isNonGenerated
                ? `Chapter ${ch.number}`
                : ch.title
                  ? ch.title.startsWith(`Chapter ${ch.number}: `)
                    ? ch.title
                    : `Chapter ${ch.number}: ${ch.title}`
                  : `Chapter ${ch.number}`;

              return (
                <li key={ch.id} role="presentation">
                  <button
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    aria-current={isActive ? 'true' : undefined}
                    tabIndex={isHighlighted ? 0 : -1}
                    className={`w-full text-start px-3 py-2 text-ui-sm rounded transition-colors select-none focus:outline-none ${
                      isActive
                        ? 'bg-select-wash text-select-ink font-bold shadow-[inset_0.1875rem_0_0_rgb(var(--select-bar))]'
                        : isNonGenerated
                          ? 'text-ink-muted hover:bg-subtle'
                          : 'text-ink hover:bg-subtle'
                    } ${isHighlighted ? 'ring-2 ring-inset ring-focus' : ''}`}
                    onClick={() => choose(idx)}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate min-w-0"><TitleText title={displayTitle} /></span>
                      {isNonGenerated && <span className="shrink-0">{statusBadge(ch.status!)}</span>}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
