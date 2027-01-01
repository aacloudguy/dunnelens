import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../api/client';

/** One source of a book: a work, or a law, order, rule or court case. */
export interface ReferenceEntry {
  kind: 'work' | 'law';
  /** False when its parts were not certain: only `text`, as printed, is shown. */
  split: boolean;
  authors: string | null;
  year: string | null;
  title: string | null;
  published: string | null;
  /** The entry as the book prints it. */
  text: string;
  doi: string | null;
  links: { label: string | null; url: string }[];
  /** False when the text cites it but the book's own list does not have it. */
  listed: boolean;
  /** Where the book gives it. */
  chunkId: string;
  /** The passages that cite it, in reading order. */
  cites: { chunkId: string; chapter: string | null }[];
}

const NONE: ReferenceEntry[] = [];

/** GET /api/books/:id/references: the sources the book itself cites. */
export function useReferences(bookId: string | undefined, indexed = true): ReferenceEntry[] {
  const { data } = useQuery<{ available: boolean; entries: ReferenceEntry[] }>({
    queryKey: ['books', bookId, 'references'],
    queryFn: () => apiClient(`/api/books/${bookId}/references`),
    enabled: Boolean(bookId) && indexed,
    staleTime: 5 * 60 * 1000,
  });
  return data?.entries ?? NONE;
}
