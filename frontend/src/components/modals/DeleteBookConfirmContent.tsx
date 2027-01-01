import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Trash2 } from '@/components/ui/icons';
import { apiClient } from '../../api/client';
import { useLifecycle } from '../../hooks/useLifecycle';
import { Button, Input } from '../ui';

export interface DeleteBookConfirmContentProps {
  close: (reason?: 'action') => void;
  bookId: string;
  bookTitle: string;
  chapterCount: number;
}

type DeleteOp = 'A' | 'B' | 'C' | 'D';

interface OperationOption {
  id: DeleteOp;
  label: string;
  description: string;
  warning?: string;
  buttonLabel: string;
  danger?: boolean;
}

export function DeleteBookConfirmContent({
  close,
  bookId,
  bookTitle,
  chapterCount,
}: DeleteBookConfirmContentProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: lifecycleDetails } = useLifecycle(bookId);

  const lifecycleState = lifecycleDetails?.lifecycle?.lifecycle_state;
  const isArchived = lifecycleState === 'archived';

  const [selectedOp, setSelectedOp] = useState<DeleteOp>(isArchived ? 'D' : 'B');
  const [typedTitle, setTypedTitle] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The lifecycle loads after the dialog opens: an archived book has nothing
  // left to remove but its history, so D is then its only choice.
  useEffect(() => {
    if (isArchived) setSelectedOp('D');
  }, [isArchived]);

  const liveOptions: OperationOption[] = [
    {
      id: 'A',
      label: 'Remove from the Library, keep the original text in Research',
      description:
        'The Lens Reading leaves your Library. The original text stays in Research, so you can make the Lens Reading again later.',
      buttonLabel: 'Remove from Library',
    },
    {
      id: 'B',
      label: 'Remove from the Library and delete the original text',
      description:
        'The Lens Reading and the original text are both removed. Your reading progress and model usage records are kept.',
      buttonLabel: 'Delete book and original',
      danger: true,
    },
    {
      id: 'C',
      label: 'Delete the original text only, keep the Lens Reading',
      description:
        'Removes the original chapters and keeps the Lens Reading in your Library.',
      warning:
        'Without the original, the Lens Reading can no longer link sentences back to their source, and it cannot be made again.',
      buttonLabel: 'Delete original only',
      danger: true,
    },
  ];
  const archivedOption: OperationOption = {
    id: 'D',
    label: 'Delete everything, including history (archived books only)',
    description:
      'Removes what is left of the book: its title, reading history and chapter names. The record of what the language model cost is kept, without the book.',
    warning: 'This cannot be undone. It is offered only because the book is archived.',
    buttonLabel: 'Delete everything',
    danger: true,
  };
  const options: OperationOption[] = isArchived ? [archivedOption] : liveOptions;

  const currentOption = options.find((o) => o.id === selectedOp) || options[0];
  const needsConfirmation = (chapterCount > 0 || selectedOp === 'D') && selectedOp !== 'A';
  const isConfirmed = !needsConfirmation || typedTitle === bookTitle;

  const handleDelete = async () => {
    if (!isConfirmed || isDeleting) return;

    setIsDeleting(true);
    setError(null);

    try {
      await apiClient<{ success: boolean; operation?: string }>(`/api/books/${bookId}`, {
        method: 'DELETE',
        body: JSON.stringify({ operation: selectedOp }),
      });

      // Invalidate relevant caches
      await queryClient.invalidateQueries({ queryKey: ['books'] });
      await queryClient.invalidateQueries({ queryKey: ['sources'] });
      await queryClient.invalidateQueries({ queryKey: ['dossiers'] });
      await queryClient.invalidateQueries({ queryKey: ['import-queue'] });
      await queryClient.invalidateQueries({ queryKey: ['book', bookId] });
      await queryClient.invalidateQueries({ queryKey: ['book-lifecycle', bookId] });
      await queryClient.invalidateQueries({ queryKey: ['llm-usage-summary'] });

      close('action');
      navigate('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete book');
      setIsDeleting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* 4-Option Operation Selector */}
      <fieldset className="space-y-2">
        <legend className="text-ui-sm font-medium text-ink mb-2">
          What should be deleted?
        </legend>
        <div className="space-y-2">
          {options.map((opt) => {
            const isSelected = selectedOp === opt.id;
            return (
              <label
                key={opt.id}
                className={`block p-3 rounded-md border text-ui-sm cursor-pointer transition-colors ${
                  isSelected
                    ? 'border-line-strong bg-select-wash shadow-[inset_0.1875rem_0_0_rgb(var(--select-bar))]'
                    : 'border-line bg-surface hover:bg-subtle'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <input
                    type="radio"
                    name="delete-operation"
                    value={opt.id}
                    checked={isSelected}
                    onChange={() => setSelectedOp(opt.id)}
                    className="mt-1 accent-[rgb(var(--accent))]"
                  />
                  <div className="space-y-1 flex-1">
                    <p className={`text-ink leading-snug ${isSelected ? 'font-semibold' : 'font-medium'}`}>{opt.label}</p>
                    <p className="text-caption text-ink-muted leading-relaxed">
                      {opt.description}
                    </p>
                    {opt.warning && (
                      <div className="flex items-start gap-1.5 p-2 mt-1.5 rounded bg-chip-bg text-chip-ink text-caption">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                        <span>{opt.warning}</span>
                      </div>
                    )}
                  </div>
                </div>
              </label>
            );
          })}
        </div>
      </fieldset>

      {needsConfirmation ? (
        <div className="space-y-2 pt-1 border-t border-line">
          <p className="text-ui-sm text-ink">
            To confirm, type the title <span className="font-mono font-semibold select-all text-err">{bookTitle}</span> exactly.
          </p>
          <Input
            type="text"
            aria-label="Book title, to confirm"
            value={typedTitle}
            onChange={(e) => setTypedTitle(e.target.value)}
            placeholder="Type the exact book title"
            autoFocus
          />
        </div>
      ) : (
        <p className="text-ui-sm text-ink-muted pt-1">
          <strong className="text-ink">{currentOption.label}</strong> for{' '}
          <strong className="text-ink">{bookTitle}</strong>?
        </p>
      )}

      {error && (
        <p role="alert" className="text-caption text-err font-medium animate-fade-in">
          {error}
        </p>
      )}

      {/* Action buttons */}
      <div className="pt-2 flex flex-wrap justify-end gap-2 border-t border-line">
        <Button variant="quiet" disabled={isDeleting} onClick={() => close('action')}>
          Cancel
        </Button>
        <Button
          variant={currentOption.danger ? 'danger' : 'outline'}
          icon={currentOption.danger ? Trash2 : undefined}
          loading={isDeleting}
          disabled={!isConfirmed}
          onClick={handleDelete}
        >
          {isDeleting ? 'Processing…' : currentOption.buttonLabel}
        </Button>
      </div>
    </div>
  );
}
