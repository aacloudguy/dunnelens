import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../api/client';

/** One fact, with the Lens sentences it comes from: a block, and the sentence or list item in it (null: a table). */
export interface DistilledFact {
  topic: string;
  text: string;
  from: { block: string; k: number | null }[];
}

export interface DistilledChapter {
  smart_chapter_id: string;
  /** 'stale': the Lens Reading has changed since. 'short': nothing to distill. 'unwritten': no Lens Reading yet. */
  state: 'none' | 'ready' | 'stale' | 'short' | 'unwritten';
  /** Being made, or waiting for its turn in the book's run. */
  running: boolean;
  error: string | null;
  distilled: { items: DistilledFact[]; words: number; lens_words: number } | null;
}

export interface DistilledBook {
  running: boolean;
  /** Stop was chosen; the current chapter is still being answered. */
  stopping: boolean;
  done: number;
  total: number;
  minutesLeft: number | null;
  /** Chapters with a distilled version that is up to date, and with an old one. */
  ready: number;
  stale: number;
  /** Chapters without one, and with an old one. */
  left: number;
  short: number;
  /** Chapters whose answer could not be read. */
  failed: number;
  error: string | null;
}

const ASK_AGAIN_MS = 2000;
const bookKey = (bookId: string | undefined) => ['books', bookId, 'distilled'];

/**
 * GET /api/smart-chapters/:id/distilled, and making it. The key starts with the chapter's own, so an
 * edit, a restore or compressing again asks whether the distilled version is still up to date.
 */
export function useDistilledChapter(bookId: string, chapterId: string | null) {
  const queryClient = useQueryClient();
  const keyOf = (id: string | null) => ['smart-chapters', id, 'distilled'];
  const { data, isError, refetch } = useQuery<DistilledChapter>({
    queryKey: keyOf(chapterId),
    queryFn: () => apiClient(`/api/smart-chapters/${chapterId}/distilled`),
    enabled: chapterId !== null,
    staleTime: 0,
    refetchInterval: (query) => (query.state.data?.running ? ASK_AGAIN_MS : false),
  });
  const make = useMutation({
    mutationFn: (id: string) => apiClient<DistilledChapter>(`/api/smart-chapters/${id}/distilled`, { method: 'POST' }),
    onSuccess: (chapter, id) => queryClient.setQueryData(keyOf(id), chapter),
  });
  const stop = useMutation({
    mutationFn: () => apiClient<DistilledBook>(`/api/books/${bookId}/distilled/stop`, { method: 'POST' }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keyOf(chapterId) }),
  });
  const isForThis = make.variables === chapterId;
  return {
    chapter: data,
    isError,
    retry: () => void refetch(),
    make: () => chapterId && make.mutate(chapterId),
    stop: () => stop.mutate(),
    isSending: (make.isPending && isForThis) || stop.isPending,
    failed: isForThis ? make.error : null,
  };
}

/** The book page's card: how many chapters have a distilled version, and making the rest. */
export function useDistilledBook(bookId: string | undefined, enabled: boolean) {
  const queryClient = useQueryClient();
  const queryKey = bookKey(bookId);
  const url = `/api/books/${bookId}/distilled`;
  const { data } = useQuery<DistilledBook>({
    queryKey,
    queryFn: () => apiClient(url),
    enabled: Boolean(bookId) && enabled,
    staleTime: 0,
    refetchInterval: (query) => (query.state.data?.running ? ASK_AGAIN_MS : false),
  });
  const send = useMutation({
    mutationFn: (what: 'start' | 'stop') => apiClient<DistilledBook>(what === 'start' ? url : `${url}/stop`, { method: 'POST' }),
    onSuccess: (status) => queryClient.setQueryData(queryKey, status),
  });
  return { status: enabled ? data : undefined, start: () => send.mutate('start'), stop: () => send.mutate('stop'), sending: send.isPending, failed: send.error };
}
