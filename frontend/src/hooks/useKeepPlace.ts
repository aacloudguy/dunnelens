import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';

/** What the Reader's column is made of, in reading order (ReaderView's blocks, LensEditor's rows). */
const PIECES = '.reader-title, [id^="sblk-"], .lens-editor li[data-index], .key-items > summary, .key-items li';

interface Place {
  el: HTMLElement;
  /** How far down the piece the top of the reading area is, 0 to 1; negative: pixels above it. */
  into: number;
}

function toolbarBottom(): number {
  return document.querySelector('.shell-band')?.getBoundingClientRect().bottom ?? 0;
}

/**
 * Keeps the same words at the top of the page while the column changes width. Call the
 * returned `hold()` before the change; the page is put back when `layoutKey` changes, and again on
 * every later change (a drag) until the next hold.
 */
export function useKeepPlace(columnRef: RefObject<HTMLElement>, layoutKey: string) {
  const place = useRef<Place | null>(null);

  const hold = useCallback(() => {
    place.current = null;
    // At the very top (title, chapter row) there is nothing to keep: the top stays the top.
    if (window.scrollY < 8) return;
    const top = toolbarBottom();
    for (const el of columnRef.current?.querySelectorAll<HTMLElement>(PIECES) ?? []) {
      const box = el.getBoundingClientRect();
      if (box.height === 0 || box.bottom <= top + 8) continue;
      place.current = { el, into: box.top < top ? (top - box.top) / box.height : box.top === top ? 0 : top - box.top };
      return;
    }
  }, [columnRef]);

  useLayoutEffect(() => {
    const p = place.current;
    if (!p || !p.el.isConnected) return;
    const box = p.el.getBoundingClientRect();
    const wantedTop = toolbarBottom() - (p.into > 0 ? p.into * box.height : p.into);
    window.scrollBy({ top: box.top - wantedTop, behavior: 'instant' });
  }, [layoutKey]);

  return hold;
}
