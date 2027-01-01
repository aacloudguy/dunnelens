/**
 * The original text of a whole book, word for word, as one continuous text. Shown by the Research
 * viewer and by the Reader's Compare pane (components/reader/ComparePane).
 *
 * Only the pieces near the view are on the page (lib/originalPieces); the others are empty boxes
 * of their measured, or guessed, height. When a guess above the view turns out wrong, the scroll
 * position is put right in the same frame, so the words being read never move.
 */
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { NoTextNotice, OriginalPieceText, blocksOf } from './OriginalText';
import { AddToLensPopover } from './AddToLensPopover';
import { copyFormulaPageText } from '../../lib/formulaPageText';
import { cutPieces, guessHeight, pieceAt, rangeFor, topsOf, type PieceRange } from '../../lib/originalPieces';
import { validOverlay } from '../../lib/mathOverlay';
import { rangeInUnit, type UnitModel } from '../../lib/annotationRanges';
import { annotationUnits } from '../reader/CanonicalBlock';
import type { Box, SentencePlace } from '../../lib/compareSentences';
import type { Chapter } from '../../types/domain';

export interface OriginalPlace {
  /** Null: the start of the book. */
  chapterId: string | null;
  /** The first of these is shown; without any, the start of the chapter. */
  blockIds: string[];
  /** Goes to this sentence of the first of them. */
  sentence?: SentencePlace;
}

/** Positions are heights in the scrolled text, as `scrollTop` counts them. */
export interface OriginalBookHandle {
  goTo: (place: OriginalPlace) => void;
  /** Follow: to a scroll position, with the chapter to name as the one on show. */
  scrollTo: (top: number, chapterId: string) => void;
  /** Where a block is, or about where while it is not on the page. */
  boxOf: (blockId: string, chapterId: string) => { top: number; bottom: number } | null;
  /** The same for one sentence of it. */
  sentenceBox: (place: SentencePlace) => Box | null;
  /** The words of a sentence; null while they are not on the page. */
  sentenceRange: (place: SentencePlace) => Range | null;
  /** The chapter on show. */
  chapter: () => string | null;
}

export interface OriginalBookProps {
  /** Every part of the book, in order, with its text. Keep it stable. */
  chapters: Chapter[];
  /** Set where original text can be copied into the Lens Reading (desktop). */
  bookId?: string;
  highlight: { chapterId: string | null; blockIds: string[]; sentence?: SentencePlace } | null;
  /** Compare: per chapter, blocks the Lens chapter does not link to (lib/compareSources marksIn). */
  marks?: ReadonlyMap<string, ReadonlyMap<string, boolean>>;
  /** The element that scrolls the text; the page around it never moves. */
  scrollerRef: RefObject<HTMLElement>;
  reducedMotion: boolean;
  /** Typeset the formulas read from a PDF (roadmap 5c). */
  typesetFormulas: boolean;
  /** Told whether the book has any such formulas, so the page can offer the switch. */
  onHasFormulas: (has: boolean) => void;
  onChapter: (chapterId: string) => void;
  /** Heights changed, so positions got from boxOf have too. */
  onMoved?: () => void;
  titleLevel: 2 | 3;
}

/** Pixels kept free above a passage gone to. */
const LABEL_ROOM = 40;

/** How far down the view the text is that names the chapter on show. */
const READING_LINE = 1 / 3;

const NONE: string[] = [];

function isAtEnd(scroller: HTMLElement): boolean {
  return scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
}

/** The words at the top of the view, and where the view was then. */
interface Anchor {
  el: HTMLElement;
  piece: number;
  /** From the top of the view; when `share` is set, that much of the element is above it. */
  offset: number;
  share: number | null;
  at: number;
  /** The view was at the end of the book: it stays there. */
  isEnd: boolean;
}

