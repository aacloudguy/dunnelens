import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../api/client';

export type NameKind = 'person' | 'organization' | 'place' | 'law' | 'work';

/** One name of a book, with what the book says of it and the passage that says so. */
export interface NameEntry {
  name: string;
  kind: NameKind;
  /** Other ways the book writes it, for the search. */
  also: string[];
  /** Clearest first; empty when the book only tells about it in passing. */
  says: { role: string; chunkId: string }[];
  /** Where the book first tells about it. */
  chunkId: string;
  /** The book only mentions it; found by Collect names. */
  mentioned?: true;
}

const NONE: NameEntry[] = [];

/**
 * GET /api/books/:id/names: the people, organizations, places, laws and works its chapters tell about.
 * The key starts with ['books', id], so a chapter that is written refreshes it with the book.
 */
export function useNames(bookId: string | undefined): NameEntry[] {
  const { data } = useQuery<{ available: boolean; entries: NameEntry[] }>({
    queryKey: ['books', bookId, 'names'],
    queryFn: () => apiClient(`/api/books/${bookId}/names`),
    enabled: Boolean(bookId),
    staleTime: 60 * 1000,
  });
  return data?.entries ?? NONE;
}

export interface NameCollection {
  running: boolean;
  /** Stop was chosen; the last request is still being answered. */
  stopping: boolean;
  done: number;
  total: number;
  minutesLeft: number | null;
  /** Capitalised phrases not looked at yet. Most are not names. */
  left: number;
  /** Whether names were collected before. */
  collected: boolean;
  error: string | null;
}

/** Collect names: the names a book only mentions, sorted by the language model in the background. */
export function useNameCollection(bookId: string | undefined, enabled: boolean) {
  const queryClient = useQueryClient();
  const queryKey = ['books', bookId, 'names', 'collect'];
  const url = `/api/books/${bookId}/names/collect`;
  const { data } = useQuery<NameCollection>({
    queryKey,
    queryFn: () => apiClient(url),
    enabled: Boolean(bookId) && enabled,
    staleTime: 60 * 1000,
    refetchInterval: (query) => (query.state.data?.running ? 3000 : false),
  });
  const send = useMutation({
    mutationFn: (method: 'POST' | 'DELETE') => apiClient<NameCollection>(url, { method }),
    onSuccess: (status) => queryClient.setQueryData(queryKey, status),
  });
  // The list grows as answers come in.
  const step = data ? `${bookId} ${data.running} ${data.done}` : '';
  const before = useRef(step);
  useEffect(() => {
    if (before.current.startsWith(`${bookId} `) && before.current !== step) {
      void queryClient.invalidateQueries({ queryKey: ['books', bookId, 'names'], exact: true });
    }
    before.current = step;
  }, [bookId, step, queryClient]);
  return { status: enabled ? data : undefined, start: () => send.mutate('POST'), stop: () => send.mutate('DELETE'), sending: send.isPending, failed: send.error };
}
