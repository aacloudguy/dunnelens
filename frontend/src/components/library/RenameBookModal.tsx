import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../../api/client';
import { toast } from '../../store/useToastStore';
import { Modal } from '../shared/Modal';
import { Button, Field, Input } from '../ui';

export interface RenameBookModalProps {
  open: boolean;
  onClose: () => void;
  bookId: string;
  title: string;
}

/** Gives a book another title. Only the title changes: its text, Lens Reading and synopsis stay. */
export function RenameBookModal({ open, onClose, bookId, title }: RenameBookModalProps) {
  const queryClient = useQueryClient();
  const [value, setValue] = useState(title);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const unchanged = value.trim() === '' || value.trim() === title;

  useEffect(() => {
    if (!open) return;
    setValue(title);
    setError(null);
    // Only when the dialog opens: the book refreshing must not undo what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = async () => {
    if (busy || unchanged) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient<{ book: { title: string } }>(`/api/books/${encodeURIComponent(bookId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: value }),
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['book', bookId] }),
        queryClient.invalidateQueries({ queryKey: ['books'] }),
      ]);
      toast.success(`Renamed to "${res.book.title}".`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The book could not be renamed. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Rename this book"
      description="Only the title changes. The synopsis and the chapters keep their words."
      size="sm"
      initialFocus="input"
      footer={
        <>
          <Button variant="quiet" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="main" loading={busy} disabled={unchanged} onClick={() => void submit()}>
            Rename
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label="Title" error={error ?? undefined}>
          <Input value={value} maxLength={300} onFocus={(e) => e.target.select()} onChange={(e) => setValue(e.target.value)} />
        </Field>
      </form>
    </Modal>
  );
}
