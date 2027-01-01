import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, BookOpen, Check } from '@/components/ui/icons';
import { Book, formatAuthorList } from '../../types/domain';
import { useThemeStore } from '../../store/useThemeStore';
import type { Theme } from '../../types/domain';
import { BookCoverArt } from './BookCoverArt';
import { COVER_THEMES_BY_THEME, type CoverTheme } from './coverPalettes';
import { Badge } from '../ui';
import { playUiSound } from '../../audio/soundPlayer';
import { bookReadingState } from '../../lib/bookProgress';

export interface BookCardProps {
  book: Book;
  selected?: boolean;
  selectionMode?: boolean;
  /** Select mode: toggle this book; `range` is true for Shift-click (select from the last click). */
  onSelect?: (id: string, opts?: { range?: boolean }) => void;
  onOpen?: (id: string) => void;
  variant?: 'grid' | 'hero' | 'row';
}

export const WORDS_PER_MINUTE = 200;

export function formatReadingTime(wordCount?: number, chapterCount = 0): string {
  const words = wordCount && wordCount > 0 ? wordCount : chapterCount * 1500;
  if (words <= 0) return '0 min';
  const mins = Math.max(1, Math.round(words / WORDS_PER_MINUTE));
  if (mins < 60) {
    return `${mins} min`;
  }
  const hours = Math.floor(mins / 60);
  const remainingMins = mins % 60;
  return remainingMins > 0 ? `${hours}h ${remainingMins}m` : `${hours}h`;
}

export function getCoverTheme(seed: string, activeTheme: string = 'day'): CoverTheme {
  const palettes = COVER_THEMES_BY_THEME[activeTheme as Theme] || COVER_THEMES_BY_THEME.day;
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash << 5) - hash + seed.charCodeAt(i);
    hash |= 0;
  }
  const index = Math.abs(hash) % palettes.length;
  return palettes[index];
}

// Chips drawn on the cover art. Covers are always dark (see the palettes
// above), so the chips are dark glass with white text in every theme; the
// label, not the colour, tells the content types apart.
export const COVER_CHIP =
  'text-[0.6875rem] font-semibold px-1.5 py-0.5 rounded bg-cover-scrim/45 text-cover-ink ring-1 ring-inset ring-cover-ink/25';

export const BookCard: React.FC<BookCardProps> = ({
  book,
  selected = false,
  selectionMode = false,
  onSelect,
  onOpen,
  variant = 'grid',
}) => {
  const navigate = useNavigate();
  const currentTheme = useThemeStore((s) => s.theme);
  const theme = getCoverTheme(book.title + book.id, currentTheme);
  const state = bookReadingState(book);
  const isEmptyContent = book.integrityStatus === 'empty_content';
  const displayAuthor = formatAuthorList(book.bibliographic?.authors, book.author);

  const handleCardClick = () => {
    playUiSound('library.book.open');
    if (onOpen) {
      onOpen(book.id);
    } else {
      navigate(`/book/${book.id}`);
    }
  };

  const isRow = variant === 'row';
  const isHero = variant === 'hero';

  return (
    <article
      data-selected={selected || undefined}
      className={`group relative flex rounded-md border border-line bg-card p-3 transition-all duration-150 motion-safe:hover:-translate-y-0.5 motion-safe:hover:shadow-md motion-safe:hover:border-line-strong book-cover-card ${
        isRow ? 'flex-row gap-4 items-center' : 'flex-col'
      } ${
        isHero ? 'p-5 shadow-sm' : ''
      } ${
        selected ? 'ring-2 ring-accent border-accent' : ''
      }`}
    >
      {/* Select mode: the whole card is one toggle button (no nested controls). The tick is
          drawn only; aria-pressed tells assistive tech whether the book is selected. */}
      {selectionMode && (
        <>
          <span
            className="pointer-events-none absolute top-4 left-4 z-30 flex items-center justify-center w-6 h-6 rounded bg-surface border border-line-strong shadow-sm"
            aria-hidden="true"
          >
            {selected && <Check className="w-4 h-4 text-accent stroke-[2.5]" />}
          </span>
          <button
            type="button"
            aria-pressed={selected}
            aria-label={`Select ${book.title}`}
            onClick={(e) => onSelect?.(book.id, { range: e.shiftKey })}
            className="absolute inset-0 z-20 rounded-md cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          />
        </>
      )}

      {/* Main Clickable Cover and Link */}
      <div className="on-cover relative aspect-[3/4] w-full rounded overflow-hidden shadow-inner flex flex-col justify-between p-3.5 text-cover-ink select-none bg-gradient-to-br mb-3">
        <BookCoverArt bookId={book.id} contentType={book.contentType} />
        {/* Decorative spine gradient */}
        <div
          className={`absolute inset-0 bg-gradient-to-br ${theme.gradient}`}
          aria-hidden="true"
        />
        {/* Sleek smooth matte gradient */}
        <div
          className="absolute inset-0 pointer-events-none bg-gradient-to-b from-cover-ink/[0.04] to-cover-scrim/60"
          aria-hidden="true"
        />
        <div
          className="absolute left-0 top-0 bottom-0 w-2.5 opacity-90 shadow"
          style={{ backgroundColor: theme.spine }}
          aria-hidden="true"
        />
        <div
          className="absolute left-2.5 top-0 bottom-0 w-px bg-cover-ink/20"
          aria-hidden="true"
        />

        {/* Cover Header */}
        <div className={`relative z-10 flex items-center justify-between gap-1 ${selectionMode ? 'pl-8' : 'pl-2'}`}>
          {selectionMode ? <span /> : <BookOpen className="w-4 h-4 opacity-80" aria-hidden="true" />}
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
            {book.contentType ? <span className={`${COVER_CHIP} book-cover-badge`}>{book.contentType.charAt(0).toUpperCase() + book.contentType.slice(1)}</span> : null}
          </div>
        </div>

        {/* The card's one visible title (page-first redesign): on the cover, in the reading face.
            The author and progress are below the cover, so nothing is shown or read twice. */}
        <h3 className="book-cover-title relative z-10 mt-auto pl-2 text-sm md:text-base line-clamp-4 drop-shadow-sm" title={book.title}>
          {book.title}
        </h3>

        {/* Stretched Link for click target (not in Select mode, where the card toggles) */}
        {!selectionMode && <Link
          to={`/book/${book.id}`}
          onClick={(e) => {
            if (onOpen) {
              e.preventDefault();
              handleCardClick();
            } else {
              playUiSound('library.book.open');
            }
          }}
          className="absolute inset-0 z-10 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
          aria-label={`Open book: ${book.title}`}
        >
          <span className="sr-only">Open {book.title}</span>
        </Link>}
      </div>

      {/* Author and where the book stands */}
      <div className="flex-1 flex flex-col gap-1.5">
        {isEmptyContent && (
          <Badge tone="warn" icon={AlertTriangle} className="self-start">
            Empty content
          </Badge>
        )}
        <p className="text-caption text-ink-muted line-clamp-1">{displayAuthor}</p>
        {state.fraction !== null && (
          <span className="library-meter" data-size="thin" aria-hidden="true">
            <span style={{ width: `${Math.round(state.fraction * 100)}%` }} />
          </span>
        )}
        <p className="text-caption text-ink-light">{state.words}</p>
      </div>
    </article>
  );
};