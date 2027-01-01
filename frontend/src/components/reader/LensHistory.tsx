/**
 * A Lens chapter's earlier versions (chunk 4a, docs/LENS_EDITING_AND_ANNOTATIONS.md). A version is
 * saved before every edit, restore and re-synthesis of an edited chapter. Restoring saves the
 * current state first, so a restore can itself be undone.
 */
import { Modal } from '../shared/Modal';
import { Badge, Button } from '../ui';
import { RotateCw } from '@/components/ui/icons';
import { useLensVersions, useRestoreLensVersion, type LensVersion } from '../../hooks/useLensEdit';

const REASON: Record<LensVersion['reason'], string> = {
  edit: 'Before your edit',
  restore: 'Before a restore',
  resynthesis: 'Before compressing again',
  replan: 'Before a new chapter plan',
};

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

interface LensHistoryProps {
  open: boolean;
  onClose: () => void;
  smartChapterId: string;
  bookId: string;
  onRestored: () => void;
}

export function LensHistory({ open, onClose, smartChapterId, bookId, onRestored }: LensHistoryProps) {
  const { data: versions, isLoading, isError } = useLensVersions(smartChapterId, open);
  const restore = useRestoreLensVersion(bookId);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="History of this chapter"
      description="A version is kept before every change. Restoring one keeps the current text here too, so you can go back."
      size="md"
    >
      {isLoading && <p className="text-caption text-ink-muted">Loading…</p>}
      {isError && <p role="alert" className="text-caption text-err">The history could not be loaded.</p>}
      {versions && versions.length === 0 && (
        <p className="text-caption text-ink-muted">No earlier versions yet. One is kept the first time you edit this chapter.</p>
      )}
      {restore.isError && (
        <p role="alert" className="mb-2 text-caption text-err">{restore.error?.message || 'That version could not be restored.'}</p>
      )}
      {versions && versions.length > 0 && (
        <ul className="divide-y divide-line list-none p-0 m-0">
          {versions.map((v) => (
            <li key={v.id} className="flex items-center gap-3 py-2">
              <div className="flex-1 min-w-0">
                <p className="text-ui-sm text-ink">{REASON[v.reason] ?? 'Saved'}</p>
                <p className="text-caption text-ink-muted">
                  {when(v.created_at)} · {v.words.toLocaleString()} words
                </p>
              </div>
              <Badge tone={v.kind === 'ai' ? 'info' : 'neutral'} icon={null}>
                {v.kind === 'ai' ? 'As written by DunneLens' : 'With your edits'}
              </Badge>
              <Button
                variant="outline"
                size="sm"
                icon={RotateCw}
                loading={restore.isPending && restore.variables?.versionId === v.id}
                disabled={restore.isPending}
                onClick={async () => {
                  try {
                    await restore.mutateAsync({ smartChapterId, versionId: v.id });
                    onRestored();
                  } catch {
                    // shown above
                  }
                }}
              >
                Restore
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
