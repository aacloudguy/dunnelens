/**
 * Editing the Lens Reading (chunk 4a, docs/LENS_EDITING_AND_ANNOTATIONS.md): save a chapter's
 * blocks, copy original text in, and the chapter's history.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../api/client';
import type { CanonicalBlock } from '../types/domain';

export interface LensVersion {
  id: string;
  kind: 'ai' | 'edit';
  reason: 'edit' | 'restore' | 'resynthesis' | 'replan';
  created_at: string;
  title: string | null;
  words: number;
}

function useInvalidateChapter() {
  const queryClient = useQueryClient();
  return (smartChapterId: string, bookId?: string) => {
    queryClient.invalidateQueries({ queryKey: ['smart-chapters', smartChapterId] });
    queryClient.invalidateQueries({ queryKey: ['provenance', smartChapterId] });
    queryClient.invalidateQueries({ queryKey: ['lens-versions', smartChapterId] });
    if (bookId) queryClient.invalidateQueries({ queryKey: ['smart-chapters', 'book', bookId] });
    // Highlights are re-anchored against the new text (chunk 4b).
    if (bookId) queryClient.invalidateQueries({ queryKey: ['annotations', bookId] });
  };
}

export function useSaveLensBlocks(bookId?: string) {
  const invalidate = useInvalidateChapter();
  return useMutation<unknown, Error, { smartChapterId: string; baseVersion?: string; blocks: CanonicalBlock[] }>({
    mutationFn: ({ smartChapterId, baseVersion, blocks }) =>
      apiClient(`/api/smart-chapters/${smartChapterId}/blocks`, {
        method: 'PUT',
        body: JSON.stringify({ baseVersion, blocks }),
      }),
    onSuccess: (_d, v) => invalidate(v.smartChapterId, bookId),
  });
}

export function useQuoteIntoLens(bookId?: string) {
  const invalidate = useInvalidateChapter();
  return useMutation<
    { success: boolean; blockId: string },
    Error,
    { smartChapterId: string; sourceChapterId: string; blockId: string; text?: string }
  >({
    mutationFn: ({ smartChapterId, ...body }) =>
      apiClient(`/api/smart-chapters/${smartChapterId}/quote`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: (_d, v) => invalidate(v.smartChapterId, bookId),
  });
}

export function useLensVersions(smartChapterId: string | null | undefined, enabled = true) {
  return useQuery<LensVersion[]>({
    queryKey: ['lens-versions', smartChapterId],
    queryFn: async () => (await apiClient<{ versions: LensVersion[] }>(`/api/smart-chapters/${smartChapterId}/versions`)).versions,
    enabled: Boolean(smartChapterId) && enabled,
  });
}

export function useRestoreLensVersion(bookId?: string) {
  const invalidate = useInvalidateChapter();
  return useMutation<unknown, Error, { smartChapterId: string; versionId: string }>({
    mutationFn: ({ smartChapterId, versionId }) =>
      apiClient(`/api/smart-chapters/${smartChapterId}/versions/${versionId}/restore`, { method: 'POST' }),
    onSuccess: (_d, v) => invalidate(v.smartChapterId, bookId),
  });
}
