import { create } from 'zustand';
import { getStoredFilters } from '../lib/libraryFilters';

interface LibraryState {
  searchQuery: string;
  filterType: string;
  /** Folder filter: 'all', 'unfiled', or a folder (id on desktop, name in reader-only). */
  folderFilter: string;
  selectionMode: boolean;
  selectedBookIds: string[];
  setSearchQuery: (query: string) => void;
  setFilterType: (filter: string) => void;
  setFolderFilter: (folder: string) => void;
  setSelectionMode: (enabled: boolean) => void;
  toggleBookSelection: (id: string) => void;
  /** Add these books to the selection (Select all, Shift-click ranges). */
  selectBooks: (ids: string[]) => void;
  clearSelection: () => void;
  /** The Folders dialog (create, rename, delete). Lives in Layout, so a sidebar that closes or
   *  turns into an overlay when the window narrows does not close it. */
  foldersDialog: null | 'manage' | 'new';
  openFoldersDialog: (mode: 'manage' | 'new') => void;
  closeFoldersDialog: () => void;
}

const initialFilters = getStoredFilters();

export const useLibraryStore = create<LibraryState>((set) => ({
  searchQuery: initialFilters.searchQuery ?? '',
  filterType: initialFilters.filterType ?? 'all',
  folderFilter: initialFilters.folder ?? 'all',
  selectionMode: false,
  selectedBookIds: [],
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setFilterType: (filterType) => set({ filterType }),
  setFolderFilter: (folderFilter) => set({ folderFilter }),
  setSelectionMode: (selectionMode) => set({ selectionMode, selectedBookIds: [] }),
  toggleBookSelection: (id) =>
    set((state) => ({
      selectedBookIds: state.selectedBookIds.includes(id)
        ? state.selectedBookIds.filter((item) => item !== id)
        : [...state.selectedBookIds, id],
    })),
  selectBooks: (ids) =>
    set((state) => ({
      selectedBookIds: [...state.selectedBookIds, ...ids.filter((id) => !state.selectedBookIds.includes(id))],
    })),
  clearSelection: () => set({ selectedBookIds: [] }),
  foldersDialog: null,
  openFoldersDialog: (foldersDialog) => set({ foldersDialog }),
  closeFoldersDialog: () => set({ foldersDialog: null }),
}));
