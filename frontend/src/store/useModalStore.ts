import { create } from 'zustand';

export type ModalName =
  | 'deleteBook'
  | 'addChapter'
  | 'duplicateBook';

export interface ModalStore {
  active: { name: ModalName; props: Record<string, unknown> } | null;
  open: (name: ModalName, props?: Record<string, unknown>) => void;
  close: () => void;
}

export const useModalStore = create<ModalStore>((set) => ({
  active: null,
  open: (name, props = {}) => set({ active: { name, props } }),
  close: () => set({ active: null }),
}));

export function useModal() {
  return {
    open: useModalStore((s) => s.open),
    close: useModalStore((s) => s.close),
  };
}

/** What Replace would delete with the old copy, and its folder (409 DUPLICATE_BOOK, existingBookDetails). */
export interface DuplicateBookDetails {
  highlights: number;
  notes: number;
  editedChapters: number;
  folderName: string | null;
  /** The old copy also holds other sources (a dossier): nothing is deleted, a separate book is made. */
  inDossier?: boolean;
}

/**
 * Ask whether to replace a book that is already in the library (duplicate
 * import). Resolves true for Replace, false for Cancel or a dismissed dialog.
 */
export function askReplaceDuplicate(existingTitle?: string, details?: DuplicateBookDetails): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const answer = (replace: boolean) => {
      if (settled) return;
      settled = true;
      useModalStore.getState().close();
      resolve(replace);
    };
    useModalStore.getState().open('duplicateBook', { existingTitle, details, answer });
  });
}
