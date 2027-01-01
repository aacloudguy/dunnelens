import { Link } from 'react-router-dom';
import { HardDrive } from '@/components/ui/icons';
import { Badge, Button } from '../ui';
import { SettingRow, SettingsSection } from './SettingsSection';
import { useChangeModelFolder, useModelFolder, useRestartApp, type ModelFolder } from '../../hooks/useModelFolder';

const gb = (bytes = 0) => `${(bytes / 1e9).toFixed(1)} GB`;

type ChangeMutation = ReturnType<typeof useChangeModelFolder>;
type RestartMutation = ReturnType<typeof useRestartApp>;

/**
 * A model folder change under way: progress while the models move, then Restart now; or why it
 * failed. Shared by Settings → Models and the start page's model step.
 */
export function ModelFolderJobStatus({ folder, change, restart }: { folder?: ModelFolder; change: ChangeMutation; restart: RestartMutation }) {
  const job = folder?.job;
  const moving = job?.state === 'moving';
  const done = job?.state === 'done';
  const pct = job?.total ? Math.min(100, Math.round(((job.copied ?? 0) / job.total) * 100)) : 0;
  return (
    <>
      {moving && (
        <div className="space-y-1.5" aria-live="polite">
          <div className="flex justify-between text-ui-sm">
            <span className="font-bold">Moving the models, {pct}% done</span>
            <span className="text-ink-muted">
              {gb(job?.copied)} of {gb(job?.total)}
            </span>
          </div>
          <div className="start-meter" role="progressbar" aria-label="Moving the models" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <span style={{ width: `${pct}%` }} />
          </div>
          <p className="text-caption text-ink-muted">Keep DunneLens open until this finishes.</p>
        </div>
      )}

      {done && (
        <div className="flex flex-wrap items-center gap-3" role="status">
          <p className="text-ui-sm text-ink flex-1 min-w-[15rem]">
            {job?.total ? 'The models are now in ' : 'DunneLens will keep the models in '}
            <span className="font-mono break-all">{job?.target}</span>.{' '}
            {job?.total ? 'Restart DunneLens to use them.' : 'Restart DunneLens to use that folder.'}
          </p>
          <Button variant="main" onClick={() => restart.mutate()} disabled={restart.isPending || restart.isSuccess}>
            {restart.isPending || restart.isSuccess ? 'Restarting…' : 'Restart now'}
          </Button>
        </div>
      )}

      {job?.state === 'failed' && (
        <Badge tone="err" role="alert" className="whitespace-normal">
          The models could not be moved: {job.error}. Nothing was deleted; DunneLens still uses the folder above.
        </Badge>
      )}
      {change.error && (
        <Badge tone="err" role="alert" className="whitespace-normal">
          {change.error.message}
        </Badge>
      )}
      {restart.error && (
        <Badge tone="err" role="alert" className="whitespace-normal">
          Could not restart: {restart.error.message}. Quit DunneLens and open it again.
        </Badge>
      )}
    </>
  );
}

function sourceText(f: ModelFolder): string {
  if (f.source === 'env') return 'Set by a developer setting when DunneLens started, so it cannot be changed here.';
  if (f.source === 'saved') return 'The folder you chose.';
  return 'The default folder, on the same disk as your library.';
}

/**
 * Settings → Models: where the reading models (about 5 GB) live. Choosing a folder moves the
 * models already downloaded; DunneLens uses the new folder after a restart. The shell does the
 * work (src-tauri/src/model_folder.rs), so this acts at once, through the shell.
 */
export function ModelFolderSection() {
  const { data: folder, error } = useModelFolder();
  const change = useChangeModelFolder();
  const restart = useRestartApp();
  const busy = change.isPending || folder?.job.state === 'moving' || folder?.job.state === 'done';

  return (
    <SettingsSection
      id="models"
      icon={HardDrive}
      title="Models"
      description="Changes here take effect when DunneLens restarts."
    >
      <SettingRow
        label="Model folder"
        labelId="model-folder-label"
        description="The reading models take about 5 GB. To keep them off a full disk, choose a folder on another disk; DunneLens moves the models already downloaded."
        below={
          <div className="space-y-3 max-w-2xl">
            {folder ? (
              <p className="text-caption text-ink-muted">
                <span className="font-mono text-ink break-all" aria-labelledby="model-folder-label">
                  {folder.dir}
                </span>
                <br />
                {sourceText(folder)}
                {!folder.canChoose && folder.source !== 'env'
                  ? ' Only the DunneLens app can change it.'
                  : ''}
              </p>
            ) : error ? (
              <p className="text-caption text-ink-muted">Could not read the model folder: {error.message}</p>
            ) : null}

            <ModelFolderJobStatus folder={folder} change={change} restart={restart} />

            <p className="text-caption">
              <Link to="/help?topic=model-folder" className="underline font-semibold">
                About the model folder
              </Link>
            </p>
          </div>
        }
      >
        {folder?.canChoose && (
          <>
            {folder.source === 'saved' && (
              <Button variant="quiet" onClick={() => change.mutate('default')} disabled={busy}>
                Use default
              </Button>
            )}
            <Button variant="outline" onClick={() => change.mutate('choose')} disabled={busy}>
              {change.isPending ? 'Waiting for a folder…' : 'Choose…'}
            </Button>
          </>
        )}
      </SettingRow>
    </SettingsSection>
  );
}
