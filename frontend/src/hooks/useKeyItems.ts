import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../api/client';

/** A term or figure the original marks, in the original's own sentence. */
export interface KeyItem {
  text: string;
  chunkId: string;
  quote: string;
  /** Its words or numbers are somewhere in the chapter; not a promise that the chapter explains it. */
  found: boolean;
}

export interface KeyItems {
  available: boolean;
  terms: KeyItem[];
  figures: KeyItem[];
}

/**
 * GET /api/smart-chapters/:id/key-items. Under the chapter's own key, so whatever refreshes the
 * chapter's text (an edit, writing it again) refreshes what the text does not have.
 */
export function useKeyItems(smartChapterId: string | null): KeyItems | null {
  const { data } = useQuery<KeyItems>({
    queryKey: ['smart-chapters', smartChapterId, 'key-items'],
    queryFn: () => apiClient<KeyItems>(`/api/smart-chapters/${smartChapterId}/key-items`),
    enabled: smartChapterId !== null,
    staleTime: 5 * 60 * 1000,
  });
  return data?.available ? data : null;
}
