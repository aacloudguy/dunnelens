import { useLocation, useNavigate } from 'react-router-dom';
import { Folder as FolderIcon, FolderPlus, Settings } from '@/components/ui/icons';
import { IconButton } from '../ui';
import { useFolders } from '../../hooks/useFolders';
import { useLibraryStore } from '../../store/useLibraryStore';
import { playUiSound } from '../../audio/soundPlayer';

/**
 * The Library's folders in the sidebar. Choosing one shows the Library filtered to it (the
 * Library says so and offers the way back: no silent filter). On the desktop the heading has
 * New folder and Manage folders; on iPad/iPhone/Android the list is the sent books' folders
 * and is read-only.
 */
export function SidebarFolders() {
  const { folders, readOnly } = useFolders();
  const folderFilter = useLibraryStore((s) => s.folderFilter);
  const setFolderFilter = useLibraryStore((s) => s.setFolderFilter);
  const navigate = useNavigate();
  const location = useLocation();
  const openFoldersDialog = useLibraryStore((s) => s.openFoldersDialog);

  if (readOnly && folders.length === 0) return null;
  const onLibrary = location.pathname === '/';

  return (
    <section className="shell-section" aria-labelledby="shell-folders-heading">
      <div className="shell-section-heading-row">
        <h2 id="shell-folders-heading" className="shell-section-heading">
          Folders
        </h2>
        {readOnly ? null : (
          <span className="shell-section-actions">
            <IconButton icon={FolderPlus} label="New folder" size="sm" onClick={() => openFoldersDialog('new')} />
            {folders.length > 0 ? (
              <IconButton icon={Settings} label="Manage folders" size="sm" onClick={() => openFoldersDialog('manage')} />
            ) : null}
          </span>
        )}
      </div>
      {folders.length === 0 ? (
        <p className="shell-section-empty">Group books into folders: select them in the Library, then Move to folder.</p>
      ) : (
        <ul className="shell-nav">
          {folders.map((f) => {
            const active = onLibrary && folderFilter === f.id;
            return (
              <li key={f.id}>
                <button
                  type="button"
                  className="shell-nav-item shell-nav-button"
                  data-recent=""
                  aria-current={active ? 'page' : undefined}
                  title={`${f.name}: ${f.bookCount} ${f.bookCount === 1 ? 'book' : 'books'}`}
                  onClick={() => {
                    playUiSound('ui.button.secondary');
                    setFolderFilter(active ? 'all' : f.id);
                    if (!onLibrary) navigate('/');
                  }}
                >
                  <FolderIcon aria-hidden="true" />
                  <span className="truncate flex-1 text-start">{f.name}</span>
                  <span className="shell-nav-count">{f.bookCount}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
