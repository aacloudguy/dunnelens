import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { apiClient } from '../api/client';
import { isReaderOnly } from '../lib/shell';
import { describeModelActivity, type ModelActivitySnapshot, type ModelActivityText } from '../lib/modelActivity';

/** A request without an answer is dropped after this, so one stuck request cannot freeze the indicator. */
const GIVE_UP_MS = 8000;
/** While the backend does not answer, the last known state stays this long: a busy moment must not hide a call. */
const KEEP_MS = 30_000;

async function fetchActivity(): Promise<ModelActivitySnapshot> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GIVE_UP_MS);
  try {
    return await apiClient<ModelActivitySnapshot>('/api/ai/activity', { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Why work waits on a shared computer ("Waiting for a turn on studio, 2nd in line"); null when it does not. */
export function useTurnHold(): string | null {
  const { data } = useQuery<ModelActivitySnapshot, Error>({ queryKey: ['model-activity'], queryFn: fetchActivity, enabled: !isReaderOnly(), refetchInterval: 3000, staleTime: 0, retry: false });
  return data?.holds?.[0]?.text ?? null;
}

/** What the language model is doing, asked every 3 s. The backend lists an ended call for 8 s, so none is missed. */
export function useModelActivity(): ModelActivityText | null {
  const { data, dataUpdatedAt, isError } = useQuery<ModelActivitySnapshot, Error>({
    queryKey: ['model-activity'],
    queryFn: fetchActivity,
    refetchInterval: 3000,
    refetchOnWindowFocus: true,
    staleTime: 0,
    retry: false,
  });
  const active = Boolean(data?.call) || isError; // on an error, to notice when the last state is too old
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  if (!data || (isError && now - dataUpdatedAt > KEEP_MS)) return null;
  return describeModelActivity(data, now);
}
