import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../api/client';

/** Where the reading models live (Settings → Models; docs/MODEL_FOLDER.md). */
export interface ModelFolderJob {
  state: 'idle' | 'moving' | 'done' | 'failed';
  target?: string | null;
  copied?: number;
  total?: number;
  error?: string | null;
}

export interface ModelFolder {
  dir: string;
  /** env: set by DUNNELENS_MODEL_DIR; saved: the user's choice; default: <data dir>/models. */
  source: 'env' | 'saved' | 'default';
  defaultDir: string;
  /** Only the desktop app's shell can change the folder, and not when DUNNELENS_MODEL_DIR is set. */
  canChoose: boolean;
  job: ModelFolderJob;
}

const KEY = ['modelFolder'];

export function useModelFolder() {
  return useQuery<ModelFolder, Error>({
    queryKey: KEY,
    queryFn: () => apiClient<ModelFolder>('/api/settings/model-folder'),
    // Poll while the models are being moved, for the progress bar.
    refetchInterval: (q) => (q.state.data?.job.state === 'moving' ? 1000 : false),
  });
}

/** Choose another folder (the shell shows a folder picker) or go back to the default; either moves the models. */
export function useChangeModelFolder() {
  const qc = useQueryClient();
  return useMutation<ModelFolder | { cancelled: true }, Error, 'choose' | 'default'>({
    mutationFn: (action) =>
      apiClient('/api/settings/model-folder', { method: 'POST', body: JSON.stringify({ action }) }),
    onSuccess: (data) => {
      if (!('cancelled' in data)) qc.setQueryData(KEY, data);
    },
  });
}

export function useRestartApp() {
  return useMutation<{ ok: boolean }, Error, void>({
    mutationFn: () => apiClient('/api/settings/restart', { method: 'POST', body: '{}' }),
  });
}
