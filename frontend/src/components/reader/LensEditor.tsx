/**
 * Edit mode for a Lens chapter (chunk 4a, docs/LENS_EDITING_AND_ANNOTATIONS.md). Changes stay in
 * this draft until Save, which stores them in one step (one history entry). The server decides
 * each block's origin: text you change becomes "edited", text you write is "yours", and text
 * found verbatim in the original becomes "quoted" with a link to its paragraph.
 *
 * Moving a passage: drag it by its grip (pointer events, not HTML drag and drop, which the
 * desktop shell's file-drop handling blocks on Windows) to a gap, or onto the bin to delete it;
 * or Cut it (button or Cmd/Ctrl+X) and choose Paste here (or Cmd/Ctrl+V on a passage to paste
 * below it). A cut passage that is never pasted is deleted when you save; Put back undoes it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AiOriginal, CanonicalBlock as Block, BlockOrigin } from '../../types/domain';
import { CanonicalBlock, annotationUnits } from './CanonicalBlock';
import { useLensAnnotator } from './useLensAnnotator';
import { useAnnotations } from '../../hooks/useAnnotations';
import { highlightsByUnit } from '../../lib/annotationRanges';
import { Badge, Button, IconButton, Textarea } from '../ui';
import { ArrowDown, ArrowUp, Check, ClipboardPaste, Feather, GripVertical, Plus, Scissors, Trash2, Type, Undo2, X } from '@/components/ui/icons';
import { ApiError } from '../../api/client';
import { useSaveLensBlocks } from '../../hooks/useLensEdit';
import { ORIGIN_LABEL } from '../../lib/lensOrigin';
import { moveToGap } from '../../lib/lensBlocks';


type EditableBlock = Extract<Block, { type: 'paragraph' | 'heading' | 'quote' | 'code' | 'list' }>;

function isEditable(b: Block): b is EditableBlock {
  return b.type === 'paragraph' || b.type === 'heading' || b.type === 'quote' || b.type === 'code' || b.type === 'list';
}

/** The block as the text you edit. Lists are one item per line. */
function textOf(b: EditableBlock): string {
  if (b.type === 'list') {
    return b.items.map((it) => (typeof it === 'string' ? it : 'text' in it ? String(it.text ?? '') : '')).join('\n');
  }
  return b.text ?? '';
}

function withText(b: EditableBlock, text: string): EditableBlock {
  if (b.type === 'list') {
    return { ...b, items: text.split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean) };
  }
  return { ...b, text };
}

/** The first words of a block, to name it in messages. */
function shortName(b: Block): string {
  const t = isEditable(b) ? textOf(b) : b.type === 'table' ? 'table' : b.type;
  const words = t.replace(/\s+/g, ' ').trim();
  return words.length > 48 ? `${words.slice(0, 46).trimEnd()}…` : words || 'passage';
}

const isTyping = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable);

const newId = () => `lp-${Math.random().toString(16).slice(2, 10).padEnd(8, '0')}`;

interface LensEditorProps {
  smartChapterId: string;
  bookId: string;
  /** updated_at of the chapter the draft was made from (refuses a stale save). */
  baseVersion?: string;
  blocks: Block[];
  onDone: () => void;
}

