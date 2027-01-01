import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../api/client';
import { Book, RawBook, normalizeBook } from '../types/domain';

interface BooksApiResponse {
  books: RawBook[];
}

// Stable while loading, so effects that depend on `books` don't re-run every render.
const NO_BOOKS: Book[] = [];

export function useBooks() {
  const { data, isLoading, isError, error, refetch } = useQuery<Book[], Error>({
    queryKey: ['books'],
    queryFn: async () => {
      const res = await apiClient<BooksApiResponse>('/api/books');
      return (res.books || []).map(normalizeBook);
    },
    refetchOnMount: 'always',
  });

  return {
    books: data ?? NO_BOOKS,
    isLoading,
    isError,
    error,
    refetch,
  };
}