export const OriginalBook = forwardRef<OriginalBookHandle, OriginalBookProps>(function OriginalBook(
  { chapters, bookId, highlight, marks, scrollerRef, reducedMotion, typesetFormulas, onHasFormulas, onChapter, onMoved, titleLevel }, ref,
) {
  const texts = useMemo(() => chapters.map((c) => ({ id: c.id, blocks: blocksOf(c) })), [chapters]);
  const pieces = useMemo(() => cutPieces(texts), [texts]);
  const pieceOf = useMemo(() => {
    const map = new Map<string, number>();
    pieces.forEach((p, i) => {
      for (let b = p.from; b < p.to; b += 1) {
        const id = texts[p.chapter].blocks[b].id;
        if (id) map.set(`${p.chapterId}\n${id}`, i);
      }
    });
    return map;
  }, [pieces, texts]);

  useEffect(() => {
    onHasFormulas(texts.some((t) => t.blocks.some((b) => (b.type === 'paragraph' || b.type === 'quote') && validOverlay(b.text, b.mathOverlay).length > 0)));
  }, [texts, onHasFormulas]);

  const listRef = useRef<HTMLElement>(null);
  const [range, setRange] = useState<PieceRange>({ first: 0, last: 0 });
  /** Pieces that stay on the page: a selection reaches into them, or focus is there. */
  const [kept, setKept] = useState<PieceRange | null>(null);

  // ── Heights ───────────────────────────────────────────────
  const sizes = useRef<{ pieces: typeof pieces; width: number; font: number; heights: number[]; tops: number[] } | null>(null);
  const measureAll = useCallback(() => {
    const width = listRef.current?.clientWidth || 600;
    const font = listRef.current ? parseFloat(getComputedStyle(listRef.current).fontSize) || 17 : 17;
    const heights = pieces.map((p) => guessHeight(texts[p.chapter].blocks, p, width, font));
    sizes.current = { pieces, width, font, heights, tops: topsOf(heights) };
    return sizes.current;
  }, [pieces, texts]);
  const known = () => (sizes.current?.pieces === pieces ? sizes.current : measureAll());

  const elementOf = (piece: number) => listRef.current?.children[piece] as HTMLElement | undefined;
  const blockIn = (piece: number, blockId: string) =>
    Array.from(elementOf(piece)?.querySelectorAll<HTMLElement>('[data-block-id]') ?? []).find((n) => n.dataset.blockId === blockId);
  /** Where the text starts in the scrolled content (Research has the book's title above it on a phone). */
  const startOfText = () => {
    const scroller = scrollerRef.current;
    return scroller && listRef.current ? listRef.current.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop : 0;
  };

  // ── What is on show ───────────────────────────────────────
  const anchor = useRef<Anchor | null>(null);
  const shown = useRef<string | null>(null);
  /** The chapter gone to is the one on show until the reader scrolls on, however short it is. */
  const pinned = useRef<{ chapterId: string; at: number } | null>(null);
  const goingTo = useRef<OriginalPlace | null>(null);
  /** The width or text size changed; the empty boxes get their new heights with the next render. */
  const isReflowing = useRef(false);
  const onChapterRef = useRef(onChapter);
  onChapterRef.current = onChapter;
  const onMovedRef = useRef(onMoved);
  onMovedRef.current = onMoved;

  const nameChapter = () => {
    const scroller = scrollerRef.current;
    if (!scroller || pieces.length === 0) return;
    const { tops } = known();
    if (pinned.current && Math.abs(scroller.scrollTop - pinned.current.at) > 8) pinned.current = null;
    const piece = isAtEnd(scroller) ? pieces.length - 1 : pieceAt(tops, scroller.scrollTop - startOfText() + scroller.clientHeight * READING_LINE);
    const id = pinned.current?.chapterId ?? pieces[piece].chapterId;
    if (id === shown.current) return;
    shown.current = id;
    onChapterRef.current(id);
  };

  /** Remembers the words at the top of the view. */
  const remember = () => {
    const scroller = scrollerRef.current;
    if (!scroller || pieces.length === 0 || isReflowing.current) return;
    const view = scroller.getBoundingClientRect().top;
    const piece = pieceAt(known().tops, scroller.scrollTop - startOfText());
    const box = elementOf(piece);
    if (!box) return;
    const el = Array.from(box.querySelectorAll<HTMLElement>('[data-block-id]')).find((n) => n.getBoundingClientRect().bottom > view) ?? box;
    const r = el.getBoundingClientRect();
    const offset = r.top - view;
    anchor.current = { el, piece, offset, share: offset < 0 && r.height > 0 ? -offset / r.height : null, at: scroller.scrollTop, isEnd: isAtEnd(scroller) };
  };

  /** After heights changed: the remembered words go back to where they were. */
  const restore = () => {
    const scroller = scrollerRef.current;
    const a = anchor.current;
    if (!scroller || !a) return;
    // (A text that got shorter has been moved to its new end by the browser already.)
    if (a.isEnd && (Math.abs(scroller.scrollTop - a.at) < 1 || isAtEnd(scroller))) {
      scroller.scrollTop = scroller.scrollHeight;
      if (pinned.current) pinned.current.at = scroller.scrollTop;
      return;
    }
    const el = a.el.isConnected ? a.el : elementOf(a.piece);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const offset = a.share !== null && el === a.el ? -a.share * r.height : a.offset;
    // The view may have been scrolled since, by the reader or by Follow: that stays.
    const by = r.top - scroller.getBoundingClientRect().top - (offset - (scroller.scrollTop - a.at));
    if (Math.abs(by) < 0.5) return;
    const from = scroller.scrollTop;
    scroller.scrollTop = from + by;
    if (pinned.current) pinned.current.at += scroller.scrollTop - from;
  };

  const lookAround = () => {
    const scroller = scrollerRef.current;
    if (!scroller || goingTo.current || isReflowing.current) return;
    const { tops } = known();
    const top = scroller.scrollTop - startOfText();
    setRange((now) => rangeFor(tops, top, scroller.clientHeight, now.last < pieces.length ? now : null));
    nameChapter();
  };

  /** Finishes goTo, once the piece is on the page. */
  const arrive = () => {
    const scroller = scrollerRef.current;
    const place = goingTo.current;
    if (!scroller || !place) return;
    const chapterId = place.chapterId ?? pieces[0]?.chapterId;
    goingTo.current = null;
    if (!chapterId) return;
    const view = scroller.getBoundingClientRect().top;
    let top: number | null = null;
    for (const id of place.blockIds) {
      const piece = pieceOf.get(`${chapterId}\n${id}`);
      const el = piece === undefined ? undefined : blockIn(piece, id);
      if (!el) continue;
      const box = ((place.sentence && sentenceRange(place.sentence)) ?? el).getBoundingClientRect();
      // Centred; a passage taller than the room starts just below the top, with its label in view.
      top = scroller.scrollTop + box.top - view - Math.max(LABEL_ROOM, (scroller.clientHeight - box.height) / 2);
      break;
    }
    if (top === null) {
      const first = pieces.findIndex((p) => p.chapterId === chapterId);
      const el = elementOf(first);
      if (!el) return;
      top = first === 0 ? 0 : scroller.scrollTop + el.getBoundingClientRect().top - view;
    }
    top = Math.min(Math.max(0, top), scroller.scrollHeight - scroller.clientHeight);
    const isNear = Math.abs(top - scroller.scrollTop) < scroller.clientHeight;
    pinned.current = { chapterId, at: top };
    if (isNear && !reducedMotion) {
      // nameChapter would drop the pin on the way there.
      travelling.current = top;
      scroller.scrollTo({ top, behavior: 'smooth' });
      if (Math.abs(top - scroller.scrollTop) < 1) travelling.current = null;
    } else {
      scroller.scrollTop = top;
    }
    if (shown.current !== chapterId) {
      shown.current = chapterId;
      onChapterRef.current(chapterId);
    }
    remember();
    if (travelling.current === null) lookAround();
  };
  /** Where a smooth scroll of our own is going. */
  const travelling = useRef<number | null>(null);

  const settle = () => {
    const list = listRef.current;
    // Squeezed to nothing: there is nothing to measure until it has room again.
    if (!list || pieces.length === 0 || list.clientWidth === 0) return;
    const size = known();
    let moved = isReflowing.current;
    if (Math.abs(list.clientWidth - size.width) >= 1 || parseFloat(getComputedStyle(list).fontSize) !== size.font) {
      // What was measured no longer holds.
      measureAll();
      isReflowing.current = true;
      setRange((now) => ({ ...now }));
      return;
    }
    if (isReflowing.current) {
      isReflowing.current = false;
      // The browser may have moved the view when the text changed height: that was not the reader.
      if (anchor.current && scrollerRef.current) anchor.current.at = scrollerRef.current.scrollTop;
    }
    const { heights } = known();
    for (const el of list.querySelectorAll<HTMLElement>(':scope > [data-on-page]')) {
      const i = Number(el.dataset.onPage);
      const h = el.getBoundingClientRect().height;
      if (Math.abs(h - heights[i]) < 0.5) continue;
      heights[i] = h;
      moved = true;
    }
    if (moved) sizes.current = { ...known(), tops: topsOf(heights) };
    if (goingTo.current) arrive();
    else if (moved && travelling.current === null) restore();
    if (!moved) return;
    remember();
    lookAround();
    onMovedRef.current?.();
  };
  const settleRef = useRef(settle);
  settleRef.current = settle;

  const onScroll = () => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    if (travelling.current !== null) {
      if (Math.abs(scroller.scrollTop - travelling.current) >= 1) return;
      travelling.current = null;
    }
    remember();
    lookAround();
  };
  const onScrollRef = useRef(onScroll);
  onScrollRef.current = onScroll;
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const scrolled = () => onScrollRef.current();
    // A smooth scroll can be stopped by the reader, and need not end where it was going.
    const ended = () => {
      travelling.current = null;
      onScrollRef.current();
    };
    scroller.addEventListener('scroll', scrolled, { passive: true });
    scroller.addEventListener('wheel', ended, { passive: true });
    scroller.addEventListener('touchstart', ended, { passive: true });
    scroller.addEventListener('scrollend', ended);
    return () => {
      scroller.removeEventListener('scroll', scrolled);
      scroller.removeEventListener('wheel', ended);
      scroller.removeEventListener('touchstart', ended);
      scroller.removeEventListener('scrollend', ended);
    };
  }, [scrollerRef]);

  // ── Sentences ─────────────────────────────────────────────
  const units = useRef(new WeakMap<object, Map<string, UnitModel>>());
  const ranges = useRef(new Map<string, Range>());
  useEffect(() => ranges.current.clear(), [pieces, typesetFormulas]);
  const blockAt = (place: SentencePlace) => {
    const i = pieceOf.get(`${place.chapterId}\n${place.blockId}`);
    return i === undefined ? undefined : texts[pieces[i].chapter].blocks.find((b) => b.id === place.blockId);
  };
  const unitOf = (place: SentencePlace) => {
    const block = blockAt(place);
    if (!block) return undefined;
    let of = units.current.get(block);
    if (!of) {
      of = annotationUnits([block]);
      units.current.set(block, of);
    }
    return of.get(place.unit);
  };
  const sentenceRange = (place: SentencePlace): Range | null => {
    const key = `${place.chapterId}\n${place.unit}\n${place.start}\n${place.end}`;
    const made = ranges.current.get(key);
    // (Words taken off the page leave the range on what was around them, or collapse it.)
    if (made && !made.collapsed && made.startContainer.isConnected && made.endContainer.isConnected) return made;
    const i = pieceOf.get(`${place.chapterId}\n${place.blockId}`);
    const el = i === undefined ? undefined : blockIn(i, place.blockId);
    const unit = el && unitOf(place);
    if (!el || !unit) return null;
    const item = place.unit === place.blockId ? null : Number(place.unit.slice(place.blockId.length + 1));
    const shown = item === null
      ? el.querySelector('aside > p:last-child') ?? el.querySelector('p')
      : el.querySelector('ol, ul')?.children[item];
    const range = shown ? rangeInUnit(shown, unit, place.start, place.end) : null;
    if (range) ranges.current.set(key, range);
    return range;
  };
  const boxOf = (blockId: string, chapterId: string): Box | null => {
    const i = pieceOf.get(`${chapterId}\n${blockId}`);
    const scroller = scrollerRef.current;
    if (i === undefined || !scroller) return null;
    const el = blockIn(i, blockId);
    if (el) {
      const box = el.getBoundingClientRect();
      const origin = scroller.getBoundingClientRect().top - scroller.scrollTop;
      return { top: box.top - origin, bottom: box.bottom - origin };
    }
    // Not on the page: its share of the piece.
    const { tops } = known();
    const piece = pieces[i];
    const at = texts[piece.chapter].blocks.findIndex((b) => b.id === blockId) - piece.from;
    const each = (tops[i + 1] - tops[i]) / (piece.to - piece.from);
    const top = startOfText() + tops[i] + at * each;
    return { top, bottom: top + each };
  };

  useImperativeHandle(ref, (): OriginalBookHandle => ({
    goTo: (place) => {
      const scroller = scrollerRef.current;
      if (!scroller || pieces.length === 0) return;
      const { tops } = known();
      const chapterId = place.chapterId ?? pieces[0].chapterId;
      const found = place.blockIds.map((id) => pieceOf.get(`${chapterId}\n${id}`)).find((i) => i !== undefined)
        ?? pieces.findIndex((p) => p.chapterId === chapterId);
      if (found < 0) return;
      goingTo.current = { ...place, chapterId };
      travelling.current = null;
      const here = rangeFor(tops, scroller.scrollTop - startOfText(), scroller.clientHeight, null);
      const there = rangeFor(tops, tops[found], scroller.clientHeight, null);
      const isNear = there.first <= here.last + 1 && here.first <= there.last + 1;
      setRange(isNear ? { first: Math.min(here.first, there.first), last: Math.max(here.last, there.last) } : { ...there });
    },
    scrollTo: (top, chapterId) => {
      const scroller = scrollerRef.current;
      if (!scroller || goingTo.current) return;
      travelling.current = null;
      scroller.scrollTop = top;
      pinned.current = { chapterId, at: scroller.scrollTop };
      remember();
      lookAround();
    },
    boxOf,
    sentenceBox: (place) => {
      const scroller = scrollerRef.current;
      const box = scroller && sentenceRange(place)?.getBoundingClientRect();
      if (scroller && box && box.height > 0) {
        const origin = scroller.getBoundingClientRect().top - scroller.scrollTop;
        return { top: box.top - origin, bottom: box.bottom - origin };
      }
      const block = boxOf(place.blockId, place.chapterId);
      const unit = block && unitOf(place);
      if (!block || !unit) return block;
      // About where: its share of the block's words (of the items, in a list).
      const items = place.unit === place.blockId ? 1 : units.current.get(blockAt(place) as object)?.size || 1;
      const item = place.unit === place.blockId ? 0 : Number(place.unit.slice(place.blockId.length + 1)) || 0;
      const each = (block.bottom - block.top) / items;
      const at = (offset: number) => block.top + each * (Math.min(item, items - 1) + offset / unit.plain.length);
      return { top: at(place.start), bottom: at(place.end) };
    },
    sentenceRange,
    chapter: () => shown.current,
  }));

  // ── What stays on the page ────────────────────────────────
  useEffect(() => {
    const pieceWith = (n: Node | null): number | null => {
      const el = (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>('[data-on-page]');
      return el && listRef.current?.contains(el) ? Number(el.dataset.onPage) : null;
    };
    const update = () => {
      const sel = window.getSelection();
      const ends = [
        ...(sel && !sel.isCollapsed ? [pieceWith(sel.anchorNode), pieceWith(sel.focusNode)] : []),
        pieceWith(document.activeElement),
      ].filter((i): i is number => i !== null);
      const next = ends.length ? { first: Math.min(...ends), last: Math.max(...ends) } : null;
      setKept((now) => (now?.first === next?.first && now?.last === next?.last ? now : next));
    };
    document.addEventListener('selectionchange', update);
    document.addEventListener('focusin', update);
    return () => {
      document.removeEventListener('selectionchange', update);
      document.removeEventListener('focusin', update);
    };
  }, []);
  useEffect(() => setKept(null), [pieces]);

  const onPage = (i: number) => (i >= range.first && i <= range.last) || (kept !== null && i >= kept.first && i <= kept.last);

  useLayoutEffect(() => settleRef.current());
  // The first view, and pieces that change height by themselves (a figure's words, the pane's width).
  useLayoutEffect(() => {
    onScrollRef.current();
  }, [pieces]);
  const watch = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    const observer = new ResizeObserver(() => settleRef.current());
    watch.current = observer;
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const observer = watch.current;
    if (!observer || !listRef.current) return;
    observer.disconnect();
    observer.observe(listRef.current);
    if (scrollerRef.current) observer.observe(scrollerRef.current);
    listRef.current.querySelectorAll(':scope > [data-on-page]').forEach((el) => observer.observe(el));
  }, [range, kept, pieces, scrollerRef]);

  const onCopy = useCallback((e: React.ClipboardEvent) => copyFormulaPageText(e.nativeEvent), []);

  if (texts.every((t) => t.blocks.length === 0)) return <NoTextNotice />;

  const { heights } = known();
  return (
    <>
      {bookId && <AddToLensPopover containerRef={listRef} bookId={bookId} />}
      <article ref={listRef} onCopy={onCopy} className="prose prose-reader max-w-none research-prose text-ink">
        {pieces.map((p, i) => {
          if (!onPage(i)) return <div key={p.key} className="original-piece" style={{ height: heights[i] }} />;
          // (A sentence is marked by itself: useSentenceFollow.)
          const isAsked = highlight !== null && !highlight.sentence && highlight.chapterId === p.chapterId;
          return (
            <div key={p.key} className="original-piece" data-on-page={i} data-chapter-id={p.chapterId}>
              <OriginalPieceText
                chapter={chapters[p.chapter]}
                from={p.from}
                to={p.to}
                isFirst={p.chapter === 0}
                highlightBlockIds={isAsked ? highlight.blockIds : NONE}
                marks={marks?.get(p.chapterId)}
                typesetFormulas={typesetFormulas}
                titleLevel={titleLevel}
              />
            </div>
          );
        })}
      </article>
    </>
  );
});