export function LensEditor({ smartChapterId, bookId, baseVersion, blocks, onDone }: LensEditorProps) {
  const [draft, setDraft] = useState<Block[]>(() => blocks.map((b) => ({ ...b })));
  const [editing, setEditing] = useState<{ index: number; text: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  /** A cut passage waiting to be pasted, and where it was (for Put back). */
  const [clip, setClip] = useState<{ block: Block; from: number } | null>(null);
  /** A drag in progress: the block's index, the gap it would land in, or the bin. */
  const [drag, setDrag] = useState<{ from: number; gap: number | null; trash: boolean } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Why a selection could not be highlighted (shown in the editor bar until the next click). */
  const [hlNotice, setHlNotice] = useState<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const trashRef = useRef<HTMLDivElement>(null);
  const save = useSaveLensBlocks(bookId);

  // Highlights work in Edit too, on passages as last saved: a highlight is measured against the
  // saved text, so a passage changed in this draft (or new) can be highlighted after Save.
  const articleRef = useRef<HTMLElement>(null);
  const { annotations } = useAnnotations(bookId);
  const savedById = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of blocks) if (b.id) m.set(b.id, JSON.stringify(b));
    return m;
  }, [blocks]);
  const isSaved = useCallback((b: Block) => Boolean(b.id && savedById.get(b.id) === JSON.stringify(b)), [savedById]);
  const units = useMemo(() => annotationUnits(draft.filter(isSaved)), [draft, isSaved]);
  const highlights = useMemo(() => highlightsByUnit(annotations, units, smartChapterId), [annotations, units, smartChapterId]);
  const annotator = useLensAnnotator({
    enabled: true,
    readerOnly: false,
    bookId,
    smartChapterId,
    units,
    annotations,
    articleRef,
    onUnhighlightable: () => {
      if (isTyping(document.activeElement)) return;
      const node = window.getSelection()?.anchorNode;
      const li = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>('li[data-index]');
      const b = li ? draft[Number(li.dataset.index)] : undefined;
      if (b && isEditable(b) && !isSaved(b)) setHlNotice('To highlight words in a passage you changed or added, save first.');
    },
  });
  /** Clicks on the editor's own controls and text boxes are never taken as highlight clicks. */
  const onArticleClickCapture = (e: React.MouseEvent) => {
    if ((e.target as Element).closest('button, a, textarea, input')) return;
    annotator.onArticleClickCapture(e);
  };
  const onArticleMouseUp = (e: React.MouseEvent) => {
    if (isTyping(e.target)) return;
    annotator.onSelectionEnd();
  };

  const update = (next: Block[]) => {
    setDraft(next);
    setDirty(true);
  };

  const commitEdit = () => {
    if (!editing) return;
    const b = draft[editing.index];
    if (b && isEditable(b) && textOf(b) !== editing.text) {
      const next = [...draft];
      next[editing.index] = withText(b, editing.text);
      update(next);
    }
    setEditing(null);
  };

  const insertAfter = (index: number, type: 'paragraph' | 'heading') => {
    commitEdit();
    const block: Block = type === 'heading' ? { id: newId(), type: 'heading', level: 3, text: '' } : { id: newId(), type: 'paragraph', text: '' };
    const next = [...draft];
    next.splice(index + 1, 0, block);
    update(next);
    setEditing({ index: index + 1, text: '' });
  };

  const move = (index: number, by: -1 | 1) => {
    commitEdit();
    const to = index + by;
    if (to < 0 || to >= draft.length) return;
    const next = [...draft];
    [next[index], next[to]] = [next[to], next[index]];
    update(next);
  };

  const remove = (index: number) => {
    commitEdit();
    update(draft.filter((_, i) => i !== index));
  };

  /** Undo my edit: DunneLens's words again (the server restores their sources on Save). */
  const putBack = (index: number) => {
    const b = draft[index];
    const ai = (b as { ai?: AiOriginal } | undefined)?.ai;
    if (!b || !ai?.block) return;
    commitEdit();
    const next = [...draft];
    next[index] = { ...(ai.block as unknown as Block), id: b.id, origin: 'ai' } as Block;
    update(next);
    setEditing(null);
  };

  const cut = (index: number) => {
    commitEdit();
    const block = draft[index];
    if (!block) return;
    update(draft.filter((_, i) => i !== index));
    setClip({ block, from: index });
    setNotice(clip ? 'The passage you cut before is deleted.' : null);
  };

  const pasteAt = (gap: number) => {
    if (!clip) return;
    commitEdit();
    const next = [...draft];
    next.splice(Math.min(Math.max(gap, 0), next.length), 0, clip.block);
    update(next);
    setClip(null);
    setNotice(null);
  };

  // ── Dragging by the grip ──────────────────────────────────────────────────
  /** Which gap (0..n) or the bin is under the pointer. */
  const dropTarget = useCallback((x: number, y: number): { gap: number | null; trash: boolean } => {
    const bin = trashRef.current?.getBoundingClientRect();
    if (bin && x >= bin.left && x <= bin.right && y >= bin.top && y <= bin.bottom) return { gap: null, trash: true };
    const items = listRef.current ? Array.from(listRef.current.querySelectorAll<HTMLLIElement>(':scope > li[data-index]')) : [];
    for (const li of items) {
      const r = li.getBoundingClientRect();
      if (y < r.top + r.height / 2) return { gap: Number(li.dataset.index), trash: false };
    }
    return { gap: items.length, trash: false };
  }, []);

  useEffect(() => {
    if (!drag) return;
    let raf = 0;
    let lastY = -1;
    const scroll = () => {
      // Scroll the page while the pointer is near the top or bottom edge.
      if (lastY >= 0) {
        const edge = 72;
        if (lastY < edge) window.scrollBy(0, -Math.ceil((edge - lastY) / 4));
        else if (lastY > window.innerHeight - edge) window.scrollBy(0, Math.ceil((lastY - (window.innerHeight - edge)) / 4));
      }
      raf = requestAnimationFrame(scroll);
    };
    raf = requestAnimationFrame(scroll);
    const onMove = (e: PointerEvent) => {
      lastY = e.clientY;
      const t = dropTarget(e.clientX, e.clientY);
      setDrag((d) => (d && (d.gap !== t.gap || d.trash !== t.trash) ? { ...d, ...t } : d));
    };
    const onUp = (e: PointerEvent) => {
      const t = dropTarget(e.clientX, e.clientY);
      setDrag(null);
      if (t.trash) {
        update(draft.filter((_, i) => i !== drag.from));
      } else if (t.gap != null) {
        const next = moveToGap(draft, drag.from, t.gap);
        if (next.some((b, i) => b !== draft[i])) update(next);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrag(null);
    };
    const onCancel = () => setDrag(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
    };
    // Only a new drag (from) restarts the listeners; gap and trash change during it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag?.from, draft]);

  const startDrag = (e: React.PointerEvent, index: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    commitEdit();
    setDrag({ from: index, gap: null, trash: false });
  };

  const onBlockKeyDown = (e: React.KeyboardEvent, index: number) => {
    if (isTyping(e.target) || !(e.metaKey || e.ctrlKey)) return;
    const key = e.key.toLowerCase();
    if (key === 'x') { e.preventDefault(); cut(index); }
    if (key === 'v' && clip) { e.preventDefault(); pasteAt(index + 1); }
  };

  const showGap = (gap: number) => drag != null && drag.gap === gap && gap !== drag.from && gap !== drag.from + 1;
  const pasteHere = (gap: number) => (
    <li key={`paste-${gap}`} className="list-none">
      <Button variant="outline" size="sm" icon={ClipboardPaste} onClick={() => pasteAt(gap)}>
        Paste here
      </Button>
    </li>
  );
  const dropLine = (gap: number) => (
    <li key={`drop-${gap}`} aria-hidden="true" className="list-none h-1 rounded-full bg-accent my-1" />
  );

  const onSave = async () => {
    let blocksToSave = draft;
    if (editing) {
      const b = draft[editing.index];
      if (b && isEditable(b)) {
        blocksToSave = [...draft];
        blocksToSave[editing.index] = withText(b, editing.text);
      }
      setEditing(null);
    }
    try {
      await save.mutateAsync({ smartChapterId, baseVersion, blocks: blocksToSave });
      onDone();
    } catch {
      // shown below
    }
  };

  const stale = save.error instanceof ApiError && (save.error.data as { code?: string } | undefined)?.code === 'stale';

  return (
    <div className="lens-editor" aria-label="Edit this chapter">
      <div className="lens-editor-bar sticky top-[var(--shell-toolbar-h,0px)] z-10 flex flex-wrap items-center gap-2 py-2 mb-4 bg-paper border-b border-line">
        {drag ? (
          <div
            ref={trashRef}
            className={`mr-auto flex items-center gap-2 rounded-lg border-2 border-dashed px-3 py-1.5 text-caption ${
              drag.trash ? 'border-err bg-err/10 text-ink' : 'border-line text-ink-muted'
            }`}
          >
            <Trash2 aria-hidden="true" className="w-4 h-4" />
            {drag.trash ? 'Let go to delete this passage' : 'Drop here to delete, or between passages to move'}
          </div>
        ) : clip ? (
          <div role="status" className="mr-auto flex flex-wrap items-center gap-2 text-caption text-ink">
            <Scissors aria-hidden="true" className="w-4 h-4 text-ink-muted" />
            <span>
              Cut “{shortName(clip.block)}”. Choose Paste here where it should go; if you save without pasting it, it is deleted.
              {notice ? ` ${notice}` : ''}
            </span>
            <Button variant="quiet" size="sm" onClick={() => pasteAt(clip.from)}>Put back</Button>
          </div>
        ) : hlNotice ? (
          <p role="status" className="text-caption text-ink mr-auto">{hlNotice}</p>
        ) : (
          <p className="text-caption text-ink-muted mr-auto">
            Editing. Click a passage to change it, or drag across its words to highlight them; drag a passage by its grip to move it, or onto the bin to delete it. Text you paste from the original is kept as a quotation with its source.
          </p>
        )}
        <Button variant="quiet" size="sm" icon={X} disabled={save.isPending} onClick={onDone}>
          {dirty ? 'Discard changes' : 'Done'}
        </Button>
        <Button variant="main" size="sm" icon={Check} loading={save.isPending} disabled={!dirty && !editing} onClick={onSave}>
          Save
        </Button>
      </div>

      {save.isError && (
        <div role="alert" className="mb-4 p-2.5 rounded-lg bg-err/10 border border-err/30 text-ink text-caption">
          {stale
            ? 'This chapter changed since you started editing (it may have been compressed again). Discard your changes and edit it again.'
            : save.error?.message || 'Your changes could not be saved. Try again.'}
        </div>
      )}

      {draft.length === 0 && (
        <Button variant="outline" size="sm" icon={Plus} onClick={() => insertAfter(-1, 'paragraph')}>
          Add a paragraph
        </Button>
      )}

      <article
        ref={articleRef}
        onMouseUp={onArticleMouseUp}
        onMouseDown={() => setHlNotice(null)}
        onClickCapture={onArticleClickCapture}
        className="prose prose-reader"
        data-mode="edit"
        aria-label="Lens Reading, editing"
      >
      <ol ref={listRef} className={`not-prose space-y-2 list-none p-0 m-0${drag ? ' select-none cursor-grabbing' : ''}`}>
        {clip && pasteHere(0)}
        {showGap(0) && dropLine(0)}
        {draft.map((block, i) => {
          const origin = (block as { origin?: BlockOrigin }).origin;
          const isOpen = editing?.index === i;
          return [
            <li
              key={block.id ?? i}
              data-index={i}
              onKeyDown={(e) => onBlockKeyDown(e, i)}
              className={`lens-edit-block group rounded border ${isOpen ? 'border-accent' : 'border-transparent hover:border-line'} p-2${drag?.from === i ? ' opacity-40' : ''}`}
            >
              <div className="flex items-start gap-2">
                <IconButton
                  size="sm"
                  icon={GripVertical}
                  label="Drag to move this passage, or onto the bin to delete it"
                  className="touch-none cursor-grab opacity-60 group-hover:opacity-100"
                  onPointerDown={(e) => startDrag(e, i)}
                  tabIndex={-1}
                />
                <div className="flex-1 min-w-0">
                  {isOpen && isEditable(block) ? (
                    <Textarea
                      autoFocus
                      aria-label={block.type === 'heading' ? 'Heading text' : 'Passage text'}
                      rows={block.type === 'heading' ? 1 : Math.min(14, Math.max(3, Math.ceil(editing.text.length / 80)))}
                      value={editing.text}
                      onChange={(e) => setEditing({ index: i, text: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') setEditing(null);
                        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) commitEdit();
                      }}
                      placeholder={block.type === 'heading' ? 'Heading' : 'Write here, or paste text from the original'}
                    />
                  ) : (
                    <div
                      role={isEditable(block) ? 'button' : undefined}
                      tabIndex={isEditable(block) ? 0 : undefined}
                      className={isEditable(block) ? 'cursor-text' : ''}
                      onClick={() => {
                        if (!isEditable(block)) return;
                        // A drag across the words selects them (to highlight); only a click opens.
                        const sel = window.getSelection();
                        if (sel && !sel.isCollapsed) return;
                        commitEdit();
                        setEditing({ index: i, text: textOf(block) });
                      }}
                      onKeyDown={(e) => {
                        if (isEditable(block) && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          commitEdit();
                          setEditing({ index: i, text: textOf(block) });
                        }
                      }}
                    >
                      <CanonicalBlock block={block} unitKey={isSaved(block) ? block.id : undefined} highlights={highlights} />
                    </div>
                  )}
                  {origin && origin !== 'ai' && (
                    <span className="mt-1 not-prose font-ui inline-flex flex-wrap items-center gap-1">
                      <Badge tone="neutral" icon={null}>{ORIGIN_LABEL[origin]}</Badge>
                      {origin === 'edited' && (block as { ai?: AiOriginal }).ai && (
                        <Button variant="quiet" size="sm" icon={Undo2} onClick={() => putBack(i)}>
                          Undo my edit
                        </Button>
                      )}
                    </span>
                  )}
                  {!isEditable(block) && (
                    <p className="not-prose font-ui text-caption text-ink-muted mt-1">This kind of passage can be moved or deleted, not edited.</p>
                  )}
                </div>
                <div className="flex flex-col gap-0.5 opacity-60 group-hover:opacity-100 focus-within:opacity-100">
                  <IconButton size="sm" icon={ArrowUp} label="Move up" disabled={i === 0} onClick={() => move(i, -1)} />
                  <IconButton size="sm" icon={ArrowDown} label="Move down" disabled={i === draft.length - 1} onClick={() => move(i, 1)} />
                  <IconButton size="sm" icon={Scissors} label="Cut this passage, to paste it elsewhere (Cmd+X or Ctrl+X)" onClick={() => cut(i)} />
                  <IconButton size="sm" icon={Trash2} label="Delete this passage" onClick={() => remove(i)} />
                </div>
              </div>
              <div className="flex gap-1 mt-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
                <Button variant="quiet" size="sm" icon={Plus} onClick={() => insertAfter(i, 'paragraph')}>Paragraph below</Button>
                <Button variant="quiet" size="sm" icon={Type} onClick={() => insertAfter(i, 'heading')}>Heading below</Button>
                {isOpen && (
                  <Button variant="quiet" size="sm" icon={Feather} onClick={commitEdit}>Done with this passage</Button>
                )}
              </div>
            </li>,
            clip ? pasteHere(i + 1) : null,
            showGap(i + 1) ? dropLine(i + 1) : null,
          ];
        })}
      </ol>
      </article>
      {annotator.popover}
    </div>
  );
}
