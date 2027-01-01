import { AlertTriangle, Download, HardDrive, RefreshCw, WifiOff } from '@/components/ui/icons';
import { useResourceStore } from '../../store/useResourceStore';
import type { ModelResource } from '../../types/resources';
import { Badge, Button } from '../ui';
import { ModelFolderJobStatus } from '../settings/ModelFolderSection';
import { useChangeModelFolder, useModelFolder, useRestartApp } from '../../hooks/useModelFolder';

/** Decimal units, as Finder shows them (the models are 4.9 GB there, "about 5 GB" in the docs). */
export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const k = 1000;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(i > 1 ? 1 : 0)} ${sizes[i]}`;
}

function formatEta(seconds: number): string {
  if (!seconds || seconds <= 0 || !isFinite(seconds)) return 'unknown';
  if (seconds < 60) return `${Math.round(seconds)} s`;
  return `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`;
}

function ModelStatus({ model }: { model: ModelResource }) {
  switch (model.status) {
    case 'installed':
      return <Badge tone="ok">Installed</Badge>;
    case 'downloading':
      return <Badge tone="info" icon={Download}>{model.progress.toFixed(0)}%</Badge>;
    case 'verifying':
      return <Badge tone="info">Checking</Badge>;
    case 'error':
      return <Badge tone="err" title={model.error || 'Download failed'}>Failed</Badge>;
    case 'canceled':
      return <Badge tone="warn">Stopped</Badge>;
    default:
      return <Badge>Needed</Badge>;
  }
}

/** Start page step 1: the local models (BGE-M3, reranker, Kokoro, OCR). Every state says why in words. */
export function StepModels() {
  const { status, isLoading, isDownloading, error, diskSpaceError, fetchStatus, startDownload, cancelDownload, clearError } = useResourceStore();
  const models: ModelResource[] = (status?.models || []).filter((m) => !m.deprecated);
  const isOffline = status?.isOffline ?? false;
  const freeDisk = status?.freeDiskSpaceBytes || 0;
  const requiredDisk = status?.requiredDiskSpaceBytes || 4500000000;
  const lowDisk = freeDisk > 0 && freeDisk < requiredDisk;
  const totalSize = status?.totalSizeBytes || 0;
  const overall = status?.overallProgress || 0;
  const active = models.find((m) => m.status === 'downloading');
  // The time left is for the whole download, beside the overall percentage, not for the
  // file in progress (that read "about 1 s left" at 45% done).
  const speedBps = active?.speedBps || 0;
  const remainingBytes = status?.downloadRemainingBytes ?? 0;
  const etaSeconds = speedBps > 0 ? remainingBytes / speedBps : 0;
  const hasErrors = models.some((m) => m.status === 'error');
  // A model folder change waits for a restart: downloading now would fill the old folder.
  const folderJob = useModelFolder().data?.job.state;
  const folderPending = folderJob === 'moving' || folderJob === 'done';

  return (
    <div className="space-y-4">
      <p className="text-ui-sm text-ink-muted">
        DunneLens finds, compares and reads aloud on this computer, with models it downloads once and checks against
        pinned hashes. After that it works offline.
      </p>

      {isOffline && (
        <div role="alert" className="start-note" data-tone="warn">
          <WifiOff aria-hidden="true" />
          <div>
            <p className="font-bold">No internet connection</p>
            <p>The one-time download needs a connection. Connect, then check again.</p>
          </div>
          <Button size="sm" icon={RefreshCw} onClick={() => { clearError(); fetchStatus(); }}>Check again</Button>
        </div>
      )}
      {(lowDisk || diskSpaceError) && (
        <div role="alert" className="start-note" data-tone="err">
          <HardDrive aria-hidden="true" />
          <div>
            <p className="font-bold">Not enough disk space</p>
            <p>
              The models need {formatBytes(diskSpaceError?.requiredBytes || requiredDisk)}; this disk has{' '}
              {formatBytes(diskSpaceError?.availableBytes || freeDisk)} free.
            </p>
          </div>
        </div>
      )}
      {error && !diskSpaceError && (
        <div role="alert" className="start-note" data-tone="err">
          <AlertTriangle aria-hidden="true" />
          <div>
            <p className="font-bold">The download stopped</p>
            <p>{error}</p>
          </div>
          <Button size="sm" variant="quiet" onClick={clearError}>Dismiss</Button>
        </div>
      )}

      {isDownloading && (
        <div className="space-y-2" aria-live="polite">
          <div className="flex justify-between text-ui-sm">
            <span className="font-bold">Downloading, {overall.toFixed(0)}% done</span>
            <span className="text-ink-muted">
              {speedBps > 0 && `${formatBytes(speedBps)}/s`}
              {speedBps > 0 && etaSeconds >= 1 && `, about ${formatEta(etaSeconds)} left`}
            </span>
          </div>
          <div className="start-meter" role="progressbar" aria-label="Model download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(overall)}>
            <span style={{ width: `${Math.min(100, Math.max(0, overall))}%` }} />
          </div>
        </div>
      )}

      <ul className="start-models">
        {models.map((m) => (
          <li key={m.id}>
            <span className="min-w-0">
              <span className="block font-bold truncate">{m.name}</span>
              <span className="block text-caption text-ink-muted truncate">{m.description}</span>
            </span>
            <span className="text-caption text-ink-muted tabular-nums">{formatBytes(m.sizeBytes)}</span>
            <ModelStatus model={m} />
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap items-center gap-3">
        {status?.allInstalled && !isDownloading ? (
          <p className="text-ui-sm font-bold text-ok">All models are installed and their hashes check out.</p>
        ) : isDownloading ? (
          <Button variant="danger" onClick={() => cancelDownload()}>Stop the download</Button>
        ) : (
          <Button
            variant="main"
            icon={hasErrors ? RefreshCw : Download}
            loading={isLoading}
            disabled={isOffline || lowDisk || folderPending}
            onClick={() => startDownload()}
          >
            {isLoading ? 'Checking…' : hasErrors ? 'Try the download again' : `Download the models${totalSize ? ` (${formatBytes(totalSize)})` : ''}`}
          </Button>
        )}
        <span className="text-caption text-ink-muted">{formatBytes(freeDisk)} free on this disk</span>
      </div>

      {!status?.allInstalled && !isDownloading && <ModelFolderChoice />}
    </div>
  );
}

/**
 * Before the first download: keep the models on another disk (docs/MODEL_FOLDER.md). Settings
 * cannot be reached until the models are installed, and on a nearly full disk they should never
 * land here first. Choosing a folder restarts DunneLens, which then finds models already in that
 * folder or downloads into it.
 */
function ModelFolderChoice() {
  const { data: folder } = useModelFolder();
  const change = useChangeModelFolder();
  const restart = useRestartApp();
  if (!folder?.canChoose) return null;
  const busy = change.isPending || folder.job.state === 'moving' || folder.job.state === 'done';
  return (
    <div className="space-y-3 border-t border-line pt-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-ui-sm text-ink-muted flex-1 min-w-[15rem]">
          The models go in <span className="font-mono text-ink break-all">{folder.dir}</span>. To keep them on another
          disk, choose a folder first.
        </p>
        <Button variant="outline" icon={HardDrive} onClick={() => change.mutate('choose')} disabled={busy}>
          {change.isPending ? 'Waiting for a folder…' : 'Choose a folder…'}
        </Button>
      </div>
      <ModelFolderJobStatus folder={folder} change={change} restart={restart} />
    </div>
  );
}
