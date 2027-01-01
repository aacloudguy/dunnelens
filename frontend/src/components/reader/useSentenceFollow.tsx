/**
 * The page's side of following sentence by sentence (lib/compareSentences): where the linked
 * sentences are, the marks on the two that belong together, and the arrow between them.
 */
import { useCallback, useMemo, useRef, useState, type ReactElement, type RefObject } from 'react';
import type { OriginalBookHandle } from '../research/OriginalBook';
import type { CompareArrangement } from '../../lib/compareLayout';
import type { FollowPath, FollowTrack } from '../../lib/compareFollow';
import { boxAt, buildSentenceTrack, lensTopWithLineAt, linesAt, type Box, type SentenceGeometry, type SentenceLink } from '../../lib/compareSentences';

/** What there is to say about the sentences on the reading line; null when the arrow says it. */
export type SentenceStatus =
  | { kind: 'elsewhere'; link: SentenceLink }
  /** The Lens sentence has no good match. */
  | { kind: 'no-match' }
  /** The Lens Reading waits: no sentence of it is linked to this place in the original. */
  | { kind: 'no-sentence' }
  /** The same, in a passage the chapter does not link to at all. */
  | { kind: 'not-linked' };

interface Options {
  links: readonly SentenceLink[];
  /** The passages the chapter was made from: they pin the two ends. */
  path: FollowPath | null;
  /** `<chapter>\n<block>` of the passages with no link from this chapter. */
  unlinked: ReadonlySet<string>;
  columnRef: RefObject<HTMLElement>;
  chapterBarRef: RefObject<HTMLElement>;
  scrollerRef: RefObject<HTMLElement>;
  bookRef: RefObject<OriginalBookHandle>;
  arrangement: CompareArrangement;
  /** The height the pane takes from the page (above and below). */
  compareBlock: number;
}

/** The space between two paragraphs still belongs to a sentence. */
const LENS_SLACK = 16;
const SOURCE_SLACK = 12;

/** Room between an end of the arrow and the words. */
const ARROW_GAP = 6;
const HEAD = 7;

/** Kept free past the first and last passage of a stretch. */
const EDGE_ROOM = 40;

const SOURCE_HIGHLIGHT = 'dl-source-sentence';

/** Safari before 17.2 has no custom highlights: the arrow alone shows the sentence there. */
const canHighlight = () => typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';

const clamp = (v: number, low: number, high: number) => Math.min(Math.max(v, low), Math.max(low, high));

