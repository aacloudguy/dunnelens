import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../api/client';
import type { BookLifecycleDetails } from '../types/domain';
import { isReaderOnly } from '../lib/shell';

/**
 * React Query hook to fetch complete lifecycle coordination data for a book.
 */
export function useLifecycle(bookId?: string | null) {
  return useQuery<BookLifecycleDetails, Error>({
    queryKey: ['book-lifecycle', bookId],
    queryFn: async () => {
      if (!bookId) throw new Error('Book ID is required');
      return apiClient<BookLifecycleDetails>(`/api/books/${bookId}/lifecycle`);
    },
    // Bundles on the tablet and phone reader carry no lifecycle snapshot.
    enabled: Boolean(bookId) && !isReaderOnly(),
    staleTime: 30_000,
  });
}
