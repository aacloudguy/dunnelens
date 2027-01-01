import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../api/client';
import type { NotLetIn, TurnHold } from '../lib/modelActivity';

export interface OpenRouterSettings {
  apiKey: string;
  model: string;
  timeoutMs?: number;
}

export interface LocalSettings {
  preset: string; // 'ollama' | 'lmstudio' | 'custom'
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs?: number;
}

export interface TtsSettings {
  enabled: boolean;
  defaultVoice: string;
  defaultSpeed: number;
  autoScroll: boolean;
  cacheMaxMB: number;
  keepLoaded: boolean;
}

/** How long the search and attribution models stay loaded when idle (Help: model-memory). */
export type UnloadAfter = 'auto' | '2' | '10' | '30' | 'never';

export interface ModelsSettings {
  unloadAfter: UnloadAfter;
}

/** Turns on shared computers through DunneTurnstile (Help: sharing-computers). */
export interface TurnstileSettings {
  enabled: boolean;
  minutes: number;
  /** Its address on the language model's computer; empty: port 7790 there. */
  modelUrl: string;
  /** This computer was added to the DunneTurnstile at tokenUrl with a code. The token itself is never sent to the page. */
  tokenSet?: boolean;
  tokenUrl?: string;
  /** A token from before DunneTurnstile 0.2 was removed: say why a code is asked for. */
  addAgain?: boolean;
}

export interface TurnStatus {
  service: string | null;
  place: string;
  found: 'present' | 'absent' | 'needs_token' | null;
  /** With `needs_token`: why the service does not let DunneLens in. */
  why: NotLetIn | null;
  /** With `absent`: DunneTurnstile is there, but said that it can never grant what DunneLens asks for. */
  refusal?: string | null;
  state: 'idle' | 'active' | 'waiting' | 'paused' | 'needs_token';
  hold: TurnHold | null;
}

export interface TurnsStatus {
  model: TurnStatus & { used: boolean; here: boolean };
  reading: TurnStatus;
}

export interface Settings {
  version: number;
  updatedAt: string;
  aiProvider: 'openrouter' | 'local' | 'ollama';
  /** True once the user has saved a language-model connection (or an OpenRouter key exists). Read-only. */
  aiConfigured?: boolean;
  openrouter: OpenRouterSettings;
  local: LocalSettings;
  importMaxSizeMB: number;
  parallelBookSynthesis?: boolean;
  /** Find ruled tables in PDFs on import (default on; docs/MATHS_AND_TABLES.md). */
  pdfTableDetection?: boolean;
  /** Read formulas in PDFs as a layer beside the text (default off; docs/MATHS_AND_TABLES.md). */
  pdfMathExtraction?: boolean;
  /** Copied original text goes near its source in the Lens Reading, else at the end (default on). */
  placeQuotesNearSource?: boolean;
  /** Match the sentences of older chapters for Compare while nothing else runs (default on). */
  matchSentencesInBackground?: boolean;
  tts?: TtsSettings;
  models?: ModelsSettings;
  turnstile?: TurnstileSettings;
  openrouterApiKey?: string;
  localBaseUrl?: string;
}

export interface UpdateSettingsPayload {
  aiProvider?: string;
  openrouter?: Partial<OpenRouterSettings>;
  local?: Partial<LocalSettings>;
  importMaxSizeMB?: number;
  parallelBookSynthesis?: boolean;
  /** Find ruled tables in PDFs on import (default on; docs/MATHS_AND_TABLES.md). */
  pdfTableDetection?: boolean;
  /** Read formulas in PDFs as a layer beside the text (default off; docs/MATHS_AND_TABLES.md). */
  pdfMathExtraction?: boolean;
  /** Copied original text goes near its source in the Lens Reading, else at the end (default on). */
  placeQuotesNearSource?: boolean;
  /** Match the sentences of older chapters for Compare while nothing else runs (default on). */
  matchSentencesInBackground?: boolean;
  tts?: Partial<TtsSettings>;
  models?: Partial<ModelsSettings>;
  /** `token: ''` removes this computer from the other one's DunneTurnstile here; a token is never entered. */
  turnstile?: Partial<Pick<TurnstileSettings, 'enabled' | 'minutes' | 'modelUrl'>> & { token?: '' };
}

