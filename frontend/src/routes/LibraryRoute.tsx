import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Search, AlertCircle, RotateCw, Trash2, ImportTray, Lens, FolderInput, Download, FileText, Square, Upload, MoreHorizontal } from '@/components/ui/icons';
import { useBooks } from '../hooks/useBooks';
import { ArchivedBooksSection } from '../components/library/ArchivedBooksSection';
import { BookGrid } from '../components/library/BookGrid';
import { SearchField } from '../components/shared/SearchField';
import { EmptyState } from '../components/shared/EmptyState';
import { useLibraryStore } from '../store/useLibraryStore';
import { ExpandableTagPanel } from '../components/library/ExpandableTagPanel';
import { getStoredFilters, persistFilters } from '../lib/libraryFilters';
import { apiClient } from '../api/client';
import { toast } from '../store/useToastStore';
import { Button, Menu, Select } from '../components/ui';
import { BookList } from '../components/library/BookList';
import { useLayoutStore } from '../store/useLayoutStore';
import { getShellInfo, isReaderOnly } from '../lib/shell';
import { Modal } from '../components/shared/Modal';
import { MoveToFolderModal } from '../components/library/MoveToFolderModal';
import { ExportLensDialog } from '../components/library/ExportLensDialog';
import { inFolderFilter, useFolders } from '../hooks/useFolders';
import { useBatchExport } from '../hooks/useBatchExport';
import { ContinueTile } from '../components/library/ContinueTile';
import { bookReadingState, pickContinueBook } from '../lib/bookProgress';

/** "Preparing 2 of 5…" while a batch runs (useBatchExport). */
function batchLabel(verb: string, p: { done: number; total: number }): string {
  return `${verb} ${Math.min(p.done + 1, p.total)} of ${p.total}…`;
}

