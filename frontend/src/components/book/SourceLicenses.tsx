import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../../api/client';
import type { SourceLicense } from '../../types/domain';
import { Modal } from '../shared/Modal';
import { Button } from '../ui';
import { SourceText } from '../ui/icons';

const label = (l: SourceLicense) => [l.name, l.version].filter(Boolean).join(' ');

/**
 * The license the source came with, under the synopsis. The name opens the license as the file
 * gives it, word for word; a license the file only names is plain text.
 */
export function SourceLicenses({ bookId, licenses }: { bookId: string; licenses: SourceLicense[] }) {
  const [open, setOpen] = useState<SourceLicense | null>(null);
  const { data, isLoading, isError, refetch } = useQuery<string, Error>({
    queryKey: ['source-license', bookId, open?.id],
    queryFn: async () => (await apiClient<{ text: string }>(`/api/books/${bookId}/licenses/${open?.id}`)).text,
    enabled: open !== null,
    staleTime: Infinity,
  });
  if (licenses.length === 0) return null;

  return (
    <div className="mt-4 pt-3 border-t border-line text-ui-sm text-ink-muted space-y-1">
      {licenses.map((l) => (
        <p key={l.id} className="m-0">
          License{l.source ? ` (${l.source})` : ''}:{' '}
          {l.hasText ? (
            <button
              type="button"
              className="text-accent-ink underline underline-offset-2 text-start"
              aria-haspopup="dialog"
              onClick={() => setOpen(l)}
            >
              {label(l)}
            </button>
          ) : (
            <span className="text-ink">{label(l)}</span>
          )}
          {[l.edition, l.rights].filter(Boolean).map((fact) => ` · ${fact}`)}
        </p>
      ))}
      <Modal
        open={open !== null}
        onClose={() => setOpen(null)}
        title={open ? label(open) : 'License'}
        size="lg"
        footer={<Button variant="quiet" onClick={() => setOpen(null)}>Close</Button>}
      >
        <p className="m-0 mb-3 inline-flex items-center gap-1.5 text-caption text-ink-muted">
          <SourceText className="w-4 h-4" aria-hidden="true" />
          Original text from the imported file, word for word
        </p>
        {isLoading && <p role="status" className="m-0 text-ui-sm text-ink-muted">Loading the license…</p>}
        {isError && (
          <p role="alert" className="m-0 text-ui-sm text-err">
            The license text could not be loaded.{' '}
            <Button variant="quiet" size="sm" onClick={() => void refetch()}>Try again</Button>
          </p>
        )}
        {data && <div className="whitespace-pre-line font-reading text-ui-sm text-ink leading-relaxed">{data}</div>}
      </Modal>
    </div>
  );
}
