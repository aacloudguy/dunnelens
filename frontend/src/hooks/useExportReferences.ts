import { useCallback, useState } from 'react';
import { toast } from '../store/useToastStore';
import { postExport } from './useBatchExport';

export type ReferencesFormat = 'markdown' | 'bibtex';

/**
 * Desktop: saves the sources a book cites to Downloads. `pick` holds the places, in the list of
 * `of` references, of those the card shows; all of them when it is not given.
 */
export function useExportReferences(bookId: string) {
  const [busy, setBusy] = useState(false);
  const exportReferences = useCallback(
    async (format: ReferencesFormat, of: number, pick?: number[]) => {
      setBusy(true);
      try {
        const saved = await postExport(
          `/api/books/${encodeURIComponent(bookId)}/export/references`,
          pick ? { format, pick, of } : { format },
          'Could not export the references.',
        );
        toast.success(`Saved ${saved.name} to ${saved.folder === '~/Downloads' ? 'Downloads' : saved.folder}.`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Could not export the references.');
      } finally {
        setBusy(false);
      }
    },
    [bookId],
  );
  return { exportReferences, busy };
}
