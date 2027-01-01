/**
 * Research view: select original text, then "Add to Lens Reading" copies it into the Lens
 * chapter written from it, as a quotation linked to its paragraph (chunk 4a,
 * docs/LENS_EDITING_AND_ANNOTATIONS.md). Desktop only; the caller hides it in reader-only mode.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '../ui';
import { LensReading, Plus } from '@/components/ui/icons';
import { apiClient } from '../../api/client';
import { formulaPageText } from '../../lib/formulaPageText';

interface Picked {
  chapterId: string;
  blockId: string;
  text: string;
  rect: DOMRect;
}

interface Props {
  containerRef: RefObject<HTMLElement>;
  bookId: string;
}

/**
 * The selected words as the page has them: typeset formulas (roadmap 5c) are derived, so each
 * one the selection touches is taken whole, as the page's text. A quotation is always the original.
 */
function selectedPageText(range: Range, sel: Selection): string {
  return formulaPageText(range) ?? sel.toString();
}

/** The selection, if it lies inside one block of the container. */
function readSelection(container: HTMLElement): Picked | { error: string } | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return null;
  const blockOf = (n: Node | null) => (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>('[data-block-id]') ?? null;
  const start = blockOf(range.startContainer);
  const end = blockOf(range.endContainer);
  const text = selectedPageText(range, sel).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (!start || !end) return null;
  if (start !== end) return { error: 'Select text within one paragraph to add it.' };
  const chapterId = start.closest<HTMLElement>('[data-chapter-id]')?.dataset.chapterId;
  if (!chapterId) return null;
  return { chapterId, blockId: start.dataset.blockId as string, text, rect: range.getBoundingClientRect() };
}

export function AddToLensPopover({ containerRef, bookId }: Props) {
  const [picked, setPicked] = useState<Picked | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [state, setState] = useState<{ busy: boolean; done?: string; error?: string }>({ busy: false });
  const popRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onUp = () => {
      // After the browser has finished updating the selection.
      requestAnimationFrame(() => {
        const r = readSelection(el);
        if (!r) return;
        setState({ busy: false });
        if ('error' in r) {
          setPicked(null);
          setHint(r.error);
          return;
        }
        setHint(null);
        setPicked(r);
      });
    };
    el.addEventListener('mouseup', onUp);
    el.addEventListener('keyup', onUp);
    return () => {
      el.removeEventListener('mouseup', onUp);
      el.removeEventListener('keyup', onUp);
    };
  }, [containerRef]);

  // Close on Escape or a click elsewhere.
  useEffect(() => {
    if (!picked && !hint) return;
    const close = () => {
      setPicked(null);
      setHint(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    const onDown = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) close();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [picked, hint]);

  useLayoutEffect(() => {
    if (!picked) {
      setPos(null);
      return;
    }
    const w = popRef.current?.offsetWidth ?? 220;
    const h = popRef.current?.offsetHeight ?? 40;
    const left = Math.min(window.innerWidth - w - 8, Math.max(8, picked.rect.left + picked.rect.width / 2 - w / 2));
    const above = picked.rect.top - h - 8;
    setPos({ top: above > 8 ? above : picked.rect.bottom + 8, left });
  }, [picked, state]);

  const add = async () => {
    if (!picked) return;
    setState({ busy: true });
    try {
      const res = await apiClient<{ smartChapterId: string }>(`/api/books/${bookId}/quote-into-lens`, {
        method: 'POST',
        body: JSON.stringify({ sourceChapterId: picked.chapterId, blockId: picked.blockId, text: picked.text }),
      });
      queryClient.invalidateQueries({ queryKey: ['smart-chapters', res.smartChapterId] });
      queryClient.invalidateQueries({ queryKey: ['provenance', res.smartChapterId] });
      setState({ busy: false, done: res.smartChapterId });
    } catch (err) {
      setState({ busy: false, error: err instanceof Error ? err.message : 'The text could not be added.' });
    }
  };

  if (hint) {
    return (
      <div role="status" className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 px-3 py-2 rounded-lg bg-surface border border-line shadow text-caption text-ink">
        {hint}
      </div>
    );
  }
  if (!picked) return null;

  return (
    <div
      ref={popRef}
      role="dialog"
      aria-label="Add the selected text to the Lens Reading"
      className="fixed z-40 flex items-center gap-2 px-2 py-1.5 rounded-lg bg-surface border border-line shadow-lg max-w-sm"
      style={pos ? { top: pos.top, left: pos.left } : { visibility: 'hidden', top: 0, left: 0 }}
    >
      {state.done ? (
        <>
          <span className="text-caption text-ink">Added as a quotation.</span>
          <Button size="sm" variant="quiet" icon={LensReading} onClick={() => navigate(`/read/${bookId}/${state.done}`)}>
            Open the Lens chapter
          </Button>
        </>
      ) : state.error ? (
        <span role="alert" className="text-caption text-err">{state.error}</span>
      ) : (
        <Button size="sm" variant="quiet" icon={Plus} loading={state.busy} onMouseDown={(e) => e.preventDefault()} onClick={add}>
          Add to Lens Reading
        </Button>
      )}
    </div>
  );
}
