/**
 * Highlight and note a passage of the Lens Reading (chunk 4b, docs/LENS_EDITING_AND_ANNOTATIONS.md).
 *
 * new   shown when text is selected: pick a colour to highlight (with the chosen typeface and
 *       how far to snap the selection), or Add note
 * edit  shown when a highlight is clicked: change its colour or typeface, write its note, change
 *       its words, delete it
 * reselect  "Change words": the highlight's words are selected; the reader widens or narrows the
 *       selection (Shift-click, Shift+arrows, or a new selection) and chooses Use these words
 * view  the iPad, iPhone and Android reader: the note, read-only
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, ReadAloud, StickyNote, TextSelect, Trash2, X } from '@/components/ui/icons';
import { Button, IconButton, Segmented, Textarea } from '../ui';
import { HL_COLOURS, HL_FONTS, type Annotation, type HlColour, type HlFont, type SnapMode } from '../../lib/annotationRanges';

export const COLOUR_NAME: Record<HlColour, string> = {
  yellow: 'Yellow',
  green: 'Green',
  blue: 'Blue',
  pink: 'Pink',
  purple: 'Purple',
};

export const FONT_NAME: Record<HlFont, string> = {
  reading: 'Reading',
  italic: 'Italic',
  sans: 'Sans serif',
  display: 'Display',
  mono: 'Monospace',
};

const SNAP_OPTIONS: ReadonlyArray<{ value: SnapMode; label: string }> = [
  { value: 'exact', label: 'Exact' },
  { value: 'words', label: 'Words' },
  { value: 'sentence', label: 'Sentence' },
  { value: 'paragraph', label: 'Paragraph' },
];

const FONT_OPTIONS = HL_FONTS.map((f) => ({
  value: f,
  label: <span className={`ann-font-${f}`} aria-hidden="true">Aa</span>,
  ariaLabel: FONT_NAME[f],
}));

export interface AnnotatePrefs {
  colour: HlColour;
  font: HlFont;
  snap: SnapMode;
}

const PREFS_KEY = 'dl.annotate';

export function loadAnnotatePrefs(): AnnotatePrefs {
  const fallback: AnnotatePrefs = { colour: 'yellow', font: 'reading', snap: 'words' };
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return {
      colour: HL_COLOURS.includes(raw.colour) ? raw.colour : fallback.colour,
      font: HL_FONTS.includes(raw.font) ? raw.font : fallback.font,
      snap: SNAP_OPTIONS.some((o) => o.value === raw.snap) ? raw.snap : fallback.snap,
    };
  } catch {
    return fallback;
  }
}

export function saveAnnotatePrefs(p: AnnotatePrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    // Private mode or full storage: the choice lasts for this session only.
  }
}

interface SwatchesProps {
  value?: HlColour;
  disabled?: boolean;
  onPick: (c: HlColour) => void;
  verb: string;
}

function Swatches({ value, disabled, onPick, verb }: SwatchesProps) {
  return (
    <div className="flex items-center gap-2" role="group" aria-label="Highlight colour">
      {HL_COLOURS.map((c) => (
        <button
          key={c}
          type="button"
          className={`ann-swatch hl-${c}`}
          aria-label={`${verb} ${COLOUR_NAME[c].toLowerCase()}`}
          aria-pressed={value === undefined ? undefined : value === c}
          title={COLOUR_NAME[c]}
          disabled={disabled}
          onClick={() => onPick(c)}
        />
      ))}
    </div>
  );
}

export type PopoverState =
  | {
      mode: 'new';
      getRect: () => DOMRect | null;
      /** The sentences the selection touches; null when none can be read aloud. */
      sentences: [first: number, last: number] | null;
      /** The tablet and phone reader makes no highlights. */
      canHighlight: boolean;
    }
  | { mode: 'edit' | 'view' | 'reselect'; annotation: Annotation; focusNote?: boolean };

