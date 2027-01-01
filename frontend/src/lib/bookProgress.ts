import type { Book } from '../types/domain';

/**
 * Where a book stands, in words, for the Library (covers and list): read progress first, then how
 * much of the Lens Reading exists. Counts come from GET /api/books (bookRepository.getAll).
 * Bundles made before these counts existed lack generatedChapterCount; they are then taken as
 * fully compressed, which is what a bundle always is.
 */
export interface BookReadingState {
  /** "Not started", "4 of 12 chapters read", "Finished", "3 of 9 chapters ready", "Original only". */
  words: string;
  /** Read chapters over all chapters, 0..1; null when the bar means nothing (no chapters). */
  fraction: number | null;
  finished: boolean;
  /** At least one chapter opened or read, and not finished: the Continue tile may show it. */
  inProgress: boolean;
}

export function bookReadingState(book: Book): BookReadingState {
  const total = book.chapterCount ?? 0;
  if (total === 0) {
    const words = book.wordCount && book.wordCount > 0 ? 'Original only' : 'Empty';
    return { words, fraction: null, finished: false, inProgress: false };
  }
  const read = Math.min(book.readChapterCount ?? 0, total);
  const ready = book.generatedChapterCount ?? total;
  const fraction = read / total;
  if (read >= total) return { words: 'Finished', fraction: 1, finished: true, inProgress: false };
  const started = read > 0 || Boolean(book.lastOpenedAt);
  if (read > 0) {
    return { words: `${read} of ${total} ${total === 1 ? 'chapter' : 'chapters'} read`, fraction, finished: false, inProgress: true };
  }
  if (ready === 0) return { words: 'Lens Reading not made yet', fraction, finished: false, inProgress: false };
  if (ready < total) {
    return { words: `${ready} of ${total} chapters ready`, fraction, finished: false, inProgress: started };
  }
  return { words: started ? 'Started' : 'Not started', fraction, finished: false, inProgress: started };
}

/**
 * The book for the Library's Continue tile: of the books in progress, the one opened most recently
 * on this device (recentBookIds, which also covers iPad/iPhone/Android, whose list counts come from
 * the bundle), else the latest chapter opening the backend knows of. Null when nothing is in progress.
 */
export function pickContinueBook(books: Book[], recentBookIds: readonly string[]): Book | null {
  const inProgress = books.filter((b) => bookReadingState(b).inProgress);
  for (const id of recentBookIds) {
    const hit = inProgress.find((b) => b.id === id);
    if (hit) return hit;
  }
  let best: Book | null = null;
  for (const b of inProgress) {
    if (!b.lastOpenedAt) continue;
    if (!best || (best.lastOpenedAt ?? '') < b.lastOpenedAt) best = b;
  }
  return best ?? inProgress[0] ?? null;
}