export const LibraryRoute: React.FC = () => {
  const navigate = useNavigate();
  const { books, isLoading, isError, error, refetch } = useBooks();

  if (!Array.isArray(books)) {
    console.warn('[LibraryRoute] Expected books to be an array, got:', typeof books, books);
  }
  const bookList = Array.isArray(books) ? books : [];

  // An empty Library is not always a fresh install: books can be in Research only, or archived.
  // Asked only when the Library is empty; under ['books'], so deletes and imports refresh it.
  const libraryEmpty = !isLoading && !isError && bookList.length === 0 && !isReaderOnly();
  const { data: elsewhere } = useQuery<{ inResearch: number; archived: number }, Error>({
    queryKey: ['books', 'elsewhere'],
    enabled: libraryEmpty,
    queryFn: async () => {
      const [sources, archived] = await Promise.all([
        apiClient<{ books?: unknown[] }>('/api/books/sources'),
        apiClient<{ books?: unknown[] }>('/api/books/archived'),
      ]);
      return { inResearch: sources.books?.length ?? 0, archived: archived.books?.length ?? 0 };
    },
  });
  const emptyLibraryBody = useMemo(() => {
    const importLine =
      'Import a PDF, EPUB, Word, RTF, Markdown or text file, or a web page, and DunneLens makes its Lens Reading.';
    const inResearch = elsewhere?.inResearch ?? 0;
    const archived = elsewhere?.archived ?? 0;
    if (inResearch === 0 && archived === 0) return `Nothing has been imported on this computer. ${importLine}`;
    const parts: string[] = [];
    if (inResearch > 0) {
      parts.push(
        inResearch === 1
          ? 'One item you imported is in Research only, with its original text.'
          : `${inResearch} items you imported are in Research only, with their original text.`,
      );
    }
    if (archived > 0) {
      parts.push(
        archived === 1
          ? 'One book you deleted is listed under Archived books below.'
          : `${archived} books you deleted are listed under Archived books below.`,
      );
    }
    return `${parts.join(' ')} ${importLine}`;
  }, [elsewhere]);
  const emptyLibraryTitle =
    (elsewhere?.inResearch ?? 0) + (elsewhere?.archived ?? 0) > 0 ? 'No books in your Library' : 'No books yet';

  const [selectedTags, setSelectedTags] = useState<string[]>(() => {
    const stored = getStoredFilters();
    return stored.selectedTags || [];
  });

  const {
    searchQuery,
    setSearchQuery,
    filterType,
    setFilterType,
    folderFilter,
    setFolderFilter,
    selectionMode,
    setSelectionMode,
    selectedBookIds,
    toggleBookSelection,
    selectBooks,
    clearSelection,
  } = useLibraryStore();

  const queryClient = useQueryClient();
  const [isDeleting, setIsDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [lensExportOpen, setLensExportOpen] = useState(false);
  const batch = useBatchExport();
  const batchBusy = batch.progress !== null;
  const { folders, isLoading: foldersLoading } = useFolders();
  const folderName = folders.find((f) => f.id === folderFilter)?.name;
  // The last book clicked in Select mode: Shift-click selects from here.
  const selectAnchorRef = useRef<string | null>(null);

  const handleBatchDelete = async () => {
    setConfirmDelete(false);
    if (selectedBookIds.length === 0 || isDeleting) return;
    const count = selectedBookIds.length;
    setIsDeleting(true);
    try {
      await apiClient('/api/books/batch-delete', {
        method: 'POST',
        body: JSON.stringify({ bookIds: selectedBookIds }),
      });
      toast.success(`Deleted ${count} ${count === 1 ? 'book' : 'books'}.`);
      clearSelection();
      setSelectionMode(false);
      await queryClient.invalidateQueries({ queryKey: ['books'] });
      await queryClient.invalidateQueries({ queryKey: ['sources'] });
      await queryClient.invalidateQueries({ queryKey: ['dossiers'] });
      refetch();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to delete selected books.');
    } finally {
      setIsDeleting(false);
    }
  };

  const isRestoredRef = useRef(false);

  // Restore on LibraryRoute mount if missing or out of sync
  useEffect(() => {
    const stored = getStoredFilters();
    if (stored.filterType !== undefined && stored.filterType !== filterType) {
      setFilterType(stored.filterType);
    }
    if (stored.searchQuery !== undefined && stored.searchQuery !== searchQuery) {
      setSearchQuery(stored.searchQuery);
    }
    if (stored.selectedTags !== undefined) {
      setSelectedTags(stored.selectedTags);
    }
    if (stored.folder !== undefined && stored.folder !== useLibraryStore.getState().folderFilter) {
      setFolderFilter(stored.folder);
    }
    isRestoredRef.current = true;
    refetch();

    const handleBooksChanged = () => {
      refetch();
    };
    window.addEventListener('dunnelens:books-changed', handleBooksChanged);
    return () => {
      window.removeEventListener('dunnelens:books-changed', handleBooksChanged);
    };
  }, [refetch]);

  // Persist filter changes across tab navigation
  useEffect(() => {
    if (!isRestoredRef.current) return;
    persistFilters({
      filterType,
      selectedTags,
      searchQuery,
      folder: folderFilter,
    });
  }, [filterType, selectedTags, searchQuery, folderFilter]);

  // A folder deleted elsewhere (or a stale saved filter) must not leave an invisible filter on.
  useEffect(() => {
    if (foldersLoading || isLoading) return;
    if (folderFilter !== 'all' && folderFilter !== 'unfiled' && !folders.some((f) => f.id === folderFilter)) {
      setFolderFilter('all');
    }
  }, [folders, foldersLoading, isLoading, folderFilter, setFolderFilter]);

  // "Show" choices with counts
  const filterOptions = useMemo(() => {
    const total = bookList.length;
    const novels = bookList.filter((b) => b.contentType === 'novel').length;
    const web = bookList.filter((b) => b.sourceFormat === 'web' || b.sourceSite).length;
    const docs = bookList.filter((b) => b.contentType === 'document' || b.contentType === 'textbook').length;

    return [
      { value: 'all', label: 'All books', count: total },
      { value: 'novel', label: 'Novels', count: novels },
      { value: 'web', label: 'Web and articles', count: web },
      { value: 'document', label: 'Documents', count: docs },
    ];
  }, [bookList]);

  // Top 8 tags across the collection sorted by frequency
  const topTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const b of bookList) {
      if (b.classification && Array.isArray(b.classification.tags)) {
        for (const tag of b.classification.tags) {
          if (tag) {
            counts.set(tag, (counts.get(tag) || 0) + 1);
          }
        }
      }
    }
    if (counts.size === 0) return [];
    return Array.from(counts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
      .slice(0, 8);
  }, [bookList]);

  // Filtered books based on search, content type, and tags (AND combination)
  const filteredBooks = useMemo(() => {
    let list = bookList.filter((b) => inFolderFilter(b, folderFilter));

    // Filter by type
    if (filterType !== 'all') {
      if (filterType === 'web') {
        list = list.filter((b) => b.sourceFormat === 'web' || b.sourceSite);
      } else if (filterType === 'document') {
        list = list.filter((b) => b.contentType === 'document' || b.contentType === 'textbook');
      } else {
        list = list.filter((b) => b.contentType === filterType);
      }
    }

    // Filter by tags (AND combination)
    if (selectedTags.length > 0) {
      list = list.filter((b) => {
        const bookTags = b.classification?.tags || [];
        return selectedTags.every((st) => bookTags.includes(st));
      });
    }

    // Filter by search query
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      list = list.filter(
        (b) =>
          b.title.toLowerCase().includes(q) ||
          (b.author && b.author.toLowerCase().includes(q)) ||
          (b.description && b.description.toLowerCase().includes(q))
      );
    }

    return list;
  }, [bookList, folderFilter, filterType, selectedTags, searchQuery]);

  const libraryView = useLayoutStore((s) => s.libraryView);
  const setLibraryView = useLayoutStore((s) => s.setLibraryView);
  const recentBookIds = useLayoutStore((s) => s.recentBookIds);
  // Tags live behind the ··· menu; chosen tags keep the row shown so no filter is ever hidden.
  const [tagsShown, setTagsShown] = useState(false);
  const showTagRow = topTags.length > 0 && (tagsShown || selectedTags.length > 0);
  // Continue reading: a book in progress, else (reader-only builds, whose list counts come from the
  // bundle) the latest book opened on this device; the tile shows only once it has a resume target.
  const continueBook = useMemo(
    () =>
      pickContinueBook(bookList, recentBookIds) ??
      recentBookIds
        .map((id) => bookList.find((b) => b.id === id))
        .find((b) => b && !bookReadingState(b).finished) ??
      null,
    [bookList, recentBookIds],
  );
  const filtersActive = folderFilter !== 'all' || filterType !== 'all' || selectedTags.length > 0 || searchQuery.trim() !== '';
  const hiddenCount = bookList.length - filteredBooks.length;

  // Select mode: a click toggles one book; Shift-click selects every shown book from the
  // last click to this one (the order on screen, after search and filters).
  const handleSelect = (id: string, opts?: { range?: boolean }) => {
    const anchor = selectAnchorRef.current;
    if (opts?.range && anchor && anchor !== id) {
      const ids = filteredBooks.map((b) => b.id);
      const from = ids.indexOf(anchor);
      const to = ids.indexOf(id);
      if (from !== -1 && to !== -1) {
        selectBooks(ids.slice(Math.min(from, to), Math.max(from, to) + 1));
        selectAnchorRef.current = id;
        return;
      }
    }
    toggleBookSelection(id);
    selectAnchorRef.current = id;
  };
  const shownIds = filteredBooks.map((b) => b.id);
  const allShownSelected = shownIds.length > 0 && shownIds.every((id) => selectedBookIds.includes(id));
  const selectedBooks = bookList.filter((b) => selectedBookIds.includes(b.id));
  const selectedTitles = selectedBooks.map((b) => b.title);

  const handleClearFilters = () => {
    setSearchQuery('');
    setFilterType('all');
    setFolderFilter('all');
    setSelectedTags([]);
  };
  const unfiledCount = bookList.filter((b) => !b.folderId).length;
  const selectedFolderIds = new Set(bookList.filter((b) => selectedBookIds.includes(b.id)).map((b) => b.folderId ?? null));
  const sharedFolderId = selectedFolderIds.size === 1 ? [...selectedFolderIds][0] : undefined;

  return (
    <div className="space-y-6">
      {/* Page header: the title and the count. The view's one raised action, Import, is in the band. */}
      <div>
        <h1 className="font-head text-h1 font-extrabold text-ink tracking-tight">Library</h1>
        <p className="text-ui text-ink-muted mt-1" aria-live="polite">
          {isLoading
            ? 'Loading your books…'
            : `${bookList.length} ${bookList.length === 1 ? 'book' : 'books'}`}
        </p>
      </div>

      {continueBook && !selectionMode && <ContinueTile key={continueBook.id} book={continueBook} />}

      {/* One filter row: search, kind, folder, and ··· for Select, Covers or List, and tags */}
      {bookList.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex-[1_1_14rem] min-w-0">
              <SearchField
                value={searchQuery}
                onChange={setSearchQuery}
                placeholder="Search title, author, description…"
              />
            </div>
            <label className="flex items-center gap-2">
              <span className="text-ui-sm font-semibold text-ink select-none">Show</span>
              <Select size="sm" className="w-auto" value={filterType} onChange={(e) => setFilterType(e.target.value)}>
                {filterOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label} ({o.count})
                  </option>
                ))}
              </Select>
            </label>
            {folders.length > 0 || folderFilter !== 'all' ? (
              <label className="flex items-center gap-2">
                <span className="text-ui-sm font-semibold text-ink select-none">in</span>
                <Select size="sm" className="w-auto" aria-label="Folder" value={folderFilter} onChange={(e) => setFolderFilter(e.target.value)}>
                  <option value="all">All folders</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name} ({f.bookCount})
                    </option>
                  ))}
                  <option value="unfiled">Not in a folder ({unfiledCount})</option>
                </Select>
              </label>
            ) : null}
            <Menu
              label="More library options"
              menuLabel="Library options"
              icon={MoreHorizontal}
              iconOnly
              variant="outline"
              size="sm"
              items={[
                !isReaderOnly() && {
                  kind: 'check',
                  label: 'Select books',
                  checked: selectionMode,
                  onSelect: () => setSelectionMode(!selectionMode),
                },
                !isReaderOnly() && { kind: 'separator' },
                { kind: 'radio', label: 'Covers', checked: libraryView === 'covers', onSelect: () => setLibraryView('covers') },
                { kind: 'radio', label: 'List', checked: libraryView === 'list', onSelect: () => setLibraryView('list') },
                topTags.length > 0 && { kind: 'separator' },
                topTags.length > 0 && {
                  kind: 'check',
                  label: 'Filter by tag',
                  checked: showTagRow,
                  hint: selectedTags.length > 0 ? 'Clear the chosen tags to hide the row.' : undefined,
                  disabled: selectedTags.length > 0,
                  onSelect: () => setTagsShown(!tagsShown),
                },
              ]}
            />
          </div>

          {showTagRow && (
            <ExpandableTagPanel
              tags={topTags}
              selectedTags={selectedTags}
              onToggle={(tag) =>
                setSelectedTags((prev) =>
                  prev.includes(tag)
                    ? prev.filter((t) => t !== tag)
                    : [...prev, tag]
                )
              }
              onClear={selectedTags.length > 0 ? () => setSelectedTags([]) : undefined}
              interactive={true}
            />
          )}
        </div>
      )}

      {/* No filter is ever silent (DunneFlow design rule 1): say what is hidden, with the way back. */}
      {filtersActive && bookList.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-sm text-ink-muted" role="status">
          <span>
            Showing <strong className="text-ink">{filteredBooks.length}</strong> of {bookList.length}
            {folderFilter === 'unfiled' ? ', not in a folder' : folderName ? <>, in the folder <strong className="text-ink">{folderName}</strong></> : null}.{' '}
            {hiddenCount > 0 ? `${hiddenCount} hidden by the search and filters.` : 'Nothing is hidden.'}
          </span>
          <Button variant="quiet" size="sm" onClick={handleClearFilters}>Show all books</Button>
        </p>
      )}

      {/* Selection Action Bar (when selectionMode is active) */}
      {selectionMode && (
        <div
          role="region"
          aria-label="Selection toolbar"
          className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg bg-tint border border-line-strong text-ink-muted text-ui-sm"
        >
          <span className="font-medium text-ink" role="status">
            {selectedBookIds.length === 0
              ? 'Click books to select them. Shift-click selects a range.'
              : `${selectedBookIds.length} ${selectedBookIds.length === 1 ? 'book' : 'books'} selected`}
          </span>
          <div className="flex items-center gap-2">
            {!allShownSelected && shownIds.length > 0 && (
              <Button variant="quiet" size="sm" disabled={isDeleting || batchBusy} onClick={() => selectBooks(shownIds)}>
                {filtersActive ? `Select all ${shownIds.length} shown` : 'Select all'}
              </Button>
            )}
            {selectedBookIds.length > 0 && (
              <>
                <Button
                  size="sm"
                  icon={Download}
                  loading={batch.progress?.kind === 'send'}
                  disabled={isDeleting || batchBusy}
                  title="Saves a .dunnelens file for each book with a Lens Reading. Open them on your tablet or phone: AirDrop or iCloud Drive for iPad and iPhone; Quick Share, a cloud drive or USB for Android."
                  onClick={() => void batch.run('send', selectedBooks)}
                >
                  {batch.progress?.kind === 'send' ? batchLabel('Preparing', batch.progress) : 'Send to tablet or phone'}
                </Button>
                <Button
                  size="sm"
                  icon={FileText}
                  loading={batch.progress?.kind === 'dunnenote'}
                  disabled={isDeleting || batchBusy}
                  title="Saves a DunneNote notebook to Downloads for each book with a Lens Reading."
                  onClick={() => void batch.run('dunnenote', selectedBooks)}
                >
                  {batch.progress?.kind === 'dunnenote' ? batchLabel('Exporting', batch.progress) : 'Export to DunneNote'}
                </Button>
                <Button
                  size="sm"
                  icon={Upload}
                  loading={batch.progress?.kind === 'lens'}
                  disabled={isDeleting || batchBusy}
                  title="Saves each book's Lens Reading to Downloads as Markdown, PDF or EPUB."
                  onClick={() => setLensExportOpen(true)}
                >
                  {batch.progress?.kind === 'lens' ? batchLabel('Exporting', batch.progress) : 'Export…'}
                </Button>
                {batchBusy && (
                  <Button
                    variant="outline"
                    size="sm"
                    icon={Square}
                    disabled={batch.progress?.stopping}
                    title="Stop after the book being prepared now."
                    onClick={batch.stop}
                  >
                    {batch.progress?.stopping ? 'Stopping…' : 'Stop'}
                  </Button>
                )}
                <Button size="sm" icon={FolderInput} disabled={isDeleting || batchBusy} onClick={() => setMoveOpen(true)}>
                  Move to folder…
                </Button>
                <Button variant="danger" size="sm" icon={Trash2} loading={isDeleting} disabled={batchBusy} onClick={() => setConfirmDelete(true)}>
                  {isDeleting ? 'Deleting…' : 'Delete selected'}
                </Button>
                <Button variant="quiet" size="sm" disabled={isDeleting || batchBusy} onClick={clearSelection}>
                  Deselect all
                </Button>
              </>
            )}
            <Button
              size="sm"
              disabled={isDeleting || batchBusy}
              onClick={() => {
                clearSelection();
                setSelectionMode(false);
              }}
            >
              Done selecting
            </Button>
          </div>
        </div>
      )}

      <Modal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`Delete ${selectedBookIds.length} ${selectedBookIds.length === 1 ? 'book' : 'books'}?`}
        description="This removes the original text, the Lens Reading and the reading history. It cannot be undone."
        size="sm"
        danger
        initialFocus="[data-autofocus]"
        footer={
          <>
            <Button variant="quiet" data-autofocus onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <Button variant="danger" icon={Trash2} onClick={() => void handleBatchDelete()}>
              Delete
            </Button>
          </>
        }
      >
        <ul className="max-h-48 overflow-y-auto list-disc pl-5 text-ui-sm text-ink">
          {selectedTitles.slice(0, 12).map((t, i) => (
            <li key={i}>{t}</li>
          ))}
          {selectedTitles.length > 12 && <li className="text-ink-muted">and {selectedTitles.length - 12} more</li>}
        </ul>
      </Modal>

      <ExportLensDialog
        open={lensExportOpen}
        onClose={() => setLensExportOpen(false)}
        count={selectedBooks.length}
        onExport={(opts) => void batch.run('lens', selectedBooks, opts)}
      />

      <MoveToFolderModal
        open={moveOpen}
        onClose={() => setMoveOpen(false)}
        bookIds={selectedBookIds}
        currentFolderId={sharedFolderId}
        onMoved={() => {
          clearSelection();
          setSelectionMode(false);
        }}
      />

      {/* Error state */}
      {isError && (
        <div className="rounded-md border border-err/30 bg-err/10 p-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <AlertCircle className="w-5 h-5 text-err shrink-0" aria-hidden="true" />
            <div>
              <p className="text-ui-sm font-semibold text-ink">Failed to load library</p>
              <p className="text-caption text-ink-muted">
                {error?.message || 'A network error occurred while connecting to the server.'}
              </p>
            </div>
          </div>
          <Button size="sm" icon={RotateCw} className="shrink-0" onClick={() => refetch()}>
            Retry
          </Button>
        </div>
      )}

      {/* Covers or list (both keep the same loading, error and empty states) */}
      {libraryView === 'list' && filteredBooks.length > 0 && !isLoading ? (
        <BookList books={filteredBooks} selectionMode={selectionMode} selectedIds={selectedBookIds} onSelect={handleSelect} />
      ) : (
      <BookGrid
        books={filteredBooks}
        loading={isLoading}
        error={isError ? error : null}
        onRetry={() => refetch()}
        selectionMode={selectionMode}
        selectedIds={selectedBookIds}
        onSelect={handleSelect}
        emptyState={
          bookList.length === 0 && isReaderOnly() ? (
            <EmptyState
              icon={Lens}
              title="No books on this device yet"
              body={
                getShellInfo().platform === 'android'
                  ? 'On your computer, open a book in DunneLens and choose Send to tablet or phone. Copy the .dunnelens file here with Quick Share, a cloud drive or USB, then choose Add a book and pick it.'
                  : 'On your computer, open a book in DunneLens and choose Send to tablet or phone. Then choose Add a book here and pick the .dunnelens file from Files, iCloud Drive or AirDrop.'
              }
            />
          ) : bookList.length === 0 ? (
            <EmptyState
              icon={Lens}
              title={emptyLibraryTitle}
              body={emptyLibraryBody}
              action={{
                label: 'Import a book',
                icon: ImportTray,
                onClick: () => navigate('/import'),
              }}
            />
          ) : (
            <EmptyState
              icon={Search}
              title="No books match"
              body={searchQuery.trim() ? `None of your ${bookList.length} books match "${searchQuery}" with the current filters.` : `None of your ${bookList.length} books match the current filters.`}
              action={{
                label: 'Clear search and filters',
                onClick: handleClearFilters,
              }}
            />
          )
        }
      />
      )}

      {/* Books deleted from Library and Research keep their history until "Delete everything". Not on tablets. */}
      {isReaderOnly() ? null : <ArchivedBooksSection />}
    </div>
  );
};
