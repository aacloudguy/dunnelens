/**
 * The book's highlights and notes beside the Lens Reading (chunk 4b,
 * docs/LENS_EDITING_AND_ANNOTATIONS.md): this chapter's or the whole book's, in reading order;
 * choose one to go to it. Highlights whose words are gone (an edit or a new compression replaced
 * them) are kept in their own section, to read, copy or delete. Read-only on the iPad, iPhone
 * and Android reader.
 */
import { useMemo, useState } from 'react';
import { Clipboard, Trash2, X } from '@/components/ui/icons';
import { Button, IconButton, Segmented } from '../ui';
import type { Annotation } from '../../lib/annotationRanges';
import { TitleText } from '../shared/TitleText';
import { COLOUR_NAME, FONT_NAME } from './SelectionPopover';

interface ChapterInfo {
  id: string;
  title: string;
}

interface NotesPanelProps {
  annotations: Annotation[];
  chapters: ChapterInfo[];
  currentChapterId: string | null;
  readOnly: boolean;
  onJump: (a: Annotation) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

function excerpt(a: Annotation): string {
  const q = a.quote.replace(/\s*\n\s*/g, ' … ').trim();
  return q.length > 280 ? `${q.slice(0, 280).trimEnd()}…` : q;
}

export function NotesPanel({ annotations, chapters, currentChapterId, readOnly, onJump, onDelete, onClose }: NotesPanelProps) {
  const [scope, setScope] = useState<'chapter' | 'book'>('chapter');
  const [copied, setCopied] = useState<string | null>(null);
  const titleOf = useMemo(() => new Map(chapters.map((c) => [c.id, c.title])), [chapters]);
  const inScope = annotations.filter((a) => scope === 'book' || a.smartChapterId === currentChapterId);
  const placed = inScope.filter((a) => a.status !== 'orphaned');
  const orphans = inScope.filter((a) => a.status === 'orphaned');

  const copy = async (a: Annotation) => {
    try {
      await navigator.clipboard.writeText(a.note ? `${a.quote}\n\n${a.note}` : a.quote);
      setCopied(a.id);
      window.setTimeout(() => setCopied((c) => (c === a.id ? null : c)), 1500);
    } catch {
      setCopied(null);
    }
  };

  return (
    <aside
      aria-label="Highlights and notes"
      className="fixed end-0 top-[var(--shell-toolbar-h,0px)] bottom-0 z-30 w-[22rem] max-w-full overflow-y-auto bg-surface border-s border-line shadow-lg p-4 font-ui space-y-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="m-0 text-ui font-semibold text-ink">Highlights and notes</h2>
        <IconButton icon={X} label="Close highlights and notes" size="sm" onClick={onClose} />
      </div>
      <Segmented
        label="Show"
        fullWidth
        value={scope}
        onChange={setScope}
        options={[
          { value: 'chapter', label: 'This chapter' },
          { value: 'book', label: 'Whole book' },
        ]}
      />

      {placed.length === 0 && orphans.length === 0 && (
        <p className="m-0 text-caption text-ink-muted">
          {readOnly
            ? 'No highlights here. Highlights and notes are made on the computer and come with the book.'
            : 'No highlights here yet. Select words in the Lens Reading to highlight them or add a note.'}
        </p>
      )}

      {placed.length > 0 && (
        <ul className="list-none m-0 p-0 space-y-2">
          {placed.map((a) => (
            <li key={a.id}>
              <button
                type="button"
                className="w-full text-start rounded-lg border border-line bg-panel hover:bg-subtle p-3 space-y-1"
                onClick={() => onJump(a)}
                aria-label={`Go to highlight: ${excerpt(a)}`}
              >
                {scope === 'book' && (
                  <span className="block text-caption text-ink-muted truncate"><TitleText title={titleOf.get(a.smartChapterId) ?? 'Chapter'} /></span>
                )}
                <span className={`block font-reading text-ui-sm text-ink leading-relaxed`}>
                  <mark className={`ann hl-${a.colour} ann-font-${a.font}`}>{excerpt(a)}</mark>
                </span>
                {a.note && <span className="block text-ui-sm text-ink whitespace-pre-wrap">{a.note}</span>}
                <span className="sr-only">
                  {COLOUR_NAME[a.colour]}, {FONT_NAME[a.font]}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {orphans.length > 0 && (
        <section aria-labelledby="ann-orphans" className="space-y-2">
          <h3 id="ann-orphans" className="m-0 text-ui-sm font-semibold text-ink">Couldn&rsquo;t find in the current text</h3>
          <p className="m-0 text-caption text-ink-muted">
            The words these were made on have changed (an edit or a new compression). They are kept here until you delete them.
          </p>
          <ul className="list-none m-0 p-0 space-y-2">
            {orphans.map((a) => (
              <li key={a.id} className="rounded-lg border border-dashed border-line-strong p-3 space-y-2">
                {scope === 'book' && (
                  <p className="m-0 text-caption text-ink-muted truncate"><TitleText title={titleOf.get(a.smartChapterId) ?? 'A chapter no longer in the book'} /></p>
                )}
                <p className="m-0 font-reading text-ui-sm text-ink leading-relaxed">{excerpt(a)}</p>
                {a.note && <p className="m-0 text-ui-sm text-ink whitespace-pre-wrap">{a.note}</p>}
                <div className="flex gap-2">
                  <Button variant="quiet" size="sm" icon={Clipboard} onClick={() => copy(a)}>
                    {copied === a.id ? 'Copied' : 'Copy'}
                  </Button>
                  {!readOnly && (
                    <Button variant="quiet" size="sm" icon={Trash2} onClick={() => onDelete(a.id)}>
                      Delete
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}
