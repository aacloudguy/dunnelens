import { useCallback, useState } from 'react';
import { apiFetch } from '../api/client';
import { toast } from '../store/useToastStore';

interface ExportResult {
  name?: string;
  folder?: string;
  error?: string;
}

export const DUNNENOTE_EXPORT_HINT =
  'Saves a DunneNote notebook to Downloads: the Lens Reading, linked to the original text it came from.';

/**
 * Desktop: saves the book as a DunneNote notebook (docs/DUNNENOTE_EXPORT.md). A one-way copy:
 * the Lens Reading with links to its sources, and the original text. Used by the Book page's
 * Share and export menu.
 */
export function useExportToDunneNote(bookId: string) {
  const [busy, setBusy] = useState(false);
  const exportNotebook = useCallback(async () => {
    setBusy(true);
    try {
      const res = await apiFetch(`/api/books/${encodeURIComponent(bookId)}/export/dunnenote`, { method: 'POST' });
      const body = (await res.json().catch(() => ({}))) as ExportResult;
      if (!res.ok) throw new Error(body.error || 'Could not export the notebook.');
      const folder = body.folder === '~/Downloads' ? 'Downloads' : body.folder;
      toast.success(`Saved ${body.name} to ${folder}. In DunneNote, choose Open notebook… and pick it.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not export the notebook.');
    } finally {
      setBusy(false);
    }
  }, [bookId]);
  return { exportNotebook, busy };
}
