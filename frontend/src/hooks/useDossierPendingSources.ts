import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../api/client';

/** A dossier source its Lens Reading was not planned from (GET /api/books/:id/dossier-sources/pending). */
export interface PendingDossierSource {
  title: string;
  addedAt: string | null;
  chapters: number;
  words: number;
}

export interface DossierPendingSources {
  dossierId: string | null;
  /** The Lens book: the dossier itself (in place) or the book "Make the Lens Reading" made. Null: none yet. */
  lensBookId: string | null;
  newChapterCount: number;
  sources: PendingDossierSource[];
  /** The new sources are too short, even together, to get chapters of their own (mode 'new' is refused). */
  tooShort?: boolean;
  /** A task for the dossier or its Lens book is queued or running. */
  busy: boolean;
}

export type DossierApplyMode = 'new' | 'whole';

/**
 * Sources added to a dossier after its Lens Reading was planned. `id` is the dossier or its Lens
 * book. Under ['books', …] so adding a source or finishing an import refreshes it.
 */
export function useDossierPendingSources(id?: string | null, enabled = true) {
  return useQuery<DossierPendingSources, Error>({
    queryKey: ['books', id, 'dossier-pending'],
    enabled: Boolean(id) && enabled,
    queryFn: () => apiClient<DossierPendingSources>(`/api/books/${id}/dossier-sources/pending`),
    // A source being added shows up when its import finishes; look again now and then meanwhile,
    // and more often while the sources are being added.
    refetchInterval: (query) => (query.state.data?.busy ? 4_000 : 15_000),
  });
}

/** Puts the pending sources into the Lens Reading: 'new' chapters after the others, or the 'whole' reading again. */
export function useApplyDossierSources(id?: string | null) {
  const queryClient = useQueryClient();
  return useMutation<
    { taskId: string; lensBookId: string; mode: DossierApplyMode },
    Error,
    { mode: DossierApplyMode; confirmReplaceEdits?: boolean }
  >({
    mutationFn: ({ mode, confirmReplaceEdits = false }) =>
      apiClient(`/api/books/${id}/dossier-sources/apply`, {
        method: 'POST',
        body: JSON.stringify({ mode, confirmReplaceEdits }),
      }),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['books'] });
      queryClient.invalidateQueries({ queryKey: ['book', result.lensBookId] });
      queryClient.invalidateQueries({ queryKey: ['smart-chapters', 'book', result.lensBookId] });
      queryClient.invalidateQueries({ queryKey: ['import-queue'] });
      try {
        window.dispatchEvent(new CustomEvent('dunnelens:books-changed'));
      } catch {}
    },
  });
}
