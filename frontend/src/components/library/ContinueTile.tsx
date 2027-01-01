import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight } from '@/components/ui/icons';
import type { Book } from '../../types/domain';
import { useResumeTarget, useSmartChapters } from '../../hooks/useSmartChapters';
import { useThemeStore } from '../../store/useThemeStore';
import { Button } from '../ui';
import { TitleText } from '../shared/TitleText';
import { BookCoverArt } from './BookCoverArt';
import { getCoverTheme, formatReadingTime } from './BookCard';
import { playUiSound } from '../../audio/soundPlayer';

/**
 * Library: "Continue reading" (page-first redesign, chunk 3). The book in progress, the chapter
 * to go back to (the same resume target as the Book page's Continue button), the time left in
 * the chapters not yet read, and one raised Continue button. Renders nothing until the book has
 * a resume target, so a book merely looked at never shows here.
 */
export const ContinueTile: React.FC<{ book: Book }> = ({ book }) => {
  const navigate = useNavigate();
  const currentTheme = useThemeStore((s) => s.theme);
  const { smartChapterId, sequence, title } = useResumeTarget(book.id);
  const { chapters } = useSmartChapters(book.id);
  if (!smartChapterId || !sequence) return null;

  const total = chapters.length || book.chapterCount;
  const read = chapters.length ? chapters.filter((c) => c.readAt).length : book.readChapterCount ?? 0;
  const pct = total > 0 ? Math.round((read / total) * 100) : 0;
  const wordsLeft = chapters
    .filter((c) => c.status === 'generated' && !c.readAt && c.sequence >= sequence)
    .reduce((sum, c) => sum + (c.wordCount ?? 0), 0);
  const timeLeft = wordsLeft > 0 ? ` · about ${formatReadingTime(wordsLeft)} left` : '';
  const theme = getCoverTheme(book.title + book.id, currentTheme);
  const go = () => {
    playUiSound('library.book.open');
    navigate(`/read/${book.id}/${smartChapterId}`);
  };

  return (
    <section aria-labelledby="continue-title" className="library-continue">
      <div className="library-continue-cover" aria-hidden="true">
        <BookCoverArt bookId={book.id} contentType={book.contentType} />
        <div className={`absolute inset-0 bg-gradient-to-br ${theme.gradient}`} />
      </div>
      <div className="min-w-0 flex-1 flex flex-col gap-1">
        <p className="text-caption font-semibold text-ink-muted">Continue reading</p>
        <h2 id="continue-title" className="library-continue-title">{book.title}</h2>
        <p className="text-ui-sm text-ink-muted">
          Chapter {sequence} of {total}
          {title ? <> · <TitleText title={title} /></> : null}
          {timeLeft}
        </p>
        <div
          className="library-meter mt-1"
          role="progressbar"
          aria-label={`${book.title}: chapters read`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          aria-valuetext={`${read} of ${total} chapters read`}
        >
          <span style={{ width: `${pct}%` }} />
        </div>
      </div>
      <Button variant="main" trailingIcon={ArrowRight} className="shrink-0" onClick={go} aria-label={`Continue ${book.title}, chapter ${sequence}`}>
        Continue
      </Button>
    </section>
  );
};