interface SelectionPopoverProps {
  state: PopoverState;
  prefs: AnnotatePrefs;
  onPrefs: (p: AnnotatePrefs) => void;
  busy?: boolean;
  error?: string | null;
  onCreate: (withNote: boolean, colour: HlColour) => void;
  onUpdate: (patch: { colour?: HlColour; font?: HlFont; note?: string }) => void;
  onDelete: () => void;
  onClose: () => void;
  /** Reads the selected sentences aloud; missing when read aloud is off. */
  onRead?: (first: number, last: number) => void;
  /** Starts "Change words" (edit mode). */
  onReselect?: () => void;
  /** "Use these words": the current selection becomes the highlight's words. */
  onApplyWords?: () => void;
  /** Leaves "Change words" without changing anything. */
  onCancelReselect?: () => void;
}

/** Where a highlight is on screen: its first mark. */
function annotationRect(id: string): DOMRect | null {
  const el = document.querySelector(`mark[data-ann-id="${CSS.escape(id)}"]`);
  return el ? el.getBoundingClientRect() : null;
}

export function SelectionPopover({ state, prefs, onPrefs, busy, error, onCreate, onUpdate, onDelete, onClose, onRead, onReselect, onApplyWords, onCancelReselect }: SelectionPopoverProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const [style, setStyle] = useState<React.CSSProperties>({ visibility: 'hidden' });
  const annotation = state.mode === 'new' ? null : state.annotation;
  const [note, setNote] = useState(annotation?.note ?? '');
  const [noteOpen, setNoteOpen] = useState(Boolean(annotation?.note) || (state.mode === 'edit' && state.focusNote));
  const annId = annotation?.id;

  useEffect(() => {
    setNote(annotation?.note ?? '');
    setNoteOpen(Boolean(annotation?.note) || (state.mode === 'edit' && Boolean(state.focusNote)));
    // Only when another highlight is shown, not when this one's data refreshes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [annId, state.mode]);

  useEffect(() => {
    if (noteOpen && state.mode === 'edit' && state.focusNote) noteRef.current?.focus();
  }, [noteOpen, state]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') (state.mode === 'reselect' && onCancelReselect ? onCancelReselect : onClose)();
    };
    const onDown = (e: MouseEvent) => {
      if (cardRef.current && !cardRef.current.contains(e.target as Node)) {
        // A click on another highlight or a new selection is handled by the Reader.
        if ((e.target as Element | null)?.closest?.('mark.ann, [data-ann-unit]')) return;
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [onClose, onCancelReselect, state.mode]);

  useLayoutEffect(() => {
    const place = () => {
      const rect = state.mode === 'new' ? state.getRect() : annotationRect(state.annotation.id);
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        setStyle({ visibility: 'hidden' });
        return;
      }
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const width = Math.min(22 * rem, window.innerWidth - 2 * rem);
      const height = cardRef.current?.offsetHeight ?? 12 * rem;
      const left = Math.max(rem, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - rem));
      const below = rect.bottom + rem / 2;
      const top = below + height > window.innerHeight && rect.top > height + rem ? rect.top - height - rem / 2 : below;
      setStyle({ position: 'fixed', top, left, width, zIndex: 50 });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [state, noteOpen]);

  const title = state.mode === 'reselect' ? 'Change the words' : state.mode === 'edit' ? 'Your highlight' : state.mode === 'new' && !state.canHighlight ? 'Selected text' : 'Highlight';
  const selected = state.mode === 'new' ? state.sentences : null;

  return (
    <div
      ref={cardRef}
      role="dialog"
      data-selection-card={state.mode === 'new' ? '' : undefined}
      aria-label={title}
      style={style}
      className="bg-surface border border-line-strong shadow-lg rounded-xl p-3 text-start font-ui space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="m-0 text-ui-sm font-semibold text-ink">{title}</p>
        <IconButton icon={X} label="Close" size="sm" onClick={onClose} />
      </div>

      {state.mode === 'view' && (
        <p className="m-0 text-ui-sm text-ink whitespace-pre-wrap">
          {state.annotation.note || <span className="text-ink-muted">No note on this highlight.</span>}
        </p>
      )}

      {state.mode === 'new' && state.canHighlight && (
        <>
          <Swatches verb="Highlight" disabled={busy} onPick={(c) => { onPrefs({ ...prefs, colour: c }); onCreate(false, c); }} />
          <div className="space-y-1">
            <p className="m-0 text-caption text-ink-muted">Typeface</p>
            <Segmented label="Typeface" value={prefs.font} options={FONT_OPTIONS} onChange={(f) => onPrefs({ ...prefs, font: f })} />
          </div>
          <div className="space-y-1">
            <p className="m-0 text-caption text-ink-muted">Highlight whole</p>
            <Segmented label="Highlight whole" fullWidth className="ann-seg" value={prefs.snap} options={SNAP_OPTIONS} onChange={(s) => onPrefs({ ...prefs, snap: s })} />
          </div>
          <Button variant="outline" size="sm" icon={StickyNote} disabled={busy} onClick={() => onCreate(true, prefs.colour)}>
            Add note
          </Button>
        </>
      )}

      {onRead && selected && (
        <div className={state.mode === 'new' && state.canHighlight ? 'pt-2 border-t border-line' : undefined}>
          <Button variant="outline" size="sm" icon={ReadAloud} title="Reads the sentences you selected, then stops" onClick={() => onRead(selected[0], selected[1])}>
            Read aloud
          </Button>
        </div>
      )}

      {state.mode === 'edit' && (
        <>
          <Swatches verb="Make it" value={state.annotation.colour} disabled={busy} onPick={(c) => onUpdate({ colour: c })} />
          <div className="space-y-1">
            <p className="m-0 text-caption text-ink-muted">Typeface</p>
            <Segmented label="Typeface" value={state.annotation.font} options={FONT_OPTIONS} onChange={(f) => onUpdate({ font: f })} />
          </div>
          {noteOpen ? (
            <div className="space-y-2">
              <label className="block text-caption text-ink-muted" htmlFor="ann-note">Note</label>
              <Textarea
                id="ann-note"
                ref={noteRef}
                rows={4}
                value={note}
                maxLength={10000}
                onChange={(e) => setNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) onUpdate({ note });
                }}
              />
              <Button variant="main" size="sm" disabled={busy || note === state.annotation.note} onClick={() => onUpdate({ note })}>
                Save note
              </Button>
            </div>
          ) : (
            <Button variant="outline" size="sm" icon={StickyNote} onClick={() => setNoteOpen(true)}>
              Add note
            </Button>
          )}
          <div className="pt-2 border-t border-line flex flex-wrap gap-1">
            {onReselect && (
              <Button variant="quiet" size="sm" icon={TextSelect} disabled={busy} onClick={onReselect}>
                Change words
              </Button>
            )}
            <Button variant="quiet" size="sm" icon={Trash2} disabled={busy} onClick={onDelete}>
              Delete highlight
            </Button>
          </div>
        </>
      )}

      {state.mode === 'reselect' && (
        <>
          <p className="m-0 text-ui-sm text-ink">
            Its words are selected. Widen or narrow the selection (Shift-click where it should end, or
            Shift and the arrow keys), or select other words, then choose Use these words. The colour,
            typeface and note stay.
          </p>
          <div className="space-y-1">
            <p className="m-0 text-caption text-ink-muted">Highlight whole</p>
            <Segmented label="Highlight whole" fullWidth className="ann-seg" value={prefs.snap} options={SNAP_OPTIONS} onChange={(s) => onPrefs({ ...prefs, snap: s })} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="main" size="sm" icon={Check} disabled={busy} onClick={onApplyWords}>
              Use these words
            </Button>
            <Button variant="quiet" size="sm" onClick={onCancelReselect}>
              Cancel
            </Button>
          </div>
        </>
      )}

      {error && <p role="alert" className="m-0 text-caption text-err">{error}</p>}
    </div>
  );
}
