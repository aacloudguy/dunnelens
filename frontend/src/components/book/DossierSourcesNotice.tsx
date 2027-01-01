import { useState } from 'react';
import { Dossier } from '@/components/ui/icons';
import { Button, Card } from '../ui';
import { Modal } from '../shared/Modal';
import { toast } from '../../store/useToastStore';
import { useImportQueueStore } from '../../store/useImportQueueStore';
import { isHasEditsError } from '../../hooks/useSmartChapters';
import {
  useApplyDossierSources,
  useDossierPendingSources,
  type DossierApplyMode,
} from '../../hooks/useDossierPendingSources';

function listTitles(titles: string[]): string {
  const quoted = titles.map((t) => `“${t}”`);
  if (quoted.length <= 1) return quoted.join('');
  if (quoted.length === 2) return `${quoted[0]} and ${quoted[1]}`;
  return `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}`;
}

/**
 * Sources added to a dossier after its Lens Reading was planned, with the two ways to bring
 * them in (services/lens/dossierLensService.js). Shown on the Book page of a dossier's Lens
 * Reading and on the dossier's page in Research; renders nothing when nothing is pending.
 */
export function DossierSourcesNotice({ bookId, enabled = true }: { bookId: string; enabled?: boolean }) {
  const { data } = useDossierPendingSources(bookId, enabled);
  const apply = useApplyDossierSources(bookId);
  const [confirmWhole, setConfirmWhole] = useState(false);
  const [replaceEdits, setReplaceEdits] = useState<string | null>(null);

  if (!data || !data.lensBookId || data.newChapterCount === 0) return null;

  const count = data.sources.length;
  const titles = listTitles(data.sources.map((s) => s.title));

  const run = async (mode: DossierApplyMode, confirmReplaceEdits = false) => {
    try {
      await apply.mutateAsync({ mode, confirmReplaceEdits });
      void useImportQueueStore.getState().fetchQueue();
      toast.success(
        mode === 'new'
          ? 'Adding chapters for the new sources. Progress is shown in the sidebar.'
          : 'Writing the whole Lens Reading again. Progress is shown in the sidebar.',
      );
    } catch (err) {
      if (isHasEditsError(err)) {
        setReplaceEdits((err as Error).message);
        return;
      }
      toast.error((err as Error)?.message || 'Could not add the new sources.');
    }
  };

  return (
    <>
      <Card as="aside" padding="md" aria-label="Sources not in the Lens Reading yet" className="flex flex-col gap-3">
        <p role="status" className="m-0 inline-flex items-start gap-2 text-ui-sm text-ink">
          {data.busy ? (
            <span className="ui-spinner mt-1 shrink-0" aria-hidden="true" />
          ) : (
            <Dossier className="w-5 h-5 mt-0.5 shrink-0 text-ink-muted" aria-hidden="true" />
          )}
          <span>
            {data.busy
              ? `This book is being worked on; progress is shown in the sidebar. Not in the Lens Reading yet: ${titles}.`
              : count === 1
                ? `A source added to this dossier isn’t in the Lens Reading yet: ${titles}.`
                : `${count} sources added to this dossier aren’t in the Lens Reading yet: ${titles}.`}
          </span>
        </p>
        {data.busy ? null : (
        <>
        <div className="flex flex-wrap gap-2">
          {data.tooShort ? null : (
            <Button
              variant="main"
              size="sm"
              loading={apply.isPending && apply.variables?.mode === 'new'}
              disabled={apply.isPending}
              onClick={() => void run('new')}
            >
              Add chapters for {count === 1 ? 'it' : 'them'}
            </Button>
          )}
          <Button variant="outline" size="sm" disabled={apply.isPending} onClick={() => setConfirmWhole(true)}>
            Re-make the whole reading…
          </Button>
        </div>
        <p className="m-0 text-caption text-ink-muted">
          {data.tooShort
            ? `${count === 1 ? 'It is' : 'They are'} too short to get chapters of ${count === 1 ? 'its' : 'their'} own. Re-make plans and writes every chapter again from all the sources, with ${count === 1 ? 'this one' : 'these'} included. You can also leave the reading as it is: the text stays in Research.`
            : 'Add chapters writes new chapters after the ones you have and changes nothing else. Re-make plans and writes every chapter again from all the sources.'}
        </p>
        </>
        )}
      </Card>

      <Modal
        open={confirmWhole}
        onClose={() => setConfirmWhole(false)}
        title="Re-make the whole Lens Reading?"
        description="Every chapter is planned and written again from all the dossier’s sources, so the new ones are woven in throughout."
        size="sm"
        footer={
          <>
            <Button variant="quiet" onClick={() => setConfirmWhole(false)}>Cancel</Button>
            <Button
              variant="main"
              onClick={() => {
                setConfirmWhole(false);
                void run('whole');
              }}
            >
              Re-make it
            </Button>
          </>
        }
      >
        <p className="text-caption text-ink-muted">
          This calls the language model for every chapter, so it takes about as long and costs about as much as
          the first time. To add the new sources without changing anything else, choose Add chapters instead.
        </p>
      </Modal>

      <Modal
        open={replaceEdits !== null}
        onClose={() => setReplaceEdits(null)}
        title="Replace your edits?"
        description={replaceEdits ?? undefined}
        size="sm"
        footer={
          <>
            <Button variant="quiet" onClick={() => setReplaceEdits(null)}>Keep my edits</Button>
            <Button
              variant="danger"
              onClick={() => {
                setReplaceEdits(null);
                void run('whole', true);
              }}
            >
              Replace my edits
            </Button>
          </>
        }
      >
        <p className="text-caption text-ink-muted">
          Your edited text is kept in each chapter&rsquo;s Earlier versions (Reader, More menu, Earlier versions), where you can restore it.
        </p>
      </Modal>
    </>
  );
}
