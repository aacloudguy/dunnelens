import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Trash2 } from '@/components/ui/icons';
import { apiClient } from '../../api/client';
import { useModal } from '../../store/useModalStore';
import { Button } from '../ui';

interface ArchivedBook {
  id: string;
  title: string;
  author: string | null;
  deletedAt: string | null;
}

/**
 * Books deleted from both the Library and Research (lifecycle "archived").
 * Their text is gone; their history (title, reading progress, chapter names)
 * is kept until "Delete everything" (operation D). Folded at the foot of the
 * Library, and only there when such books exist.
 */
export function useArchivedBooks(enabled = true): ArchivedBook[] {
  const { data } = useQuery<ArchivedBook[], Error>({
    queryKey: ['books', 'archived'],
    enabled,
    queryFn: async () => (await apiClient<{ books: ArchivedBook[] }>('/api/books/archived')).books || [],
  });
  return data ?? [];
}

export function ArchivedBooksSection() {
  const { open } = useModal();
  const [shown, setShown] = useState(false);
  const books = useArchivedBooks();
  if (books.length === 0) return null;

  return (
    <section aria-labelledby="archived-books-head" className="pt-6 border-t border-line">
      <h2 id="archived-books-head" className="text-ui font-semibold text-ink">
        <button
          type="button"
          className="inline-flex items-center gap-1.5 focus-inset rounded"
          aria-expanded={shown}
          aria-controls="archived-books-list"
          onClick={() => setShown((v) => !v)}
        >
          {shown ? <ChevronDown className="w-4 h-4" aria-hidden="true" /> : <ChevronRight className="w-4 h-4" aria-hidden="true" />}
          Archived books ({books.length})
        </button>
      </h2>
      {shown ? (
        <div id="archived-books-list" className="mt-2 space-y-2">
          <p className="text-ui-sm text-ink-muted max-w-prose">
            Books you deleted from both the Library and Research. Their text is gone; their history is kept until you
            delete everything.
          </p>
          <ul className="divide-y divide-line">
            {books.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0">
                  <span className="block text-ui text-ink truncate">{b.title}</span>
                  <span className="block text-ui-sm text-ink-muted">
                    {[b.author, b.deletedAt ? `deleted ${new Date(b.deletedAt).toLocaleDateString()}` : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  icon={Trash2}
                  onClick={() => open('deleteBook', { bookId: b.id, bookTitle: b.title, chapterCount: 0 })}
                >
                  Delete everything…
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
