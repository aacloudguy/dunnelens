import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../api/client';

/** One abbreviation of a book; two meanings when the book uses it for two things. */
export interface GlossaryEntry {
  abbr: string;
  uses: number;
  meanings: { name: string; chunkId: string }[];
}

const NONE: GlossaryEntry[] = []; // one value, so memoised readers do not draw again

/** GET /api/books/:id/glossary: abbreviations the book spells out and uses more than four times. */
export function useGlossary(bookId: string | undefined, indexed = true): GlossaryEntry[] {
  const { data } = useQuery<{ available: boolean; entries: GlossaryEntry[] }>({
    queryKey: ['books', bookId, 'glossary'],
    queryFn: () => apiClient(`/api/books/${bookId}/glossary`),
    enabled: Boolean(bookId) && indexed,
    staleTime: 5 * 60 * 1000,
  });
  return data?.entries ?? NONE;
}
