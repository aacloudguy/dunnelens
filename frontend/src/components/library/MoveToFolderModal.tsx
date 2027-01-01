import React, { useEffect, useId, useState } from 'react';
import { FolderInput } from '@/components/ui/icons';
import { Modal } from '../shared/Modal';
import { Button, Field, Input } from '../ui';
import { useFolderActions, useFolders } from '../../hooks/useFolders';
import { toast } from '../../store/useToastStore';

const NEW = '__new__';
const NONE = '__none__';

export interface MoveToFolderModalProps {
  open: boolean;
  onClose: () => void;
  bookIds: string[];
  /** The books' current folder when they share one (preselected), else undefined. */
  currentFolderId?: string | null;
  /** Called after a successful move, e.g. to leave Select mode. */
  onMoved?: () => void;
}

/**
 * Puts books in a folder (a book is in at most one), in a new folder, or in none.
 * Used by the Library's Select mode and by Book details.
 */
export function MoveToFolderModal({ open, onClose, bookIds, currentFolderId, onMoved }: MoveToFolderModalProps) {
  const { folders } = useFolders();
  const { createFolder, moveBooks } = useFolderActions();
  const [choice, setChoice] = useState<string>(NEW);
  const [newName, setNewName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const groupId = useId();
  const count = bookIds.length;
  const noun = count === 1 ? 'book' : 'books';

  useEffect(() => {
    if (!open) return;
    setChoice(currentFolderId ?? (folders.length > 0 ? folders[0].id : NEW));
    setNewName('');
    setError(null);
    // Only when the dialog opens: the folder list refreshing must not undo the user's choice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = async () => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      let folderId: string | null = choice === NONE ? null : choice;
      let folderName = folders.find((f) => f.id === choice)?.name;
      if (choice === NEW) {
        const folder = await createFolder(newName);
        folderId = folder.id;
        folderName = folder.name;
      }
      const moved = await moveBooks(bookIds, folderId);
      const movedNoun = moved === 1 ? 'book' : 'books';
      toast.success(folderId ? `Moved ${moved} ${movedNoun} to "${folderName}".` : `Removed ${moved} ${movedNoun} from their folder.`);
      onMoved?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The books could not be moved.');
    } finally {
      setBusy(false);
    }
  };

  const option = (value: string, label: React.ReactNode, hint?: string) => (
    <label key={value} className="flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-subtle cursor-pointer">
      <input
        type="radio"
        name={groupId}
        value={value}
        checked={choice === value}
        onChange={() => setChoice(value)}
        className="accent-[rgb(var(--accent))]"
      />
      <span className="flex-1 min-w-0 truncate text-ui text-ink">{label}</span>
      {hint ? <span className="text-caption text-ink-muted">{hint}</span> : null}
    </label>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Move ${count} ${noun} to a folder`}
      description="A book is in one folder at a time. Moving it takes it out of its old folder."
      size="sm"
      footer={
        <>
          <Button variant="quiet" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="main"
            icon={FolderInput}
            loading={busy}
            disabled={choice === NEW && newName.trim() === ''}
            onClick={() => void submit()}
          >
            {choice === NONE ? 'Remove from folder' : 'Move'}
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
        <fieldset className="m-0 p-0 border-0 space-y-0.5 max-h-64 overflow-y-auto">
          <legend className="sr-only">Folder</legend>
          {folders.map((f) =>
            option(f.id, f.name, f.id === currentFolderId ? 'current' : `${f.bookCount} ${f.bookCount === 1 ? 'book' : 'books'}`),
          )}
          {option(NEW, 'New folder…')}
          {option(NONE, 'No folder', currentFolderId === null ? 'current' : undefined)}
        </fieldset>
        {choice === NEW ? (
          <Field label="New folder name" className="mt-3" error={error ?? undefined}>
            <Input
              autoFocus
              value={newName}
              maxLength={80}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="For example: Reading group"
            />
          </Field>
        ) : error ? (
          <p className="mt-3 text-ui-sm text-err" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}
