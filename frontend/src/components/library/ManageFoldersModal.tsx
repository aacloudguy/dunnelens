import { useEffect, useState } from 'react';
import { Folder as FolderIcon, FolderPlus, Trash2 } from '@/components/ui/icons';
import { Modal } from '../shared/Modal';
import { Button, Field, Input } from '../ui';
import { useFolderActions, useFolders } from '../../hooks/useFolders';
import { useLibraryStore } from '../../store/useLibraryStore';
import { toast } from '../../store/useToastStore';
import type { Folder } from '../../types/domain';

type RowMode = { id: string; kind: 'rename' | 'delete' } | null;

export interface ManageFoldersModalProps {
  open: boolean;
  onClose: () => void;
  /** Open straight on the "New folder" field. */
  startWithNew?: boolean;
}

/**
 * Create, rename and delete Library folders. Deleting a folder never deletes a book: its
 * books stay in the Library, unfiled. Rename and delete happen in the row (no stacked dialog).
 */
export function ManageFoldersModal({ open, onClose, startWithNew = false }: ManageFoldersModalProps) {
  const { folders } = useFolders();
  const { createFolder, renameFolder, deleteFolder } = useFolderActions();
  const folderFilter = useLibraryStore((s) => s.folderFilter);
  const setFolderFilter = useLibraryStore((s) => s.setFolderFilter);
  const [newName, setNewName] = useState('');
  const [rowMode, setRowMode] = useState<RowMode>(null);
  const [rename, setRename] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setNewName('');
    setRowMode(null);
    setError(null);
  }, [open]);

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };

  const onCreate = () =>
    run(async () => {
      const f = await createFolder(newName);
      setNewName('');
      toast.success(`Created the folder "${f.name}".`);
    });

  const onRename = (f: Folder) =>
    run(async () => {
      await renameFolder(f.id, rename);
      setRowMode(null);
    });

  const onDelete = (f: Folder) =>
    run(async () => {
      await deleteFolder(f.id);
      if (folderFilter === f.id) setFolderFilter('all');
      setRowMode(null);
      toast.success(
        f.bookCount > 0
          ? `Deleted "${f.name}". Its ${f.bookCount} ${f.bookCount === 1 ? 'book is' : 'books are'} still in the Library.`
          : `Deleted "${f.name}".`,
      );
    });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Folders"
      description="Folders group books in the Library. A book is in one folder at a time."
      size="md"
      initialFocus={startWithNew ? '[data-new-folder]' : undefined}
      footer={
        <Button variant="quiet" onClick={onClose}>
          Done
        </Button>
      }
    >
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (newName.trim()) void onCreate();
        }}
      >
        <Field label="New folder" className="flex-1">
          <Input
            data-new-folder=""
            value={newName}
            maxLength={80}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Folder name"
          />
        </Field>
        <Button type="submit" icon={FolderPlus} disabled={busy || newName.trim() === ''}>
          Create
        </Button>
      </form>

      {error ? (
        <p className="mt-3 text-ui-sm text-err" role="alert">
          {error}
        </p>
      ) : null}

      {folders.length === 0 ? (
        <p className="mt-4 text-ui-sm text-ink-muted">No folders yet.</p>
      ) : (
        <ul className="mt-4 divide-y divide-line border-y border-line">
          {folders.map((f) => {
            const mode = rowMode?.id === f.id ? rowMode.kind : null;
            const books = `${f.bookCount} ${f.bookCount === 1 ? 'book' : 'books'}`;
            if (mode === 'rename') {
              return (
                <li key={f.id} className="py-2">
                  <form
                    className="flex items-end gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void onRename(f);
                    }}
                  >
                    <Field label={`Rename "${f.name}"`} hideLabel className="flex-1">
                      <Input autoFocus value={rename} maxLength={80} onChange={(e) => setRename(e.target.value)} />
                    </Field>
                    <Button type="submit" size="sm" variant="main" disabled={busy || rename.trim() === ''}>
                      Save
                    </Button>
                    <Button type="button" size="sm" variant="quiet" onClick={() => setRowMode(null)}>
                      Cancel
                    </Button>
                  </form>
                </li>
              );
            }
            if (mode === 'delete') {
              return (
                <li key={f.id} className="py-2 flex flex-wrap items-center gap-2" role="group" aria-label={`Delete ${f.name}`}>
                  <span className="flex-1 min-w-0 text-ui-sm text-ink">
                    Delete <strong>{f.name}</strong>?{' '}
                    {f.bookCount > 0 ? `Its ${books} stay in the Library, without a folder.` : 'It is empty.'}
                  </span>
                  <Button size="sm" variant="danger" icon={Trash2} loading={busy} onClick={() => void onDelete(f)}>
                    Delete folder
                  </Button>
                  <Button size="sm" variant="quiet" autoFocus onClick={() => setRowMode(null)}>
                    Cancel
                  </Button>
                </li>
              );
            }
            return (
              <li key={f.id} className="py-2 flex items-center gap-3">
                <FolderIcon className="w-4 h-4 shrink-0 text-ink-muted" aria-hidden="true" />
                <span className="flex-1 min-w-0 truncate text-ui text-ink">{f.name}</span>
                <span className="text-caption text-ink-muted">{books}</span>
                <Button
                  size="sm"
                  variant="quiet"
                  aria-label={`Rename ${f.name}`}
                  onClick={() => {
                    setRename(f.name);
                    setError(null);
                    setRowMode({ id: f.id, kind: 'rename' });
                  }}
                >
                  Rename
                </Button>
                <Button
                  size="sm"
                  variant="quiet"
                  aria-label={`Delete ${f.name}`}
                  onClick={() => {
                    setError(null);
                    setRowMode({ id: f.id, kind: 'delete' });
                  }}
                >
                  Delete
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}