export interface ModelMemoryEntry {
  state: string | null;
  /** Median of this machine's recent loads; null before the first load. */
  typicalLoadSeconds: number | null;
  loadCount: number;
  /** Idle seconds before unload now in force; null means never unloaded. */
  idleTtlSec: number | null;
}

export interface ModelMemoryStatus {
  sidecar: 'up' | 'unavailable';
  models: { embed?: ModelMemoryEntry | null; reranker?: ModelMemoryEntry | null };
}

/** Measured load times on this machine, for the "Unload search models after" setting. */
export function useModelMemory() {
  return useQuery<ModelMemoryStatus, Error>({
    queryKey: ['modelMemory'],
    queryFn: () => apiClient<ModelMemoryStatus>('/api/settings/model-memory'),
    staleTime: 15_000,
  });
}

/** Which shared computers DunneTurnstile runs on, asked again while the page is open. */
export function useTurns() {
  return useQuery<TurnsStatus, Error>({
    queryKey: ['turns'],
    queryFn: () => apiClient<TurnsStatus>('/api/ai/turns?check=1'),
    refetchInterval: 5000,
  });
}

/** Goes on after the owner of a shared computer stopped DunneLens there. */
export function useResumeTurns() {
  const queryClient = useQueryClient();
  return useMutation<TurnsStatus, Error, void>({
    mutationFn: () => apiClient<TurnsStatus>('/api/ai/turns/resume', { method: 'POST' }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['turns'] });
      void queryClient.invalidateQueries({ queryKey: ['model-activity'] });
    },
  });
}

/** Adds this computer to the language model's computer with a 12-digit code from there. A refusal's words are the error's message. */
export function usePairTurns() {
  const queryClient = useQueryClient();
  return useMutation<TurnsStatus, Error, string>({
    mutationFn: (code) => apiClient<TurnsStatus>('/api/ai/turns/pair', { method: 'POST', body: JSON.stringify({ code }) }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      void queryClient.invalidateQueries({ queryKey: ['turns'] });
      void queryClient.invalidateQueries({ queryKey: ['model-activity'] });
    },
  });
}

export interface TestConnectionPayload {
  provider?: string;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

export interface TestConnectionResult {
  success: boolean;
  latencyMs: number;
  message: string;
  modelFound?: boolean;
  modelsCount?: number;
}

export function useSettings() {
  const queryClient = useQueryClient();

  const query = useQuery<Settings, Error>({
    queryKey: ['settings'],
    queryFn: async () => {
      return apiClient<Settings>('/api/settings');
    },
  });

  const updateMutation = useMutation<Settings, Error, UpdateSettingsPayload>({
    mutationFn: async (payload: UpdateSettingsPayload) => {
      const res = await apiClient<{ success: boolean; settings: Settings }>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      return res.settings || (res as unknown as Settings);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      queryClient.invalidateQueries({ queryKey: ['clientConfig'] });
    },
  });

  const resetMutation = useMutation<Settings, Error, void>({
    mutationFn: async () => {
      const res = await apiClient<{ success: boolean; settings: Settings }>('/api/settings/reset', {
        method: 'POST',
      });
      return res.settings || (res as unknown as Settings);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      queryClient.invalidateQueries({ queryKey: ['clientConfig'] });
    },
  });

  const testConnectionMutation = useMutation<TestConnectionResult, Error, TestConnectionPayload>({
    mutationFn: async (payload: TestConnectionPayload) => {
      return apiClient<TestConnectionResult>('/api/settings/test-connection', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
  });

  const clearTtsCacheMutation = useMutation<{ cleared: boolean; freedBytes: number }, Error, void>({
    mutationFn: async () => {
      return apiClient<{ cleared: boolean; freedBytes: number }>('/api/tts/cache/clear', {
        method: 'POST',
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ttsStatus'] });
    },
  });

  return {
    settings: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    refetch: query.refetch,
    updateSettings: updateMutation,
    resetSettings: resetMutation,
    testConnection: testConnectionMutation,
    clearTtsCache: clearTtsCacheMutation,
  };
}

