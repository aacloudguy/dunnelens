import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../api/client';
import type { SourceCoverage } from '../lib/compareSources';

/** Under the 'provenance' key, so whatever refreshes a chapter's links refreshes this too. */
export function useSourceCoverage(smartChapterId: string | null) {
  const { data, isError, isLoading } = useQuery<SourceCoverage>({
    queryKey: ['provenance', smartChapterId, 'coverage'],
    queryFn: () => apiClient<SourceCoverage>(`/api/smart-chapters/${smartChapterId}/source-coverage`),
    enabled: smartChapterId !== null,
    staleTime: 5 * 60 * 1000,
  });
  return { coverage: data ?? null, isError, isLoading };
}
