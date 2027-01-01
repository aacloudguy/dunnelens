import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../api/client';
import {
  Chapter,
  RawChapter,
  normalizeChapter,
} from '../types/domain';

interface ChaptersResponse {
  chapters: RawChapter[];
}

// One shared empty list: `data || []` made a new array every render while loading,
// so effects that depend on `chapters` re-ran forever (ResearchViewerRoute).
const NO_CHAPTERS: Chapter[] = [];

/** Every part of the original in order, with its text: front matter, appendices and back matter too. */
export function useOriginalChapters(bookId: string) {
  const { data, isLoading, isError, error, refetch } = useQuery<Chapter[], Error>({
    queryKey: ['chapters', bookId],
    queryFn: async () => {
      const res = await apiClient<ChaptersResponse>(`/api/books/${bookId}/chapters`);
      return (res.chapters || []).map(normalizeChapter);
    },
    enabled: Boolean(bookId),
  });

  return {
    chapters: data ?? NO_CHAPTERS,
    isLoading,
    isError,
    error,
    refetch,
  };
}

/** The numbered chapters only. */
export function useChapters(bookId: string) {
  const all = useOriginalChapters(bookId);
  const chapters = useMemo(
    () => all.chapters.filter((ch) => !ch.structuralRole || ch.structuralRole.toLowerCase() === 'chapter'),
    [all.chapters],
  );
  return { ...all, chapters };
}
