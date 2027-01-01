import { LensReading, SourceText } from '@/components/ui/icons';
import type { Book } from '../../types/domain';
import { ListRow } from '../ui';
import { formatReadingTime } from './BookCard';
import { playUiSound } from '../../audio/soundPlayer';
import { bookReadingState } from '../../lib/bookProgress';

export interface BookListProps {
  books: Book[];
  selectionMode?: boolean;
  selectedIds?: string[];
  onSelect?: (id: string, opts?: { range?: boolean }) => void;
}

/** "1.8:1": the words of the written Lens chapters against the words they were written from. */
export function compressionRatio(length: Book['lensLength']): string | null {
  if (!length || length.sourceWords <= 0 || length.lensWords <= 0) return null;
  return `${(length.sourceWords / length.lensWords).toFixed(1)}:1`;
}

/**
 * The same ratio in reader's words: "about 1/2 the length" (1.8:1 rounds to 2). Null when it is
 * unknown, or when the Lens Reading is not clearly shorter (under 1.5:1).
 */
export function lengthFraction(length: Book['lensLength']): string | null {
  if (!length || length.sourceWords <= 0 || length.lensWords <= 0) return null;
  const ratio = length.sourceWords / length.lensWords;
  if (ratio < 1.5) return null;
  return `about 1/${Math.round(ratio)} the length`;
}

/**
 * The Library as rows (Library view "List"). A book with a Lens Reading shows the LensReading
 * glyph, one without the SourceText glyph; the end of each row says where the book stands, in
 * the same words as the covers (lib/bookProgress.ts).
 */
export function BookList({ books, selectionMode = false, selectedIds = [], onSelect }: BookListProps) {
  return (
    <ul className="space-y-1" aria-label="Books">
      {books.map((book) => {
        const state = bookReadingState(book);
        const meta = [
          book.author || null,
          `${book.chapterCount} ${book.chapterCount === 1 ? 'chapter' : 'chapters'}`,
          // The list API carries no Lens word count: say the time only when it is known.
          book.hasSmartContent
            ? book.lensReadingTimeMinutes
              ? `Lens Reading ${book.lensReadingTimeMinutes} min`
              : book.lensWordCount
                ? `Lens Reading ${formatReadingTime(book.lensWordCount)}`
                : 'Lens Reading'
            : 'No Lens Reading yet',
        ]
          .filter(Boolean)
          .join(' · ');
        const end = <span>{state.words}</span>;
        const selected = selectedIds.includes(book.id);
        return (
          <li key={book.id}>
            {selectionMode ? (
              <ListRow
                icon={book.hasSmartContent ? LensReading : SourceText}
                title={book.title}
                meta={meta}
                end={<span>{selected ? 'Selected' : 'Not selected'}</span>}
                noChevron
                selected={selected}
                aria-pressed={selected}
                onClick={(e) => onSelect?.(book.id, { range: e.shiftKey })}
              />
            ) : (
              <ListRow
                to={`/book/${book.id}`}
                icon={book.hasSmartContent ? LensReading : SourceText}
                title={book.title}
                meta={meta}
                end={end}
                onClick={() => playUiSound('ui.button.secondary')}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}
