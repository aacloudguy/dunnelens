/**
 * The original text beside or below the Lens Reading (Reader, Compare). The Lens Reading stays the
 * page and keeps its own scroll position; this pane is fixed over the room the page leaves for it
 * and scrolls by itself. Collapsing the Lens Reading only grows the pane over it.
 * Placement: lib/compareLayout.ts and `.compare-*` in styles/shell.css.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ExternalLink, LensReading, MoreHorizontal, PanelLeftClose, SourceText, X } from '@/components/ui/icons';
import { Button, IconButton, Menu, Rail, Select } from '../ui';
import { NoTextNotice } from '../research/OriginalText';
import { OriginalBook, type OriginalBookHandle } from '../research/OriginalBook';
import { useOriginalChapters } from '../../hooks/useChapters';
import { useSourceCoverage } from '../../hooks/useSourceCoverage';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { useLayoutStore } from '../../store/useLayoutStore';
import { isReaderOnly } from '../../lib/shell';
import { marksIn, nextStop, unlinkedStops } from '../../lib/compareSources';
import { isOverlayOpen } from '../../lib/overlays';
import { plainTitle } from '../../lib/titleText';
import type { SentenceLink, SentencePlace } from '../../lib/compareSentences';
import type { SentenceStatus } from './useSentenceFollow';
import { COMPARE_SHARE_MAX, COMPARE_SHARE_MIN, type CompareArrangement, type CompareLayout } from '../../lib/compareLayout';

export interface CompareTarget {
  chapterId: string | null;
  blockIds: string[];
  /** Follow puts the text in place (onPlace); otherwise the first of the blocks is shown. */
  follow?: boolean;
  /** One sentence of the first of the blocks. */
  sentence?: SentencePlace;
}

export interface ComparePaneProps {
  bookId: string;
  /** The Lens chapter being read; null when it has no text yet. */
  smartChapterId: string | null;
  /** Where to go in the original. A new object goes there again. Null: still being looked up. */
  target: CompareTarget | null;
  /** The element that scrolls the original. */
  scrollerRef: RefObject<HTMLDivElement>;
  /** Where things are in the original; null until its text is here. */
  bookRef: RefObject<OriginalBookHandle>;
  /** For a target with `follow`: called when the text is here, or has moved. Keep it stable. */
  onPlace: () => void;
  arrangement: CompareArrangement;
  /** The original's share of the reading area as drawn, 0 to 1. */
  share: number;
  onShare: (share: number) => void;
  /** Called before the size or arrangement changes, so the page can keep its place. */
  onBeforeResize: () => void;
  /** Null while there is nothing to follow (the Lens Reading is being edited). */
  follow: 'on' | 'paused' | 'off' | null;
  onFollow: (on: boolean) => void;
  /** The reader went elsewhere in the original (another chapter, Next unlinked): do not pull it away. */
  onPauseFollow: () => void;
  /** The reader is scrolling the original: with Follow on, it leads. */
  onLead: () => void;
  /** Previous (-1) and Next (1) for both texts together. Null when they step through the original's own chapters. */
  onStepBoth: ((direction: 1 | -1, chapterId: string) => void) | null;
  canStepBoth: (direction: 1 | -1, chapterId: string) => boolean;
  /** The Lens chapter being read was not made from this chapter of the original. */
  isOutside: (chapterId: string) => boolean;
  /** Follow stopped the original at the last (1) or first (-1) passage of this stretch. */
  edge: 1 | -1 | 0;
  /** Following sentence by sentence: what the reader should know about the ones on the line. */
  sentenceStatus: SentenceStatus | 'searching' | 'failed' | null;
  /** To a source that is not on the way. */
  onGoToSentence: (link: SentenceLink) => void;
  onRetrySentences: () => void;
  /** Blocks the sentences are linked to (unlinkedStops). */
  sentenceBlocks: ReadonlySet<string>;
  lensCollapsed: boolean;
  onLensCollapsed: (collapsed: boolean) => void;
  onOpenPage: (chapterId: string | null) => void;
  onClose: () => void;
}

const LAYOUTS: Array<{ value: CompareLayout; label: string; hint?: string }> = [
  { value: 'auto', label: 'Automatic', hint: 'Side by side when the window is wide enough' },
  { value: 'beside', label: 'Side by side', hint: 'Above and below while the window is too narrow' },
  { value: 'stacked', label: 'Above and below' },
];

