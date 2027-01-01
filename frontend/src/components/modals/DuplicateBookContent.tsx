import { Plus, RefreshCw } from '@/components/ui/icons';
import type { DuplicateBookDetails } from '@/store/useModalStore';
import { Button } from '../ui';

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "your 3 highlights (2 with notes) and your edits in 1 chapter", or null when nothing is lost. */
function describeLoss(details?: DuplicateBookDetails): string | null {
  if (!details) return null;
  const parts: string[] = [];
  if (details.highlights > 0) {
    let h = `your ${count(details.highlights, 'highlight', 'highlights')}`;
    if (details.notes > 0) {
      h += details.notes === details.highlights
        ? details.notes === 1 ? ' and its note' : ' and their notes'
        : ` (${details.notes} with ${details.notes === 1 ? 'a note' : 'notes'})`;
    }
    parts.push(h);
  }
  if (details.editedChapters > 0) {
    parts.push(`your edits in ${count(details.editedChapters, 'chapter', 'chapters')}`);
  }
  return parts.length ? parts.join(' and ') : null;
}

/**
 * Asked when an imported file is the same as a book already in the library
 * (same SHA-256). Replaces window.confirm, which blocks the whole window.
 * The old copy is removed only once the new one has imported; the dialog says
 * what goes with it (highlights, notes, edits) and which folder the new copy joins.
 */
export function DuplicateBookContent({
  existingTitle,
  details,
  answer,
}: {
  existingTitle?: string;
  details?: DuplicateBookDetails;
  answer: (replace: boolean) => void;
}) {
  if (details?.inDossier) {
    return <AlreadyInDossier existingTitle={existingTitle} answer={answer} />;
  }
  const loss = describeLoss(details);
  return (
    <div className="space-y-4">
      <p className="text-ui text-ink">
        {existingTitle ? (
          <>
            <strong>{existingTitle}</strong> is already in your library.
          </>
        ) : (
          'This book is already in your library.'
        )}
      </p>
      {loss && (
        <p className="text-ui text-ink" data-testid="duplicate-loss">
          Replacing it also deletes {loss}.
        </p>
      )}
      <p className="text-caption text-ink-muted">
        Replace imports this file again. When the new copy is ready, the old copy and its Lens
        Reading are deleted; if the import fails, the old copy stays.
        {details?.folderName && (
          <>
            {' '}The new copy goes in the folder <strong>{details.folderName}</strong>.
          </>
        )}
      </p>
      <div className="pt-2 flex flex-wrap justify-end gap-2 border-t border-line">
        <Button variant="quiet" onClick={() => answer(false)}>
          Cancel
        </Button>
        <Button variant="danger" icon={RefreshCw} onClick={() => answer(true)}>
          Replace
        </Button>
      </div>
    </div>
  );
}

/**
 * The file is one of the sources of a dossier that also holds others. Replace would delete the
 * whole dossier, so it is not offered: the choice is a separate book (nothing deleted) or Cancel.
 */
function AlreadyInDossier({ existingTitle, answer }: { existingTitle?: string; answer: (importAnyway: boolean) => void }) {
  return (
    <div className="space-y-4" data-testid="duplicate-in-dossier">
      <p className="text-ui text-ink">
        This file is already a source in{' '}
        {existingTitle ? <strong>{existingTitle}</strong> : 'a dossier in your library'}, together with
        other sources.
      </p>
      <p className="text-caption text-ink-muted">
        Import as its own book makes a separate book from this file. The dossier and its Lens
        Reading stay as they are; nothing is deleted.
      </p>
      <div className="pt-2 flex flex-wrap justify-end gap-2 border-t border-line">
        <Button variant="quiet" onClick={() => answer(false)}>
          Cancel
        </Button>
        <Button variant="main" icon={Plus} onClick={() => answer(true)}>
          Import as its own book
        </Button>
      </div>
    </div>
  );
}