export function useSentenceFollow({ links, path, unlinked, columnRef, chapterBarRef, scrollerRef, bookRef, arrangement, compareBlock }: Options) {
  const level = useMemo(() => links.filter((l) => l.way === 'level'), [links]);
  const [status, setStatus] = useState<SentenceStatus | null>(null);
  const statusKey = useRef('');
  const marked = useRef<HTMLElement[]>([]);
  const svgRef = useRef<SVGSVGElement>(null);
  const isReady = level.length > 0;

  const blockElements = () => {
    const out = new Map<number, HTMLElement>();
    columnRef.current?.querySelectorAll<HTMLElement>('[id^="sblk-"]').forEach((el) => out.set(Number(el.id.slice(el.id.lastIndexOf('-') + 1)), el));
    return out;
  };
  const spansOf = (blocks: Map<number, HTMLElement>, link: Pick<SentenceLink, 'block' | 'first' | 'last'>) =>
    Array.from(blocks.get(link.block)?.querySelectorAll<HTMLElement>('.sentence-span') ?? []).slice(link.first, link.last + 1);
  const boxOfSpans = (spans: HTMLElement[]): Box | null => {
    const boxes = spans.map((s) => s.getBoundingClientRect()).filter((b) => b.height > 0);
    return boxes.length === 0 ? null : { top: Math.min(...boxes.map((b) => b.top)) + window.scrollY, bottom: Math.max(...boxes.map((b) => b.bottom)) + window.scrollY };
  };

  /** The parts of the window and of the pane the line moves through. */
  const measureViews = () => {
    const scroller = scrollerRef.current;
    if (!scroller) return null;
    const pane = scroller.getBoundingClientRect();
    const band = document.querySelector('.shell-band')?.getBoundingClientRect().bottom ?? 0;
    const floor = window.innerHeight - compareBlock - (chapterBarRef.current?.offsetHeight ?? 0);
    const isBeside = arrangement === 'beside';
    const view = isBeside ? { top: Math.max(band, pane.top), bottom: Math.min(floor, pane.bottom) } : { top: band, bottom: floor };
    if (view.bottom - view.top < 40 || pane.height < 40) return null;
    return {
      scroller,
      paneTop: pane.top,
      view,
      pane: isBeside ? { top: view.top - pane.top, bottom: view.bottom - pane.top } : { top: 0, bottom: pane.height },
      lensRoom: Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
      paneRoom: Math.max(0, scroller.scrollHeight - scroller.clientHeight),
    };
  };

  /** Null until both texts are on the page. */
  const measure = () => {
    const views = measureViews();
    const book = bookRef.current;
    const blocks = blockElements();
    if (!views || !book || !isReady || blocks.size === 0) return null;
    const at: Array<{ link: SentenceLink; lens: Box; source: Box }> = [];
    for (const link of level) {
      const lens = boxOfSpans(spansOf(blocks, link));
      const source = lens && book.sentenceBox(link);
      if (lens && source) at.push({ link, lens, source });
    }
    if (at.length === 0) return null;
    const all = [...blocks.values()].map((el) => el.getBoundingClientRect());
    const first = path?.stops[0];
    const last = path?.stops[path.stops.length - 1];
    const geometry: SentenceGeometry = {
      ...views,
      pairs: at,
      lens: { top: all[0].top + window.scrollY, bottom: all[all.length - 1].bottom + window.scrollY },
      original: {
        top: (first && book.boxOf(first.blockIds[0], first.chapterId)?.top) ?? at[0].source.top,
        bottom: (last && book.boxOf(last.blockIds[last.blockIds.length - 1], last.chapterId)?.bottom) ?? at[at.length - 1].source.bottom,
      },
    };
    const track: FollowTrack = buildSentenceTrack(geometry);
    const nearest = at[Math.max(0, boxAt(at.map((p) => p.lens), linesAt(geometry, window.scrollY).lens, Infinity))];
    return { track, chapterId: nearest.link.chapterId, geometry, at };
  };

  /**
   * How far the original may be scrolled within one stretch of it while it leads: all its passages
   * can be read, and every linked sentence can get to the middle.
   */
  const limitsOf = (chapters: readonly string[]): { min: number; max: number } | null => {
    const measured = measure();
    const book = bookRef.current;
    const scroller = scrollerRef.current;
    if (!measured || !book || !scroller) return null;
    const { track, geometry, at } = measured;
    const here = at.filter((p) => chapters.includes(p.link.chapterId));
    const boxes = (path?.stops ?? []).filter((s) => chapters.includes(s.chapterId))
      .flatMap((s) => [s.blockIds[0], s.blockIds[s.blockIds.length - 1]].map((b) => book.boxOf(b, s.chapterId)))
      .concat(here.map((p) => p.source)).filter((b): b is Box => b !== null);
    if (boxes.length === 0) return null;
    const line = (geometry.pane.top + geometry.pane.bottom) / 2;
    const middles = here.map((p) => (p.source.top + p.source.bottom) / 2 - line);
    const tops = [Math.min(...boxes.map((b) => b.top)) - EDGE_ROOM, ...middles];
    const ends = [Math.max(...boxes.map((b) => b.bottom)) + EDGE_ROOM - scroller.clientHeight, ...middles];
    // The two ends of the Lens Reading can be reached from the first and the last stretch.
    if (here.some((p) => p === at[0])) tops.push(track[0][1]);
    if (here.some((p) => p === at[at.length - 1])) ends.push(track[track.length - 1][1]);
    const min = Math.max(0, Math.min(...tops));
    return { min, max: Math.max(min, Math.min(geometry.paneRoom, Math.max(...ends))) };
  };

  /** The page's scroll position that has a sentence on the line. */
  const lensTopFor = (link: Pick<SentenceLink, 'block' | 'first' | 'last'>): number | null => {
    const views = measureViews();
    const box = boxOfSpans(spansOf(blockElements(), link));
    return views && box && lensTopWithLineAt(views, (box.top + box.bottom) / 2);
  };

  const say = (next: SentenceStatus | null) => {
    const key = next ? `${next.kind}:${next.kind === 'elsewhere' ? `${next.link.block}/${next.link.first}` : ''}` : '';
    if (key === statusKey.current) return;
    statusKey.current = key;
    setStatus(next);
  };
  const mark = (spans: HTMLElement[]) => {
    if (spans.length === marked.current.length && spans.every((s, i) => s === marked.current[i])) return;
    marked.current.forEach((s) => s.removeAttribute('data-linked'));
    spans.forEach((s) => s.setAttribute('data-linked', ''));
    marked.current = spans;
  };
  const markSource = (range: Range | null) => {
    if (!canHighlight()) return;
    if (range) CSS.highlights.set(SOURCE_HIGHLIGHT, new Highlight(range));
    else CSS.highlights.delete(SOURCE_HIGHLIGHT);
  };
  const draw = (line: string, head: string) => {
    const [shaft, tip] = svgRef.current?.querySelectorAll('path') ?? [];
    shaft?.setAttribute('d', line);
    tip?.setAttribute('d', head);
  };

  const clear = useCallback(() => {
    say(null);
    mark([]);
    markSource(null);
    draw('', '');
  }, []);

  /** Marks the two sentences on the line and draws the arrow. `held`: these two, wherever they are. */
  const paint = (lead: 'lens' | 'original', held: SentenceLink | null) => {
    const views = measureViews();
    const book = bookRef.current;
    if (!views || !book || !isReady) {
      clear();
      return;
    }
    const lines = linesAt(views, window.scrollY);
    const blocks = blockElements();
    let link = held;
    let next: SentenceStatus | null = null;
    if (!link && lead === 'lens') {
      const i = boxAt(links.map((l) => boxOfSpans(spansOf(blocks, l))), lines.lens, LENS_SLACK);
      link = links[i] ?? null;
      if (!link) {
        const isSentence = [...blocks.values()].some((el) => {
          const box = el.getBoundingClientRect();
          return box.top + window.scrollY <= lines.lens && box.bottom + window.scrollY >= lines.lens && el.querySelector('.sentence-span') !== null;
        });
        if (isSentence) next = { kind: 'no-match' };
      } else if (link.way !== 'level') next = { kind: 'elsewhere', link };
    } else if (!link) {
      const line = views.scroller.scrollTop + lines.pane;
      const found = level[boxAt(level.map((l) => book.sentenceBox(l)), line, SOURCE_SLACK)];
      // Of several Lens sentences with this source, the one nearest the line.
      const same = found ? level.filter((l) => l.chapterId === found.chapterId && l.unit === found.unit && l.start === found.start) : [];
      link = same[boxAt(same.map((l) => boxOfSpans(spansOf(blocks, l))), lines.lens, Infinity)] ?? null;
      if (!link) {
        const box = views.scroller.getBoundingClientRect();
        const el = document.elementsFromPoint(box.left + box.width / 2, views.paneTop + lines.pane)
          .map((e) => e.closest<HTMLElement>('.research-block[data-block-id]')).find((e) => e !== null);
        const chapterId = el?.closest<HTMLElement>('[data-chapter-id]')?.dataset.chapterId;
        next = { kind: el && unlinked.has(`${chapterId}\n${el.dataset.blockId}`) ? 'not-linked' : 'no-sentence' };
      }
    }
    say(next);
    const spans = link ? spansOf(blocks, link) : [];
    mark(spans);
    const isTogether = link !== null && (link.way === 'level' || held !== null);
    const range = link && isTogether ? book.sentenceRange(link) : null;
    markSource(range);
    const lens = boxOfSpans(spans);
    const source = range?.getBoundingClientRect();
    const from = lens && { top: lens.top - window.scrollY, bottom: lens.bottom - window.scrollY };
    const top = Math.max(views.paneTop, 0);
    const bottom = views.paneTop + views.scroller.clientHeight;
    const lensLine = lines.lens - window.scrollY;
    const paneLine = views.paneTop + lines.pane;
    const isShown = from && source && from.bottom > views.view.top && from.top < views.view.bottom && source.bottom > top && source.top < bottom;
    if (!isShown || !link) {
      draw('', '');
      return;
    }
    const y1 = clamp(clamp(lensLine, from.top + 10, from.bottom - 10), views.view.top + 4, views.view.bottom - 4);
    const y2 = clamp(clamp(paneLine, source.top + 10, source.bottom - 10), top + 4, bottom - 4);
    const lensText = (blocks.get(link.block) as HTMLElement).getBoundingClientRect();
    const startEl = range?.startContainer instanceof Element ? range.startContainer : range?.startContainer.parentElement;
    const paneText = (startEl?.closest('.research-block') ?? views.scroller).getBoundingClientRect();
    const x2 = paneText.left - ARROW_GAP;
    const head = `M ${x2 - HEAD} ${y2 - HEAD * 0.7} L ${x2} ${y2} L ${x2 - HEAD} ${y2 + HEAD * 0.7}`;
    if (arrangement === 'beside') {
      const x1 = lensText.right + ARROW_GAP;
      const mid = (x1 + x2) / 2;
      draw(`M ${x1} ${y1} C ${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`, head);
      return;
    }
    // Above and below: down the margin and across the divider.
    const x1 = lensText.left - 2;
    const margin = Math.max(3, Math.min(x1, x2) - HEAD - 1);
    const turn = Math.min(6, Math.max(0, x1 - margin));
    draw(`M ${x1} ${y1} H ${margin + turn} Q ${margin} ${y1} ${margin} ${y1 + turn} V ${y2 - 6} Q ${margin} ${y2} ${margin + 6} ${y2} H ${x2}`, head);
  };

  const arrow: ReactElement | null = isReady ? (
    <svg ref={svgRef} className="compare-arrow" aria-hidden="true">
      <path />
      <path />
    </svg>
  ) : null;

  return { isReady, level, status, measure, limitsOf, lensTopFor, paint, clear, arrow };
}
