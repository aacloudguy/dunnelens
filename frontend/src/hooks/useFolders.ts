import { useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../api/client';
import { isReaderOnly } from '../lib/shell';
import type { Book, Folder } from '../types/domain';
import { useBooks } from './useBooks';

interface RawFolder {
  id: string;
  name: string;
  book_count?: number;
}

const byName = (a: Folder, b: Folder) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });

/**
 * The Library's folders, A to Z. Book counts come from the books the Library shows, so the
 * Sidebar and the filter always agree with the covers on screen.
 *
 * Reader-only (iPad/iPhone/Android): there is no /api/folders; the folders are the ones the
 * sent books carry (book.folderId/folderName in each bundle), and cannot be changed there.
 */
export function useFolders() {
  const readerOnly = isReaderOnly();
  const { books } = useBooks();
  const query = useQuery<Folder[], Error>({
    queryKey: ['folders'],
    queryFn: async () => {
      const res = await apiClient<{ folders: RawFolder[] }>('/api/folders');
      return (res.folders || []).map((f) => ({ id: f.id, name: f.name, bookCount: f.book_count ?? 0 }));
    },
    enabled: !readerOnly,
  });

  const folders = useMemo<Folder[]>(() => {
    const counts = new Map<string, number>();
    const names = new Map<string, string>();
    for (const b of books) {
      if (!b.folderId) continue;
      counts.set(b.folderId, (counts.get(b.folderId) ?? 0) + 1);
      if (b.folderName) names.set(b.folderId, b.folderName);
    }
    const list: Folder[] = readerOnly
      ? Array.from(names).map(([id, name]) => ({ id, name, bookCount: 0 }))
      : (query.data ?? []);
    return list.map((f) => ({ ...f, bookCount: counts.get(f.id) ?? 0 })).sort(byName);
  }, [books, query.data, readerOnly]);

  return { folders, isLoading: !readerOnly && query.isLoading, readOnly: readerOnly };
}

/** Does the book pass the Library's folder filter ('all', 'unfiled' or a folder id)? */
export function inFolderFilter(book: Book, filter: string): boolean {
  if (filter === 'all') return true;
  if (filter === 'unfiled') return !book.folderId;
  return book.folderId === filter;
}

/** Folder changes. Each one refreshes the folder list and the books (their folder fields). */
export function useFolderActions() {
  const queryClient = useQueryClient();
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['folders'] }),
      queryClient.invalidateQueries({ queryKey: ['books'] }),
      queryClient.invalidateQueries({ queryKey: ['book'] }),
    ]);
  };
  const post = (url: string, method: string, body?: unknown) =>
    apiClient<Record<string, unknown>>(url, { method, body: body === undefined ? undefined : JSON.stringify(body) });

  return {
    async createFolder(name: string): Promise<Folder> {
      const res = (await post('/api/folders', 'POST', { name })) as { folder: RawFolder };
      await refresh();
      return { id: res.folder.id, name: res.folder.name, bookCount: 0 };
    },
    async renameFolder(id: string, name: string): Promise<void> {
      await post(`/api/folders/${encodeURIComponent(id)}`, 'PATCH', { name });
      await refresh();
    },
    async deleteFolder(id: string): Promise<void> {
      await post(`/api/folders/${encodeURIComponent(id)}`, 'DELETE');
      await refresh();
    },
    /** Files the books in the folder, or unfiles them with null. Returns how many moved. */
    async moveBooks(bookIds: string[], folderId: string | null): Promise<number> {
      const res = (await post('/api/books/move-to-folder', 'POST', { bookIds, folderId })) as { movedIds?: string[] };
      await refresh();
      return res.movedIds?.length ?? 0;
    },
  };
}
