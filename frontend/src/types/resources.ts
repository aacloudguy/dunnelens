export type ModelStatus = 'installed' | 'missing' | 'downloading' | 'verifying' | 'error' | 'canceled';

export interface ModelResource {
  id: string;
  name: string;
  description: string;
  version: string;
  format: 'hf-files' | 'deprecated' | string;
  status: ModelStatus;
  sizeBytes: number;
  bytesDownloaded: number;
  progress: number;
  speedBps: number;
  etaSeconds: number;
  error: string | null;
  required: boolean;
  lockedSha256: string | null;
  /** Pinned Hugging Face commit the files come from. */
  revision?: string | null;
  /** Kept in the manifest for compatibility but no longer installable (e.g. PaddleOCR). */
  deprecated?: boolean;
  installable?: boolean;
}

export interface ResourceStatusResponse {
  allInstalled: boolean;
  isOffline: boolean;
  freeDiskSpaceBytes: number;
  requiredDiskSpaceBytes: number;
  totalSizeBytes: number;
  totalDownloadedBytes: number;
  overallProgress: number;
  /** Bytes still to fetch in the running download (from its progress events; not sent by /status). */
  downloadRemainingBytes?: number;
  models: ModelResource[];
}

export interface ProgressEventPayload {
  modelId: string;
  status: ModelStatus;
  bytesDownloaded: number;
  totalBytes: number;
  progress: number;
  speedBps: number;
  etaSeconds: number;
  overallBytesDownloaded?: number;
  overallTotalBytes?: number;
  overallProgress?: number;
}