/** The Reader's page-wide keys. With focus in the original they are the original's own. */
const PAGE_KEYS = [' ', '[', ']', 'ArrowLeft', 'ArrowRight'];

/** Keys that scroll the original when it has focus. */
const SCROLL_KEYS = [' ', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'];

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

export function ComparePane({
  bookId, smartChapterId, target, scrollerRef, bookRef, onPlace, arrangement, share, onShare, onBeforeResize, follow, onFollow, onPauseFollow, onLead, onStepBoth, canStepBoth, isOutside, edge, sentenceStatus, onGoToSentence, onRetrySentences, sentenceBlocks, lensCollapsed, onLensCollapsed, onOpenPage, onClose,
}: ComparePaneProps) {
  const { chapters, isLoading, isError } = useOriginalChapters(bookId);
  const reducedMotion = useReducedMotion();
  const layout = useLayoutStore((s) => s.compareLayout);
  const setLayout = useLayoutStore((s) => s.setCompareLayout);
  const typeset = useLayoutStore((s) => s.researchTypeset);
  const setTypeset = useLayoutStore((s) => s.setResearchTypeset);
  const [hasFormulas, setHasFormulas] = useState(false);
  const paneRef = useRef<HTMLElement>(null);

  // The place on show: the target, until the reader picks a chapter or goes to an unlinked passage.
  const [own, setOwn] = useState<{ place: CompareTarget; stop: number | null } | null>(null);
  useEffect(() => setOwn(null), [target]);
  const place = own?.place ?? target;
  const follows = place?.follow === true;
  /** The chapter on show: it changes as the text is scrolled. */
  const [chapterId, setChapterId] = useState<string | null>(null);
  useEffect(() => {
    if (!place || chapters.length === 0) return;
    if (place.follow) onPlace();
    else bookRef.current?.goTo(place);
  }, [place, chapters, onPlace, bookRef]);

  // ── Passages with no link ─────────────────────────────────
  const marksOn = useLayoutStore((s) => s.compareMarks);
  const setMarksOn = useLayoutStore((s) => s.setCompareMarks);
  const { coverage, isError: noCoverage } = useSourceCoverage(marksOn ? smartChapterId : null);
  const stops = useMemo(() => (marksOn ? unlinkedStops(coverage, sentenceBlocks) : []), [marksOn, coverage, sentenceBlocks]);
  const marks = useMemo(() => new Map([...new Set(stops.map((s) => s.chapterId))].map((id) => [id, marksIn(stops, id)])), [stops]);
  const note = !marksOn || !smartChapterId ? null
    // A bundle made before the desktop sent this (optional_snapshot in src-tauri/src/bundle_store.rs).
    : isReaderOnly() && coverage && !coverage.available
      ? 'To see which passages this chapter does not link to, send the book again from DunneLens on your computer.'
    : noCoverage || (coverage && (!coverage.available || coverage.passages.length === 0))
      ? 'DunneLens cannot tell which passages this chapter links to, so none are marked.'
      : coverage && !coverage.checked ? 'The sources of this chapter are not all checked yet, so unlinked passages are not marked.'
        : coverage && stops.length === 0 ? 'Every passage this chapter was made from is linked.' : null;

  const goToNext = () => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const middle = scroller.scrollTop + scroller.clientHeight / 2;
    const passed = (blockId: string) => {
      const box = chapterId ? bookRef.current?.boxOf(blockId, chapterId) : null;
      return box != null && box.top <= middle;
    };
    const next = own?.stop != null ? (own.stop + 1) % stops.length : nextStop(stops, chapters.map((c) => c.id), chapterId, passed);
    if (!stops[next]) return;
    onPauseFollow();
    setOwn({ place: { ...stops[next] }, stop: next });
  };

  /** A jump to another chapter of the original, on its own. */
  const goToChapter = (id: string) => {
    onPauseFollow();
    setOwn({ place: { chapterId: id, blockIds: NONE }, stop: null });
  };
  const neighbour = (direction: 1 | -1) => (chapterId ? chapters[chapters.findIndex((c) => c.id === chapterId) + direction] : undefined);
  const canStep = (direction: 1 | -1) => (onStepBoth ? chapterId !== null && canStepBoth(direction, chapterId) : neighbour(direction) !== undefined);
  const step = (direction: 1 | -1) => {
    const to = neighbour(direction);
    if (onStepBoth && chapterId) onStepBoth(direction, chapterId);
    else if (to) goToChapter(to.id);
  };

  const lookRoundRef = useRef(() => {});
  // Scrolling the original by hand: it leads, and Next unlinked then starts from there.
  const lookRound = () => {
    onLead();
    if (own?.stop != null) setOwn({ ...own, stop: null });
  };
  lookRoundRef.current = lookRound;
  useEffect(() => {
    paneRef.current?.focus({ preventScroll: true });
  }, []);

  // Escape closes the pane, unless something above it was open when the key went down (its own
  // listener may already have closed it by the time ours runs).
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    let busy = false;
    const before = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') busy = isOverlayOpen() || isTyping(e.target) || document.querySelector('.shell-scrim') !== null;
    };
    const after = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && !busy && !e.defaultPrevented) onCloseRef.current();
    };
    window.addEventListener('keydown', before, true);
    window.addEventListener('keydown', after);
    return () => {
      window.removeEventListener('keydown', before, true);
      window.removeEventListener('keydown', after);
    };
  }, []);

  // The pane opens under the pointer, so the end of a trackpad scroll over the page can land here.
  // It is not a wish to scroll the original: it is dropped until the wheel has been still.
  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    let last = performance.now();
    const leftover = (e: WheelEvent) => {
      const now = performance.now();
      if (now - last > WHEEL_PAUSE_MS) {
        el.removeEventListener('wheel', leftover, true);
        return;
      }
      last = now;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    el.addEventListener('wheel', leftover, { capture: true, passive: false });
    return () => el.removeEventListener('wheel', leftover, true);
  }, []);

  // Scrolling here alone is not scrolling the Lens Reading: read aloud keeps following its sentence.
  // With Follow on it is, so read aloud lets go for a while, as it does on the page.
  const followsRef = useRef(false);
  followsRef.current = follow === 'on' && !lensCollapsed;
  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    // (React does not hear what is stopped, so the lead is taken here too.)
    const stop = (e: Event) => {
      if (!followsRef.current) e.stopPropagation();
      const zoom = e instanceof WheelEvent && (e.ctrlKey || e.deltaY === 0);
      if (e.type !== 'touchstart' && !zoom && scrollerRef.current?.contains(e.target as Node)) {
        lookRoundRef.current();
      }
    };
    const events = ['wheel', 'touchstart', 'touchmove'] as const;
    events.forEach((n) => el.addEventListener(n, stop, { passive: true }));
    return () => events.forEach((n) => el.removeEventListener(n, stop));
  }, []);

  // ── Divider ───────────────────────────────────────────────
  const drag = useRef<{ start: number; share: number; total: number } | null>(null);
  const beside = arrangement === 'beside';
  const along = (e: PointerEvent) => (beside ? e.clientX : e.clientY);
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !paneRef.current) return;
    e.preventDefault();
    const box = paneRef.current.getBoundingClientRect();
    drag.current = { start: along(e), share, total: (beside ? box.width : box.height) / share };
    e.currentTarget.setPointerCapture(e.pointerId);
    onBeforeResize();
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d) onShare(d.share - (along(e) - d.start) / d.total);
  };
  const endDrag = () => {
    drag.current = null;
  };
  const onDividerKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.1 : 0.03;
    const next =
      e.key === (beside ? 'ArrowLeft' : 'ArrowUp') ? share + step
        : e.key === (beside ? 'ArrowRight' : 'ArrowDown') ? share - step
          : e.key === 'Home' ? COMPARE_SHARE_MAX
            : e.key === 'End' ? COMPARE_SHARE_MIN
              : null;
    if (e.key === 'Enter') {
      e.preventDefault();
      onLensCollapsed(true);
    } else if (next !== null) {
      e.preventDefault();
      onBeforeResize();
      onShare(next);
    }
  };

  // Collapsing or bringing back the Lens Reading removes the button that was pressed.
  const wasCollapsed = useRef(lensCollapsed);
  useEffect(() => {
    if (wasCollapsed.current === lensCollapsed) return;
    wasCollapsed.current = lensCollapsed;
    paneRef.current?.querySelector<HTMLElement>(lensCollapsed ? '.compare-strip button, button.compare-strip' : '[data-collapse-lens]')?.focus();
  }, [lensCollapsed]);

  const onKeyDown = useCallback((e: KeyboardEvent) => {
    if (PAGE_KEYS.includes(e.key)) e.stopPropagation();
  }, []);

  return (
    <section
      ref={paneRef}
      tabIndex={-1}
      aria-label="Original text"
      className="compare-pane"
      data-arrangement={arrangement}
      data-lens-collapsed={lensCollapsed || undefined}
      onKeyDown={onKeyDown}
    >
      {lensCollapsed ? (
        beside ? (
          <div className="compare-strip">
            <Rail label="Lens Reading" icon={LensReading} onExpand={() => onLensCollapsed(false)} />
          </div>
        ) : (
          <button type="button" className="compare-strip" aria-expanded={false} aria-label="Show Lens Reading" onClick={() => onLensCollapsed(false)}>
            <LensReading className="w-5 h-5" aria-hidden="true" />
            <span aria-hidden="true">Lens Reading</span>
            <ChevronDown className="w-4 h-4" aria-hidden="true" />
          </button>
        )
      ) : (
        <div
          role="separator"
          aria-orientation={beside ? 'vertical' : 'horizontal'}
          aria-label="Resize the original text"
          aria-valuemin={Math.round(COMPARE_SHARE_MIN * 100)}
          aria-valuemax={Math.round(COMPARE_SHARE_MAX * 100)}
          aria-valuenow={Math.round(share * 100)}
          aria-valuetext={`Original text ${Math.round(share * 100)}%`}
          tabIndex={0}
          className="compare-divider"
          title="Drag to resize, double-click to hide the Lens Reading"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onDoubleClick={() => onLensCollapsed(true)}
          onKeyDown={onDividerKey}
        />
      )}

      <div className="compare-body">
        <div className="compare-head">
          {/* Product rule: the source says it is the source, in words and glyph. */}
          <h2 className="compare-title">
            <SourceText className="w-5 h-5 text-ink-muted" aria-hidden="true" />
            <span>Original text</span>
            <span className="compare-title-note">
              {hasFormulas && typeset ? '· word for word, formulas typeset by DunneLens' : '· word for word, never changed'}
            </span>
          </h2>
          <div className="compare-tools">
            {!lensCollapsed && (
              <IconButton
                icon={beside ? PanelLeftClose : ChevronUp}
                size="sm"
                label="Hide the Lens Reading"
                data-collapse-lens=""
                onClick={() => onLensCollapsed(true)}
              />
            )}
            <Menu
              label="Options for the original text"
              icon={MoreHorizontal}
              iconOnly
              size="sm"
              items={[
                ...LAYOUTS.map((l) => ({
                  kind: 'radio' as const,
                  label: l.label,
                  hint: l.hint,
                  checked: layout === l.value,
                  onSelect: () => {
                    onBeforeResize();
                    setLayout(l.value);
                  },
                })),
                { kind: 'separator' },
                { kind: 'check', label: 'Mark unlinked passages', hint: 'Passages of the original with no link from this chapter', checked: marksOn, onSelect: () => setMarksOn(!marksOn) },
                hasFormulas && { kind: 'check', label: 'Show typeset formulas', checked: typeset, onSelect: () => setTypeset(!typeset) },
                { label: 'Open on its own page', icon: ExternalLink, onSelect: () => onOpenPage(chapterId) },
              ]}
            />
            <IconButton icon={X} size="sm" label="Close the original text" onClick={onClose} />
          </div>
          <div className="compare-nav">
          {chapters.length > 0 && (
            <Select
              size="sm"
              className="compare-chapter"
              aria-label="Chapter of the original"
              value={chapterId ?? ''}
              onChange={(e) => goToChapter(e.target.value)}
            >
              {!chapterId && <option value="">Finding the passage…</option>}
              {chapters.map((c) => (
                <option key={c.id} value={c.id}>{plainTitle(c.title) || `Chapter ${c.number ?? ''}`}</option>
              ))}
            </Select>
          )}
          {follow && !lensCollapsed && (
            <Button
              size="sm"
              variant="quiet"
              pressed={follow === 'on'}
              title={follow === 'on' ? 'The two texts scroll together. Choose to scroll each by itself.' : 'Bring the original to what you are reading, and scroll the two together'}
              onClick={() => onFollow(follow !== 'on')}
            >
              {follow === 'paused' ? 'Follow: paused' : 'Follow'}
            </Button>
          )}
          {stops.length > 0 && (
            <Button size="sm" variant="quiet" title="Go to the next passage this chapter does not link to" onClick={goToNext}>
              Next unlinked{' '}
              <span className="compare-count" role="status">{own?.stop != null ? `${own.stop + 1} of ${stops.length}` : stops.length}</span>
            </Button>
          )}
          </div>
          {note && <p className="compare-note" role="status">{note}</p>}
        </div>

        <div
          ref={scrollerRef}
          className="compare-scroll"
          tabIndex={0}
          role="group"
          aria-label="Text of the original"
          onPointerDown={(e) => e.target === e.currentTarget && lookRound()}
          onKeyDown={(e) => {
            if (!SCROLL_KEYS.includes(e.key) || isTyping(e.target)) return;
            lookRound();
          }}
        >
          {chapters.length > 0 ? (
            <OriginalBook
              ref={bookRef}
              chapters={chapters}
              bookId={isReaderOnly() || bookId.startsWith('book-dossier-') ? undefined : bookId}
              highlight={place}
              marks={marks}
              scrollerRef={scrollerRef}
              reducedMotion={reducedMotion}
              typesetFormulas={typeset}
              onHasFormulas={setHasFormulas}
              onChapter={setChapterId}
              onMoved={follows ? onPlace : nothing}
              titleLevel={3}
            />
          ) : isLoading ? (
            <p role="status" className="text-ui-sm text-ink-muted">Loading the original text…</p>
          ) : isError ? (
            <p role="alert" className="text-ui-sm text-err">Couldn't load the original text. Close this pane and open it again.</p>
          ) : (
            <NoTextNotice />
          )}
        </div>

        {/* Jumps in the one continuous text. Scrolling it never changes the Lens chapter. */}
        <nav className="compare-steps" aria-label="Chapters of the original">
          <Button variant="quiet" icon={ChevronLeft} aria-label={onStepBoth ? 'Previous chapter, both texts' : 'Previous chapter of the original'} disabled={!canStep(-1)} onClick={() => step(-1)}>
            Previous
          </Button>
          {edge !== 0 ? (
            <span className="compare-steps-note" role="status">
              {!canStep(edge) ? (edge > 0 ? 'End of the Lens Reading' : 'Start of the Lens Reading') : edge > 0 ? 'Choose Next to go on' : 'Choose Previous to go back'}
            </span>
          ) : sentenceStatus === 'failed' ? (
            <Button size="sm" variant="quiet" title="The sentences could not be matched, so the texts follow passage by passage. Try again." onClick={onRetrySentences}>Match sentences again</Button>
          ) : sentenceStatus !== null && typeof sentenceStatus === 'object' && sentenceStatus.kind === 'elsewhere' ? (
            <Button size="sm" variant="quiet" title="Go to the sentence of the original this one is closest to. Scroll to come back." onClick={() => onGoToSentence(sentenceStatus.link)}>
              {sentenceStatus.link.way === 'earlier' ? 'Source is earlier' : 'Source is later'}
            </Button>
          ) : (
            <span className="compare-steps-note">
              {chapterId && isOutside(chapterId) ? 'Not in this Lens chapter'
                : sentenceStatus === 'searching' ? 'Matching sentences…'
                  : sentenceStatus ? SENTENCE_NOTES[sentenceStatus.kind]
                    : onStepBoth ? 'Both texts' : 'Original only'}
            </span>
          )}
          <Button variant="quiet" trailingIcon={ChevronRight} aria-label={onStepBoth ? 'Next chapter, both texts' : 'Next chapter of the original'} disabled={!canStep(1)} onClick={() => step(1)}>
            Next
          </Button>
        </nav>
      </div>
    </section>
  );
}

const NONE: string[] = [];

const SENTENCE_NOTES = {
  'no-match': 'No close match for this sentence',
  'no-sentence': 'No sentence linked here',
  'not-linked': 'Not linked from this chapter',
} as const;

const nothing = () => {};

/** A wheel still for this long starts a new scroll; trackpads send events every 8 to 16 ms. */
const WHEEL_PAUSE_MS = 150;
