import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../api/client';
import { isReaderOnly } from '../lib/shell';

type LinkState = 'ready' | 'running' | 'none' | 'failed';

/** The first request can take over a minute: the models may have to load. */
const ASK_AGAIN_MS = 2000;

/**
 * Has the sentence links of a chapter made when it lacks them (docs/SENTENCE_LINKS.md), and
 * fetches its provenance again once they are there. A tablet or phone has no models to do it.
 */
export function useSentenceLinks(smartChapterId: string | null, isLacking: boolean) {
  const queryClient = useQueryClient();
  const ask = (id: string, retry: boolean) =>
    apiClient<{ state: LinkState }>(`/api/smart-chapters/${id}/sentence-links`, { method: 'POST', body: JSON.stringify({ retry }) });
  const { data, isError } = useQuery({
    queryKey: ['sentence-links', smartChapterId],
    queryFn: () => ask(smartChapterId as string, false),
    enabled: smartChapterId !== null && isLacking && !isReaderOnly(),
    refetchInterval: (q) => (q.state.data?.state === 'running' ? ASK_AGAIN_MS : false),
    staleTime: 0,
    gcTime: 0,
  });
  const state = isLacking ? data?.state ?? null : null;
  useEffect(() => {
    if (state === 'ready') void queryClient.invalidateQueries({ queryKey: ['provenance', smartChapterId] });
  }, [state, smartChapterId, queryClient]);

  return {
    isSearching: state === 'running',
    hasFailed: isLacking && (isError || state === 'failed'),
    retry: async () => {
      if (!smartChapterId) return;
      await ask(smartChapterId, true).catch(() => null); // the next question says how it went
      await queryClient.invalidateQueries({ queryKey: ['sentence-links', smartChapterId] });
    },
  };
}
