import { useCallback, useState, useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { isOverlayOpen } from '@/lib/overlays';
import { isReaderOnly } from '../lib/shell';
import { errorMessage } from '../lib/errorMessage';
import { toast } from '../store/useToastStore';
import {
  AlertCircle,
  RotateCw,
  ArrowLeft,
  Clock,
  Wand2,
  Headphones,
  MoreHorizontal,
  SourceText,
  LensReading,
  Distilled,
  Feather,
  History,
  StickyNote,
} from '@/components/ui/icons';
import {
  useSmartChapters,
  useSmartChapter,
  useUpdateSmartChapterProgress,
  useCustomResynthesizeChapter,
  isHasEditsError,
} from '../hooks/useSmartChapters';
import { LensEditor } from '../components/reader/LensEditor';
import { READER_ONLY_HINT } from '../components/reader/SmartEmptyState';
import { LensHistory } from '../components/reader/LensHistory';
import { NotesPanel } from '../components/reader/NotesPanel';
import { ComparePane, type CompareTarget } from '../components/reader/ComparePane';
import { DistilledPane } from '../components/reader/DistilledPane';
import type { DistilledFact } from '../hooks/useDistilled';
import { findSourceTarget } from '../components/research/OriginalText';
import type { OriginalBookHandle } from '../components/research/OriginalBook';
import { useOriginalChapters } from '../hooks/useChapters';
import { useProvenance } from '../hooks/useProvenance';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { useSourceCoverage } from '../hooks/useSourceCoverage';
import { useKeepPlace } from '../hooks/useKeepPlace';
import { useSentenceLinks } from '../hooks/useSentenceLinks';
import { useSentenceFollow } from '../components/reader/useSentenceFollow';
import { lacksAnchors, sentenceLinks, type SentenceLink } from '../lib/compareSentences';
import { clampShare, paneSize, pickColumns, type ReadingArea } from '../lib/compareLayout';
import { buildFollowPath, buildFollowTrack, followChapter, followPart, followPlace, followScroller, hasChapterBeyond, lensTopFor, lensTopOfChapterBeyond, originalTopFor, partOfChapter, stretchesOf } from '../lib/compareFollow';
import { chunksForLensBlock, unlinkedStops } from '../lib/compareSources';
import { useAnnotations, useAnnotationActions } from '../hooks/useAnnotations';
import { scrollToAnnotation, setPendingAnnotationJump } from '../lib/annotationJump';
import type { Annotation } from '../lib/annotationRanges';
import { apiClient } from '../api/client';
import {
  useEditorial,
  useEditorialProgress,
  useGenerateOutline,
  useSynthesizeNext,
} from '../hooks/useEditorial';
import { useReaderStore } from '../store/useReaderStore';
import { useLayoutStore } from '../store/useLayoutStore';
import { ReaderView, useCanReadAloud, type ReaderViewHandle } from '../components/reader/ReaderView';
import { ChapterPicker } from '../components/reader/ChapterPicker';
import { ChapterNav } from '../components/reader/ChapterNav';
import { ScrollProgress } from '../components/reader/ScrollProgress';
import { EmptyState } from '../components/shared/EmptyState';
import { ErrorBoundary } from '../components/shared/ErrorBoundary';
import { Modal } from '../components/shared/Modal';
import { useFullscreen } from '../hooks/useFullscreen';
import { Chapter, ChapterRepresentation, CanonicalBlock } from '../types/domain';
import { Button, Menu, Textarea } from '../components/ui';

function ReaderSkeleton() {
  return (
    <div className="max-w-2xl mx-auto py-8 px-4 space-y-6" aria-busy="true">
      <p role="status" className="text-caption text-ink-muted m-0">Loading chapter…</p>
      <div className="animate-pulse motion-reduce:animate-none space-y-6" aria-hidden="true">
      <div className="h-4 bg-subtle rounded w-28 mb-4" />
      <div className="h-9 bg-subtle rounded w-3/4 mb-6" />
      <div className="h-3 bg-subtle rounded w-40 mb-8" />
      <div className="space-y-4">
        <div className="h-4 bg-subtle rounded w-full" />
        <div className="h-4 bg-subtle rounded w-11/12" />
        <div className="h-4 bg-subtle rounded w-full" />
        <div className="h-4 bg-subtle rounded w-4/5" />
      </div>
      <div className="space-y-4">
        <div className="h-4 bg-subtle rounded w-full" />
        <div className="h-4 bg-subtle rounded w-10/12" />
        <div className="h-4 bg-subtle rounded w-full" />
        <div className="h-4 bg-subtle rounded w-3/4" />
      </div>
      </div>
    </div>
  );
}

/** Status view for Smart chapters that are not yet generated */
function SmartChapterStatus({
  status,
  reason,
  sequence,
  bookId,
  onGenerate,
  busy,
}: {
  status: 'pending' | 'generating' | 'failed';
  title?: string | null;
  /** Why compression failed, in plain words (metadata.error), when the backend saved one. */
  reason?: string | null;
  sequence: number;
  bookId: string;
  onGenerate: (count: number) => void;
  busy: boolean;
}) {
  const readerOnly = isReaderOnly();
  const backLink = (
    <Link
      to={`/book/${bookId}`}
      className="ui-btn"
      data-variant="quiet"
      data-size="md"
    >
      <ArrowLeft aria-hidden="true" strokeWidth={2} />
      Book details
    </Link>
  );

  if (status === 'generating' || busy) {
    return (
      <div className="max-w-2xl mx-auto py-16 px-4 text-center space-y-4">
        <LensReading className="w-10 h-10 text-ink-muted mx-auto" strokeWidth={1.5} aria-hidden="true" />
        <h2 className="text-h2 font-head font-bold text-ink">
          Chapter {sequence}
        </h2>
        <p role="status" className="inline-flex items-center gap-2 text-ui text-ink-muted">
          <span className="ui-spinner" aria-hidden="true" />
          Compressing this chapter and linking each passage to its source…
        </p>
        <div className="pt-2">{backLink}</div>
      </div>
    );
  }

  if (status === 'failed') {
    return (
      <div className="max-w-2xl mx-auto py-16 px-4 text-center space-y-4">
        <AlertCircle className="w-10 h-10 text-err mx-auto" aria-hidden="true" />
        <h2 className="text-h2 font-head font-bold text-ink">
          Chapter {sequence}
        </h2>
        <p className="text-ui text-ink-muted">
          Compression failed for this chapter, so there is no Lens Reading to show.{' '}
          {readerOnly ? READER_ONLY_HINT : reason ? '' : 'You can try again.'}
        </p>
        {reason && !readerOnly && <p className="text-ui text-ink">{reason}</p>}
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          {!readerOnly && (
            <Button variant="main" icon={RotateCw} disabled={busy} onClick={() => onGenerate(1)}>
              Try compressing again
            </Button>
          )}
          {backLink}
        </div>
      </div>
    );
  }

  // pending
  return (
    <div className="max-w-2xl mx-auto py-16 px-4 text-center space-y-4">
      <Clock className="w-10 h-10 text-ink-muted mx-auto" strokeWidth={1.5} aria-hidden="true" />
      <h2 className="text-h2 font-head font-bold text-ink">
        Chapter {sequence}
      </h2>
      <p className="text-ui text-ink-muted">
        This Lens chapter is queued and has not been compressed yet, so there is nothing to read.
        {readerOnly && <> {READER_ONLY_HINT}</>}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
        {!readerOnly && (
          <Button variant="main" icon={LensReading} disabled={busy} onClick={() => onGenerate(1)}>
            Compress this chapter
          </Button>
        )}
        {backLink}
      </div>
    </div>
  );
}

function ReaderContent() {
  const { bookId = '', chapterId = '' } = useParams<{
    bookId: string;
    chapterId: string;
  }>();
  const navigate = useNavigate();

  // Smart chapters for the book
  const {
    chapters: smartChapters,
    isLoading: isSmartListLoading,
    isError: isSmartListError,
    error: smartListError,
    refetch: refetchSmartList,
  } = useSmartChapters(bookId);

  // Active smart chapter content — chapterId is the smart chapter ID
  const {
    smartChapter,
    isLoading: isSmartChapterLoading,
    isError: isSmartChapterError,
    error: smartChapterError,
    refetch: refetchSmartChapter,
  } = useSmartChapter(chapterId);

  const {
    outline,
    chapterCount: outlineChapterCount,
    synthesizedCount,
    refetch: refetchEditorial,
  } = useEditorial(bookId);

  const updateProgress = useUpdateSmartChapterProgress(bookId);

  const fontSize = useReaderStore((state) => state.fontSize);
  const align = useReaderStore((state) => state.align);

  const { isFullscreen, toggleFullscreen } = useFullscreen();

  const [isEditing, setIsEditing] = useState(false);
  const [isReadAloudOpen, setIsReadAloudOpen] = useState(false);
  // Highlights and notes (chunk 4b): the panel stays open from chapter to chapter.
  const [isNotesOpen, setIsNotesOpen] = useState(false);

  // Compare: the original text beside or below the Lens Reading. It stays open from chapter to chapter.
  const rootRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const chapterBarRef = useRef<HTMLDivElement>(null);
  const compareButtonRef = useRef<HTMLSpanElement>(null);
  const [isCompareOpen, setIsCompareOpen] = useState(false);
  const [isLensCollapsed, setIsLensCollapsed] = useState(false);
  const [compareTarget, setCompareTarget] = useState<CompareTarget | null>(null);
  const canReadAloud = useCanReadAloud();
  const compareFollow = useLayoutStore((st) => st.compareFollow);
  const setCompareFollow = useLayoutStore((st) => st.setCompareFollow);
  const [isFollowPaused, setIsFollowPaused] = useState(false);
  const [area, setArea] = useState<ReadingArea | null>(null);
  const compareLayout = useLayoutStore((st) => st.compareLayout);
  const shareBeside = useLayoutStore((st) => st.compareShareBeside);
  const shareStacked = useLayoutStore((st) => st.compareShareStacked);
  const setCompareShare = useLayoutStore((st) => st.setCompareShare);
  // Distilled: short facts, left of the Lens Reading or in its place. Not while editing: they lead to its sentences.
  const distilledButtonRef = useRef<HTMLSpanElement>(null);
  const [isDistilledOpen, setIsDistilledOpen] = useState(false);
  const [chosenFact, setChosenFact] = useState<{ chapterId: string; index: number } | null>(null);
  const distilledShown = isDistilledOpen && area !== null && !isEditing && (isSmartChapterLoading || smartChapter?.status === 'generated');
  const { distilled, distilledWidth, arrangement, rest } = area
    ? pickColumns(area, compareLayout, distilledShown)
    : { distilled: 'none' as const, distilledWidth: 0, arrangement: 'beside' as const, rest: null };
  const compareShown = isCompareOpen && rest !== null;
  const compareSize = compareShown ? paneSize(rest, arrangement, arrangement === 'beside' ? shareBeside : shareStacked) : 0;
  // Beside the original the column can be too narrow for the top row's words: icons only, as on a phone.
  const rowLabel = rest && (compareShown || distilledShown) && (rest.width - (arrangement === 'beside' ? compareSize : 0)) / rest.rem - (isNotesOpen && !compareShown ? NOTES_REM : 0) < 40 ? 'sr-only' : 'max-sm:sr-only';
  const compareBlock = arrangement === 'stacked' ? compareSize : 0;
  const holdPlace = useKeepPlace(columnRef, `${compareSize}:${arrangement}:${distilledWidth}`);

  const smartStatus = smartChapter?.status;
  const isGenerated = smartStatus === 'generated';

  // 3a. Record opened_at on mount of a generated smart chapter (fire-and-forget)
  const hasFiredOpenedRef = useRef<string | null>(null);

  useEffect(() => {
    if (isGenerated && smartChapter && hasFiredOpenedRef.current !== smartChapter.id) {
      hasFiredOpenedRef.current = smartChapter.id;
      apiClient(`/api/smart-chapters/${smartChapter.id}/progress`, {
        method: 'POST',
        body: JSON.stringify({ status: 'opened' }),
      }).catch((err) => {
        console.error('[ReaderRoute] Failed to record chapter opened:', err);
      });
    }
  }, [isGenerated, smartChapter?.id]);

  /** Which text the reader is scrolling. The other one is moved to match and must not answer back. */
  const leading = useRef<'lens' | 'original'>('lens');
  /** Where a fact of the distilled version put the page: its reader has not read the text up to there. */
  const factPut = useRef(-1);
  const isLensReplaced = useRef(false);
  isLensReplaced.current = distilled === 'instead';

  // 3b. IntersectionObserver on the last CanonicalBlock container
  const hasFiredReadRef = useRef<boolean>(false);

  useEffect(() => {
    hasFiredReadRef.current = Boolean(smartChapter?.readAt);
  }, [chapterId, smartChapter?.readAt]);

  useEffect(() => {
    if (!isGenerated || !smartChapter || smartChapter.readAt || hasFiredReadRef.current) {
      return;
    }

    const targetEl = document.querySelector('[data-last-canonical-block="true"]');
    if (!targetEl) return;

    let isEndSeen = false;
    // Not while the original leads (Compare, Follow): its reader has not read this text.
    const markIfRead = () => {
      if (!isEndSeen || window.scrollY <= 200 || hasFiredReadRef.current || leading.current === 'original') return;
      if (isLensReplaced.current || Math.abs(window.scrollY - factPut.current) < 2) return;
      hasFiredReadRef.current = true;
      observer.disconnect();
      updateProgress.mutate({
        smartChapterId: chapterId,
        status: 'read',
        source: 'scroll',
      });
    };
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) isEndSeen = entry.isIntersecting && entry.intersectionRatio >= 0.8;
        markIfRead();
      },
      // What is behind the original text (Compare, above and below) has not been seen.
      { threshold: 0.8, rootMargin: `0px 0px -${compareBlock}px 0px` }
    );

    observer.observe(targetEl);
    window.addEventListener('scroll', markIfRead, { passive: true });

    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', markIfRead);
    };
  }, [isGenerated, smartChapter?.id, smartChapter?.readAt, chapterId, updateProgress, compareBlock]);

  // Auto-scroll to top on chapter change with restoration support (TASK 1)
  useEffect(() => {
    if (chapterId) {
      const scrollKey = `smart_scroll_${chapterId}`;
      const savedScroll = sessionStorage.getItem(scrollKey);
      if (savedScroll) {
        const y = Number(savedScroll);
        if (y > 0) {
          const timer = setTimeout(() => {
            window.scrollTo({ top: y, behavior: 'auto' });
            sessionStorage.removeItem(scrollKey);
          }, 80);
          return () => clearTimeout(timer);
        }
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [chapterId]);

  const measureArea = () => {
    const root = rootRef.current;
    if (!root) return;
    const next: ReadingArea = {
      width: root.offsetWidth,
      height: window.innerHeight - (document.querySelector('.shell-band')?.getBoundingClientRect().bottom ?? 0),
      rem: parseFloat(getComputedStyle(document.documentElement).fontSize) || 16,
    };
    setArea((cur) => (cur && cur.width === next.width && cur.height === next.height && cur.rem === next.rem ? cur : next));
  };
  // The window, the sidebar and the text size all change the room there is.
  useEffect(() => {
    if ((!isCompareOpen && !isDistilledOpen) || !rootRef.current) return;
    const onChange = () => {
      holdPlace();
      measureArea();
    };
    const sizes = new ResizeObserver(onChange);
    sizes.observe(rootRef.current);
    window.addEventListener('resize', onChange);
    return () => {
      sizes.disconnect();
      window.removeEventListener('resize', onChange);
    };
  }, [isCompareOpen, isDistilledOpen, holdPlace]);

  // Read aloud and note jumps centre their words in the part of the page that is not covered.
  useEffect(() => {
    document.documentElement.style.scrollPaddingBottom = compareBlock ? `${compareBlock}px` : '';
    return () => {
      document.documentElement.style.scrollPaddingBottom = '';
    };
  }, [compareBlock]);

  // With the Lens Reading hidden under the pane, focus and screen readers must not reach it.
  const lensHidden = (compareShown && isLensCollapsed) || distilled === 'instead';
  useLayoutEffect(() => {
    for (const el of [columnRef.current, chapterBarRef.current]) el?.toggleAttribute('inert', lensHidden);
  });

  const lensBlocks = useMemo(
    () => ((smartChapter?.metadata as Record<string, unknown> | null | undefined)?.canonicalBlocks as CanonicalBlock[] | undefined) ?? [],
    [smartChapter?.metadata],
  );
  const { provenance, isLoading: isProvenanceLoading } = useProvenance(isGenerated ? smartChapter?.id : null);

  // Only the newest request may answer: the reader can choose another link while one is looked up.
  const targetRequest = useRef(0);
  const goToSource = (chunkIds: string[], sourceChapterId?: string | null) => {
    const request = ++targetRequest.current;
    if (chunkIds.length === 0) {
      setCompareTarget({ chapterId: null, blockIds: [] });
      return;
    }
    void findSourceTarget(chunkIds, sourceChapterId ?? null).then((target) => {
      if (request === targetRequest.current) setCompareTarget(target);
    });
  };

  const openCompare = () => {
    if (isCompareOpen) return;
    holdPlace();
    measureArea();
    setIsLensCollapsed(false);
    setIsCompareOpen(true);
  };
  const closeCompare = () => {
    holdPlace();
    targetRequest.current += 1;
    setIsCompareOpen(false);
    setCompareTarget(null);
    requestAnimationFrame(() => compareButtonRef.current?.querySelector('button')?.focus({ preventScroll: true }));
  };

  const openDistilled = () => {
    holdPlace();
    measureArea();
    setIsDistilledOpen(true);
  };
  const closeDistilled = () => {
    holdPlace();
    clearFactMark();
    setIsDistilledOpen(false);
    requestAnimationFrame(() => distilledButtonRef.current?.querySelector('button')?.focus({ preventScroll: true }));
  };
  const clearFactMark = () => {
    columnRef.current?.querySelectorAll('[data-from-fact]').forEach((el) => el.removeAttribute('data-from-fact'));
  };
  /** Takes the Lens Reading to the sentences a fact was made from, and marks them. */
  const goToFact = (fact: DistilledFact, index: number) => {
    const isReplaced = distilled === 'instead';
    setChosenFact({ chapterId, index });
    // The Lens Reading has to be on show, at its own width, before its sentences can be found.
    if (isReplaced) flushSync(() => setIsDistilledOpen(false));
    if (lensHidden && isLensCollapsed) flushSync(() => setIsLensCollapsed(false));
    clearFactMark();
    const blocks = Array.from(columnRef.current?.querySelectorAll<HTMLElement>('[id^="sblk-"]') ?? []);
    let first: { el: HTMLElement; block: number; sentence: number | null } | null = null;
    for (const { block: id, k } of fact.from) {
      const at = lensBlocks.findIndex((b, i) => (b.id || `lp-i${i}`) === id);
      const block = blocks.find((el) => Number(el.id.slice(el.id.lastIndexOf('-') + 1)) === at);
      if (at < 0 || !block) continue;
      const sentence = k === null ? null : block.querySelectorAll<HTMLElement>('.sentence-span')[k] ?? null;
      const el = sentence ?? block;
      el.setAttribute('data-from-fact', '');
      if (!first || el.compareDocumentPosition(first.el) & Node.DOCUMENT_POSITION_FOLLOWING) first = { el, block: at, sentence: sentence ? k : null };
    }
    if (!first) {
      toast.info('The sentence this fact came from is not in the Lens Reading any more.');
      return;
    }
    const box = first.el.getBoundingClientRect();
    const band = document.querySelector('.shell-band')?.getBoundingClientRect().bottom ?? 0;
    const floor = window.innerHeight - compareBlock - (chapterBarRef.current?.offsetHeight ?? 0);
    const middle = window.scrollY + box.top + Math.min(box.height, floor - band) / 2 - (band + floor) / 2;
    // With Follow on, the height at which the original comes level with the sentence.
    const level = isFollowing && first.sentence !== null ? sentences.lensTopFor({ block: first.block, first: first.sentence, last: first.sentence }) : null;
    if (isFollowing) resetFollow();
    const room = document.documentElement.scrollHeight - window.innerHeight;
    factPut.current = Math.min(room, Math.max(0, level ?? middle));
    window.scrollTo({ top: factPut.current, behavior: 'instant' });
    if (isReplaced) requestAnimationFrame(() => distilledButtonRef.current?.querySelector('button')?.focus({ preventScroll: true }));
  };

  /**
   * Finds the Lens block being read at a scroll position of the page. The reading line is at the
   * top of the page at the start of the chapter and at the bottom at its end, so every block gets
   * its turn.
   */
  const measureLens = () => {
    const top = (document.querySelector('.shell-band')?.getBoundingClientRect().bottom ?? 0) + 48;
    const bottom = window.innerHeight - compareBlock - (chapterBarRef.current?.offsetHeight ?? 0);
    const room = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const boxes = Array.from(columnRef.current?.querySelectorAll<HTMLElement>('[id^="sblk-"]') ?? [], (el) => {
      const box = el.getBoundingClientRect();
      return { index: Number(el.id.slice(el.id.lastIndexOf('-') + 1)) || 0, top: box.top + window.scrollY, height: box.height };
    });
    const blockAt = (y: number) => {
      const share = room > 0 ? Math.min(1, Math.max(0, y / room)) : 0;
      const line = y + top + share * Math.max(0, bottom - top);
      const box = boxes.find((b) => b.top + b.height > line) ?? boxes[boxes.length - 1];
      return { index: box?.index ?? 0, into: box && box.height > 0 ? Math.min(1, Math.max(0, (line - box.top) / box.height)) : 0 };
    };
    return { room, blockAt };
  };
  const readingPlace = () => measureLens().blockAt(window.scrollY);

  // Follow (lib/compareFollow). Without a path (an older bundle) it goes from passage to passage.
  const originalRef = useRef<HTMLDivElement>(null);
  const originalBook = useRef<OriginalBookHandle>(null);
  const { chapters: originalChapters } = useOriginalChapters(compareShown ? bookId ?? '' : '');
  const originalOrder = useMemo(() => originalChapters.filter((c) => c.canonicalBlocks?.length).map((c) => c.id), [originalChapters]);
  const reducedMotion = useReducedMotion();
  const { coverage, isLoading: isCoverageLoading } = useSourceCoverage(compareShown && isGenerated ? smartChapter?.id ?? null : null);
  const followPath = useMemo(() => buildFollowPath(coverage, lensBlocks, provenance?.paragraphs ?? [], originalOrder), [coverage, lensBlocks, provenance, originalOrder]);
  const isFollowing = compareShown && compareFollow && !isFollowPaused && !isLensCollapsed && !isEditing;
  // Sentence by sentence (lib/compareSentences), once the chapter has such links.
  const linkSearch = useSentenceLinks(compareShown && isGenerated ? smartChapter?.id ?? null : null, lacksAnchors(provenance?.paragraphs ?? []));
  const links = useMemo(
    () => (compareShown ? sentenceLinks(lensBlocks, provenance?.paragraphs ?? [], originalChapters.map((c) => ({ id: c.id, blocks: c.canonicalBlocks ?? [] }))) : []),
    [compareShown, lensBlocks, provenance, originalChapters],
  );
  const sentenceBlocks = useMemo(() => new Set(links.map((l) => `${l.chapterId}\n${l.blockId}`)), [links]);
  const unlinkedBlocks = useMemo(
    () => new Set(unlinkedStops(coverage, sentenceBlocks).flatMap((s) => s.blockIds.map((b) => `${s.chapterId}\n${b}`))),
    [coverage, sentenceBlocks],
  );
  const sentences = useSentenceFollow({
    links, path: followPath, unlinked: unlinkedBlocks, columnRef, chapterBarRef, scrollerRef: originalRef, bookRef: originalBook, arrangement, compareBlock,
  });
  // While the original leads it stays in the stretch it was in; Previous and Next go on from its ends.
  const stretches = useMemo(
    () => stretchesOf(originalOrder, new Set([...(followPath?.stops.map((s) => s.chapterId) ?? []), ...links.filter((l) => l.way === 'level').map((l) => l.chapterId)])),
    [originalOrder, followPath, links],
  );
  const stretch = useRef<string[] | null>(null);
  const limits = useRef<{ min: number; max: number } | null>(null);
  /** The end of the stretch the original stopped at: 1 the last, -1 the first. */
  const [followEdge, setFollowEdge] = useState<1 | -1 | 0>(0);
  const heldLink = useRef<SentenceLink | null>(null); // the source that was opened is this sentence's
  const lastRead = useRef(''); // what the original last went to by itself
  const heldBlock = useRef<number | null>(null); // a source was opened from here: stay with it until the next block
  const lensPut = useRef(-1); // where the original last put the page
  const isPlaced = useRef(false); // the original has been put level since it was opened
  /** How far the text that follows was from level when the reader scrolled on from a source, and how much of that is left (1 to 0). */
  const slack = useRef<{ part: string; by: number; from: number; over: number; left: number } | null>(null);
  const slackAt = (part: string, at: number) => {
    const s = slack.current;
    if (!s || s.part !== part) return 0;
    s.left = Math.min(s.left, Math.max(0, 1 - Math.abs(at - s.from) / s.over));
    return s.by * s.left;
  };

  /**
   * The scroll positions that belong together in the stretch of the original that goes with the
   * text that leads; null until the original is here, or when it is scrolled to a chapter this
   * Lens chapter was not made from.
   */
  const measureTrack = (lead: 'lens' | 'original') => {
    const scroller = originalRef.current;
    const book = originalBook.current;
    if (!scroller || !book) return null;
    if (sentences.isReady) {
      const measured = sentences.measure();
      return measured && { scroller, book, part: 'sentences', track: measured.track, chapterId: measured.chapterId };
    }
    if (!followPath) return null;
    const { room, blockAt } = measureLens();
    const placeAt = (y: number) => {
      const { index, into } = blockAt(y);
      return followPlace(followPath, index, into);
    };
    const part = lead === 'lens' ? followPart(followPath, placeAt(window.scrollY)) : partOfChapter(followPath, book.chapter());
    const scrollTopFor = part && followScroller(followPath, part, scroller.clientHeight, book.boxOf);
    if (!part || !scrollTopFor) return null;
    return { scroller, book, part, chapterId: followChapter(followPath, placeAt(window.scrollY)), track: buildFollowTrack(followPath, part, room, placeAt, scrollTopFor) };
  };

  /** Puts the original level with the Lens Reading, once its text is here. */
  const placeOriginal = () => {
    if (leading.current === 'original') return;
    const measured = measureTrack('lens');
    if (!measured) return;
    const level = originalTopFor(measured.track, window.scrollY);
    if (level === null) return;
    const top = level + slackAt(measured.part, window.scrollY);
    isPlaced.current = true;
    measured.book.scrollTo(top, measured.chapterId);
  };

  /** Puts the Lens Reading level with the original, while the reader scrolls that. */
  const placeLens = () => {
    const measured = measureTrack('original');
    const level = measured && lensTopFor(measured.track, measured.scroller.scrollTop);
    if (!measured || level === null) return;
    const top = level + slackAt(measured.part, measured.scroller.scrollTop);
    if (Math.abs(top - window.scrollY) < 1) return;
    window.scrollTo({ top, behavior: 'instant' });
    lensPut.current = window.scrollY;
  };
  /** Forgets the stretch: the Lens Reading leads. */
  const freeOriginal = () => {
    stretch.current = null;
    limits.current = null;
    setFollowEdge(0);
  };
  const measureLimits = () => {
    if (!stretch.current) return null;
    if (sentences.isReady) return sentences.limitsOf(stretch.current);
    const track = measureTrack('original')?.track;
    return track && track.length > 1 ? { min: track[0][1], max: track[track.length - 1][1] } : null;
  };
  const isTouched = useRef(false); // the original was last scrolled with a finger
  const glideStop = useRef(0);
  /** Ends a finger's glide: it would go on against us, and the text would shake. */
  const stopGlide = (scroller: HTMLElement) => {
    window.clearTimeout(glideStop.current);
    scroller.style.overflowY = 'hidden';
    glideStop.current = window.setTimeout(() => {
      scroller.style.overflowY = '';
    }, GLIDE_STOP_MS);
  };
  /** Stops the original at the ends of its stretch. */
  const keepInStretch = () => {
    const scroller = originalRef.current;
    if (!scroller || leading.current !== 'original' || heldBlock.current !== null || !stretch.current) return;
    limits.current = measureLimits() ?? limits.current;
    if (!limits.current) return;
    const { min, max } = limits.current;
    const top = Math.min(max, Math.max(min, scroller.scrollTop));
    if (Math.abs(top - scroller.scrollTop) >= 1) {
      if (isTouched.current) stopGlide(scroller);
      scroller.scrollTop = top;
    }
    setFollowEdge(top >= max - 1 ? 1 : top <= min + 1 ? -1 : 0);
  };
  /** Back to the Lens Reading leading, as when Compare opens. */
  const resetFollow = () => {
    freeOriginal();
    lastRead.current = '-';
    heldBlock.current = null;
    heldLink.current = null;
    leading.current = 'lens';
    isPlaced.current = false;
    slack.current = null;
  };
  /** The reader scrolls on by hand from a source that was opened: Follow goes on from there, easing back to level. */
  const releaseSource = (lead: 'lens' | 'original') => {
    if (heldBlock.current === null) return;
    heldBlock.current = null;
    heldLink.current = null;
    isPlaced.current = true;
    const measured = measureTrack(lead);
    if (!measured) return;
    const { part, track, scroller } = measured;
    const level = lead === 'lens' ? originalTopFor(track, window.scrollY) : lensTopFor(track, scroller.scrollTop);
    if (level === null) return;
    // A source in quite another part of the book: Follow goes straight back.
    if (lead === 'lens' && Math.abs(scroller.scrollTop - level) > SLACK_SCREENS * scroller.clientHeight) return;
    slack.current = lead === 'lens'
      ? { part, by: scroller.scrollTop - level, from: window.scrollY, over: window.innerHeight / 4, left: 1 }
      : { part, by: window.scrollY - level, from: scroller.scrollTop, over: scroller.clientHeight, left: 1 };
  };
  const releaseSourceRef = useRef(releaseSource);
  releaseSourceRef.current = releaseSource;
  const placeOriginalRef = useRef(placeOriginal);
  placeOriginalRef.current = placeOriginal;
  const paintSentences = () => {
    // A source opened from a chip shows its passages, not one sentence.
    if (!isFollowing || (heldBlock.current !== null && !heldLink.current)) sentences.clear();
    else sentences.paint(leading.current, heldLink.current);
  };
  const paintRef = useRef(paintSentences);
  paintRef.current = paintSentences;
  const onPlaceOriginal = useCallback(() => {
    placeOriginalRef.current();
    paintRef.current();
  }, []);

  /** Takes the original to what is being read, and highlights the passages linked from there. */
  const goToReading = () => {
    if (sentences.isReady) {
      const key = `sentences:${chapterId}`;
      if (key !== lastRead.current) {
        lastRead.current = key;
        targetRequest.current += 1;
        setCompareTarget({ chapterId: null, blockIds: [], follow: true });
      }
      placeOriginal();
      return;
    }
    const { index, into } = readingPlace();
    const chunkIds = chunksForLensBlock(lensBlocks, index, provenance?.paragraphs ?? []);
    if (!followPath) {
      if (chunkIds.join() === lastRead.current) return;
      lastRead.current = chunkIds.join();
      goToSource(chunkIds);
      return;
    }
    const chapter = followChapter(followPath, followPlace(followPath, index, into));
    const key = `${chapter}:${chunkIds.join()}`;
    if (key !== lastRead.current) {
      lastRead.current = key;
      targetRequest.current += 1; // a passage still being looked up must not take over
      const blockIds = (coverage?.passages ?? [])
        .filter((p) => chunkIds.includes(p.id))
        .flatMap((p) => p.chapters.filter((c) => c.id === chapter).flatMap((c) => c.blockIds));
      setCompareTarget({ chapterId: chapter, blockIds, follow: true });
    }
    placeOriginal();
  };

  // Opened without a link, or moved on to another chapter: start at what is being read.
  const targetChapter = useRef<string | null>(null);
  useEffect(() => {
    if (!isCompareOpen) {
      targetChapter.current = null;
      return;
    }
    if (targetChapter.current === chapterId || isProvenanceLoading || isCoverageLoading || smartChapter?.id !== chapterId) return;
    targetChapter.current = chapterId;
    resetFollow();
    setIsFollowPaused(false);
    goToReading();
  }, [isCompareOpen, chapterId, isProvenanceLoading, isCoverageLoading, smartChapter?.id, lensBlocks, provenance, followPath]);

  // Follow: as either text scrolls, the other keeps pace with it.
  useEffect(() => {
    if (!isFollowing) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      if (targetChapter.current !== chapterId) return;
      if (heldBlock.current !== null) {
        if (readingPlace().index === heldBlock.current) {
          paintRef.current();
          return;
        }
        heldBlock.current = null;
        heldLink.current = null;
      }
      goToReading();
      paintRef.current();
    };
    const queue = () => {
      frame = frame || requestAnimationFrame(update);
    };
    const onScroll = () => {
      // A page that got shorter is moved up by the browser: that is not the reader scrolling it.
      const room = document.documentElement.scrollHeight - window.innerHeight;
      if (leading.current === 'original' && lensPut.current > room + 1 && window.scrollY >= room - 1) lensPut.current = window.scrollY;
      // Any other move of the page but our own means the Lens Reading leads again.
      if (Math.abs(window.scrollY - lensPut.current) > 1) {
        leading.current = 'lens';
        freeOriginal();
      }
      queue();
    };
    let lensFrame = 0;
    const onOriginalScroll = () => {
      keepInStretch();
      lensFrame = lensFrame || requestAnimationFrame(() => {
        lensFrame = 0;
        if (leading.current === 'original') placeLens();
        paintRef.current();
      });
    };
    // Stopped before it moves, where the browser allows it: put back afterwards, the text would shake.
    const onOriginalWheel = (e: WheelEvent) => {
      isTouched.current = false;
      const edge = limits.current;
      if (!edge || !original || leading.current !== 'original' || e.ctrlKey || e.deltaY === 0 || !e.cancelable) return;
      const room = e.deltaY > 0 ? edge.max - original.scrollTop : original.scrollTop - edge.min;
      if (room >= Math.abs(e.deltaY) && room > 1) return;
      e.preventDefault();
      if (room > 1) original.scrollTop = e.deltaY > 0 ? edge.max : edge.min;
    };
    let touchY: number | null = null; // until the finger's first move says which way it goes
    const onOriginalTouchStart = (e: TouchEvent) => {
      isTouched.current = true;
      touchY = e.touches.length === 1 ? e.touches[0].clientY : null;
    };
    const onOriginalTouchMove = (e: TouchEvent) => {
      const edge = limits.current;
      if (touchY === null || !original) return;
      const by = touchY - e.touches[0].clientY;
      if (by === 0) return;
      touchY = null;
      if (!edge || leading.current !== 'original' || !e.cancelable) return;
      if (by > 0 ? original.scrollTop >= edge.max - 1 : original.scrollTop <= edge.min + 1) e.preventDefault();
    };
    queue();
    const original = originalRef.current;
    original?.addEventListener('touchstart', onOriginalTouchStart, { passive: true });
    original?.addEventListener('touchmove', onOriginalTouchMove, { passive: false });
    original?.addEventListener('wheel', onOriginalWheel, { passive: false });
    window.addEventListener('scroll', onScroll, { passive: true });
    original?.addEventListener('scroll', onOriginalScroll, { passive: true });
    const sizes = new ResizeObserver(queue);
    if (original) sizes.observe(original);
    return () => {
      window.removeEventListener('scroll', onScroll);
      original?.removeEventListener('scroll', onOriginalScroll);
      original?.removeEventListener('wheel', onOriginalWheel);
      original?.removeEventListener('touchstart', onOriginalTouchStart);
      original?.removeEventListener('touchmove', onOriginalTouchMove);
      window.clearTimeout(glideStop.current);
      if (original) original.style.overflowY = '';
      cancelAnimationFrame(lensFrame);
      sizes.disconnect();
      cancelAnimationFrame(frame);
      sentences.clear();
    };
  }, [isFollowing, chapterId, lensBlocks, provenance, coverage, followPath, links, compareBlock, reducedMotion]);
  // A source stays on show until the reader scrolls by hand. (The page also scrolls by itself, when the pane opens.)
  useEffect(() => {
    if (!isFollowing) return;
    const onHand = (e: Event) => {
      const at = e.target instanceof Element ? e.target : null;
      if (at?.closest('.compare-pane, .distilled-pane, [role="dialog"], input, textarea, select')) return;
      if (e instanceof WheelEvent && (e.ctrlKey || e.deltaY === 0)) return;
      if (e instanceof KeyboardEvent && !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) return;
      releaseSourceRef.current('lens');
    };
    const events = ['wheel', 'touchmove', 'keydown'] as const;
    events.forEach((n) => window.addEventListener(n, onHand, { passive: true }));
    return () => events.forEach((n) => window.removeEventListener(n, onHand));
  }, [isFollowing]);
  /** The reader scrolls the original. Before it is level it moves alone. */
  const leadWithOriginal = () => {
    if (!isFollowing || (!followPath && !sentences.isReady)) return;
    releaseSource('original');
    if (!isPlaced.current || leading.current === 'original') return;
    leading.current = 'original';
    lensPut.current = window.scrollY;
    const shown = originalBook.current?.chapter();
    stretch.current = stretches.find((s) => shown != null && s.includes(shown)) ?? null;
    limits.current = measureLimits();
  };
  /** The Lens chapter after (1) or before (-1) this one. */
  const lensNeighbour = (direction: 1 | -1) => {
    const at = smartChapters.findIndex((c) => c.id === chapterId);
    return at < 0 ? undefined : smartChapters[at + direction];
  };
  /** The first sentence linked to the nearest chapter of the original after (1) or before (-1) this one. */
  const linkBeyond = (shown: string, direction: 1 | -1): SentenceLink | undefined => {
    const order = originalChapters.map((c) => c.id);
    const here = order.indexOf(shown);
    const beyond = sentences.level.filter((l) => (order.indexOf(l.chapterId) - here) * direction > 0);
    const chapter = (direction > 0 ? beyond[0] : beyond[beyond.length - 1])?.chapterId;
    return beyond.find((l) => l.chapterId === chapter);
  };
  /** Stopped at an end, all of the stretch has been seen, however short its last chapter is. */
  const stepsFrom = (shown: string, direction: 1 | -1): string => {
    const chapters = followEdge === direction ? stretch.current : null;
    return chapters ? chapters[direction > 0 ? chapters.length - 1 : 0] : shown;
  };
  /** To the source of a sentence that is not on the way through the original. */
  const goToSentence = (link: SentenceLink) => {
    resetFollow();
    heldBlock.current = readingPlace().index;
    heldLink.current = link;
    targetRequest.current += 1;
    setCompareTarget({ chapterId: link.chapterId, blockIds: [link.blockId], sentence: link });
  };
  /**
   * Previous and Next in the original, with Follow on: the next chapter of the original this Lens
   * chapter draws on, or else the next Lens chapter, as in the Reader's own bar.
   */
  const stepBoth = (direction: 1 | -1, onShow: string) => {
    const shown = stepsFrom(onShow, direction);
    if (sentences.isReady) {
      const link = linkBeyond(shown, direction);
      const top = link && sentences.lensTopFor(link);
      if (typeof top === 'number') {
        resetFollow();
        window.scrollTo({ top, behavior: 'instant' });
        goToReading();
        paintSentences();
        return;
      }
      const next = lensNeighbour(direction);
      if (next) handleNavigate(next.id);
      return;
    }
    if (!followPath) return;
    const { room, blockAt } = measureLens();
    const placeAt = (y: number) => {
      const { index, into } = blockAt(y);
      return followPlace(followPath, index, into);
    };
    const from = leading.current === 'original' ? shown : followChapter(followPath, placeAt(window.scrollY));
    const top = lensTopOfChapterBeyond(followPath, from, room, placeAt, direction);
    if (top === null) {
      const next = lensNeighbour(direction);
      if (next) handleNavigate(next.id);
      return;
    }
    resetFollow();
    window.scrollTo({ top, behavior: 'instant' });
    goToReading();
  };
  const setFollow = (on: boolean) => {
    resetFollow();
    setIsFollowPaused(false);
    setCompareFollow(on);
  };

  // "Open in original text" on a source card. Multi-source paragraphs send every passage, and all
  // of them are highlighted (5.8.0h).
  const handleNavigateToSource = (chunkIds: string[], sourceChapterId?: string | null) => {
    const ids = chunkIds.filter((id) => typeof id === 'string' && id.length > 0);
    if (ids.length === 0) return;
    targetChapter.current = chapterId;
    resetFollow();
    heldBlock.current = readingPlace().index;
    if (!isCompareOpen) setIsFollowPaused(false);
    openCompare();
    goToSource(ids, sourceChapterId);
  };

  // The original (source) text of the whole book, in the Research view.
  const handleOpenOriginal = (sourceChapterId?: string | null) => {
    // The place is saved for the full-width page the reader comes back to.
    if (isCompareOpen) flushSync(closeCompare);
    sessionStorage.setItem(`smart_scroll_${chapterId}`, String(window.scrollY));
    navigate(`/research/${bookId}${sourceChapterId ? `?chapter=${encodeURIComponent(sourceChapterId)}` : ''}`, {
      state: { returnTo: `/read/${bookId}/${chapterId}` },
    });
  };

  const hasOutline = Boolean(outline);

  const [generating, setGenerating] = useState(false);
  const [batchTotal, setBatchTotal] = useState(0);

  useEffect(() => {
    if (!generating) return;
    const t = setTimeout(() => {
      console.warn('[Editorial] generating flag held > 5min, clearing');
      setGenerating(false);
    }, 5 * 60 * 1000);
    return () => clearTimeout(t);
  }, [generating]);

  const generateOutline = useGenerateOutline(bookId);
  const synthesizeNext = useSynthesizeNext(bookId);

  const {
    synthesized: progressSynthesized,
    total: progressTotal,
  } = useEditorialProgress(bookId, generating);

  const remaining = Math.max(0, (outlineChapterCount ?? 0) - (synthesizedCount ?? 0));

  const handleBeginSmartReading = async () => {
    if (generating) return;
    try {
      setGenerating(true);
      await generateOutline.mutateAsync();
      await synthesizeNext.mutateAsync({ count: 3 });
    } catch (err) {
      console.error('[Editorial] generation failed', err);
      toast.error(errorMessage(err, 'The Lens Reading could not be started. Check the language model in Settings, then try again.'));
    } finally {
      setGenerating(false);
      setBatchTotal(0);
      refetchSmartChapter();
      refetchSmartList();
      refetchEditorial();
      try {
        window.dispatchEvent(new CustomEvent('dunnelens:books-changed'));
      } catch {}
    }
  };

  const handleGenerate = async (count: number) => {
    if (generating) return;
    try {
      setGenerating(true);
      setBatchTotal(count);
      await synthesizeNext.mutateAsync({ count });
    } catch (err) {
      console.error('[Editorial] synthesize failed', err);
      toast.error(errorMessage(err, 'The next chapters could not be compressed. Check the language model in Settings, then try again.'));
    } finally {
      setGenerating(false);
      setBatchTotal(0);
      refetchSmartChapter();
      refetchSmartList();
      refetchEditorial();
      try {
        window.dispatchEvent(new CustomEvent('dunnelens:books-changed'));
      } catch {}
    }
  };

  const isLoading = isSmartListLoading || isSmartChapterLoading;
  const isError = isSmartListError || isSmartChapterError;
  const error = smartChapterError || smartListError;

  const handleNavigate = (newChapterId: string) => {
    navigate(`/read/${bookId}/${newChapterId}`);
  };

  // Custom Re-synthesis state & mutation (TASK 3)
  const customResynthesize = useCustomResynthesizeChapter(bookId);
  const [isResynthesizeModalOpen, setIsResynthesizeModalOpen] = useState(false);
  const [customInstruction, setCustomInstruction] = useState('');

  // Editing the Lens Reading (chunk 4a): edit mode and the chapter's history.
  const copiedTextLayout = useLayoutStore((st) => st.copiedTextLayout);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  useEffect(() => {
    setIsEditing(false);
    setIsHistoryOpen(false);
  }, [chapterId]);

  // Read aloud opens on demand; the Listen button shows it pressed while the player is open.
  const readerViewRef = useRef<ReaderViewHandle>(null);
  const { annotations, readOnly: annotationsReadOnly } = useAnnotations(bookId);
  const annotationActions = useAnnotationActions(bookId);
  const jumpToAnnotation = (a: Annotation) => {
    if (a.smartChapterId === chapterId && scrollToAnnotation(a.id)) return;
    setPendingAnnotationJump(a.id);
    if (a.smartChapterId !== chapterId) navigate(`/read/${bookId}/${a.smartChapterId}`);
  };

  const handleCustomResynthesize = async (confirmReplaceEdits = false) => {
    if (!smartChapter || customResynthesize.isPending) return;
    try {
      await customResynthesize.mutateAsync({
        chapterId: smartChapter.id,
        customInstruction: customInstruction.trim() || undefined,
        confirmReplaceEdits,
      });
      setIsResynthesizeModalOpen(false);
      refetchSmartChapter();
      refetchSmartList();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      console.error('[ReaderRoute] Custom re-synthesis failed:', err);
    }
  };

  // Keyboard navigation across smart chapters
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      // With a modifier, arrows extend a selection (Shift, Shift+Option) or are the system's own;
      // while editing, leaving the chapter would drop the draft.
      if (e.shiftKey || e.altKey || e.metaKey || e.ctrlKey || isEditing) return;
      // A key meant for an open dialog, popover or menu (or already used by one) stays there.
      if (e.defaultPrevented || isOverlayOpen()) return;

      if (e.key === 'ArrowLeft') {
        const idx = smartChapters.findIndex((c) => c.id === chapterId);
        if (idx > 0) {
          e.preventDefault();
          handleNavigate(smartChapters[idx - 1].id);
        }
      } else if (e.key === 'ArrowRight') {
        const idx = smartChapters.findIndex((c) => c.id === chapterId);
        if (idx !== -1 && idx < smartChapters.length - 1) {
          e.preventDefault();
          handleNavigate(smartChapters[idx + 1].id);
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [smartChapters, chapterId, bookId, isEditing]);

  useEffect(() => {
    const handleBooksChanged = () => {
      refetchSmartList();
      refetchSmartChapter();
      refetchEditorial();
    };
    window.addEventListener('dunnelens:books-changed', handleBooksChanged);
    return () => {
      window.removeEventListener('dunnelens:books-changed', handleBooksChanged);
    };
  }, [refetchSmartList, refetchSmartChapter, refetchEditorial]);

  // Not found only when the server said so (the hooks turn a 404 into "no chapter"); any other
  // failure (server down, 500) shows the error with Try again below, not "not found".
  const is404 = isError ? (error as { status?: number } | null)?.status === 404 : !smartChapter;

  if (!isLoading && is404) {
    return (
      <EmptyState
        icon={LensReading}
        title="Chapter not found"
        body="This Lens chapter does not exist any more: it may have been deleted, or the book was compressed again. Go back to the Library and open the book."
        action={{
          label: 'Back to Library',
          icon: ArrowLeft,
          onClick: () => navigate('/'),
        }}
      />
    );
  }

  if (isError) {
    return (
      <div role="alert" className="rounded-lg border border-err/30 bg-err/10 p-6 text-center max-w-lg mx-auto my-12">
        <AlertCircle className="w-8 h-8 text-err mx-auto mb-2" aria-hidden="true" />
        <h2 className="text-ui font-semibold text-ink mb-1">The chapter could not be loaded</h2>
        <p className="text-caption text-ink-muted mb-4">
          {error?.message || 'The library service did not answer. Check that DunneLens is running, then try again.'}
        </p>
        <Button
          size="sm"
          icon={RotateCw}
          onClick={() => {
            refetchSmartList();
            refetchSmartChapter();
          }}
        >
          Try again
        </Button>
      </div>
    );
  }

  if (!isLoading && smartChapters.length === 0) {
    return (
      <EmptyState
        icon={LensReading}
        title="No Lens chapters yet"
        body="This book has no Lens Reading yet, so there is nothing to read here. Open the book to compress its first chapters."
        action={{
          label: 'Open the book',
          icon: ArrowLeft,
          onClick: () => navigate(`/book/${bookId}`),
        }}
      />
    );
  }

  // Canonical blocks from metadata
  const canonicalBlocksFromMeta = (
    (smartChapter?.metadata as Record<string, unknown> | null)?.canonicalBlocks as CanonicalBlock[] | undefined
  ) ?? [];

  // Adapt smart chapter into Chapter and ChapterRepresentation for ReaderView
  const chapterForReader: Chapter | null = smartChapter
    ? {
        id: smartChapter.id,
        number: smartChapter.sequence,
        title: isGenerated && smartChapter.title
          ? (smartChapter.title.startsWith(`Chapter ${smartChapter.sequence}: `)
              ? smartChapter.title
              : `Chapter ${smartChapter.sequence}: ${smartChapter.title}`)
          : `Chapter ${smartChapter.sequence}`,
        wordCount: smartChapter.plannedWordCount || 0,
        status: 'read',
        bookId: smartChapter.bookId || bookId || '',
        content: smartChapter.content || '',
      }
    : null;

  const repForReader: ChapterRepresentation | null = smartChapter
    ? {
        id: smartChapter.id,
        book_id: smartChapter.bookId,
        type: 'SMART_CHAPTER',
        content: smartChapter.content || '',
        metadata: {
          ...(smartChapter.metadata ?? {}),
          canonicalBlocks: canonicalBlocksFromMeta,
        },
        created_at: smartChapter.createdAt,
      }
    : null;

  const pickerChapters = smartChapters.map((sc) => ({
    id: sc.id,
    number: sc.sequence,
    title: sc.status === 'generated' && sc.title
      ? (sc.title.startsWith(`Chapter ${sc.sequence}: `)
          ? sc.title
          : `Chapter ${sc.sequence}: ${sc.title}`)
      : `Chapter ${sc.sequence}`,
    status: sc.status,
  }));

  const reallyRemaining = isGenerated
    ? remaining
    : Math.max(remaining, 1);

  return (
    <div
      ref={rootRef}
      className={`reader-root relative min-h-screen flex flex-col justify-between${isNotesOpen && !compareShown && (distilled !== 'column' || (rest !== null && rest.width >= (NOTES_REM + 30) * rest.rem)) ? ' xl:!pe-[22rem]' : ''}`}
      style={{
        ...(compareShown ? { [arrangement === 'beside' ? '--compare-inline' : '--compare-block']: `${compareSize}px` } : {}),
        ...(distilled === 'column' ? { '--distilled-inline': `${distilledWidth}px` } : {}),
      } as CSSProperties}
    >
      {/* Scroll Progress Indicator */}
      <ScrollProgress />

      {/* Main Reading Canvas */}
      <div ref={columnRef} className={`reader-canvas flex-1 w-full mx-auto px-4 sm:px-6 pt-2 sm:pt-3 pb-24 ${copiedTextLayout === 'beside' && !isEditing ? 'max-w-5xl' : 'max-w-3xl'}`}>
        {/* One quiet row (page-first Reader, 2026-12): back to the book, the chapter picker, then Listen,
            Notes and More. Edit, versions, Compress again, Mark as read, Full screen and the original
            text are in More, so the first line of the chapter sits near the top of the window. */}
        <div className="reader-row flex flex-wrap items-center gap-x-1 gap-y-1 py-1.5 mb-1 border-b border-line/60">
          <Button
            variant="quiet"
            size="sm"
            icon={ArrowLeft}
            aria-label="Back to the book details"
            onClick={() => navigate(`/book/${bookId}`)}
          >
            <span className={rowLabel}>Book</span>
          </Button>
          {pickerChapters.length > 0 && (
            <ChapterPicker size="sm" wordClassName={rowLabel} chapters={pickerChapters} currentId={chapterId} onNavigate={handleNavigate} />
          )}
          <span className="flex-1" aria-hidden="true" />

          {smartChapter && isGenerated && !isEditing && canReadAloud && (
            <Button
              variant="quiet"
              size="sm"
              icon={Headphones}
              pressed={isReadAloudOpen}
              title={isReadAloudOpen ? 'Stop reading aloud and close the player' : 'Read this chapter aloud (Space)'}
              onClick={() => (isReadAloudOpen ? readerViewRef.current?.stopListening() : readerViewRef.current?.startListening())}
            >
              <span className={rowLabel}>Listen</span>
            </Button>
          )}

          {/* Made on the computer; the tablet and phone reader shows what the book was sent with. */}
          {smartChapter && isGenerated && !isEditing && (
            <span ref={distilledButtonRef} className="contents">
              <Button
                variant="quiet"
                size="sm"
                icon={Distilled}
                pressed={isDistilledOpen}
                title={isDistilledOpen ? 'Close the distilled version' : 'Show the main points of this chapter as short facts'}
                onClick={() => (isDistilledOpen ? closeDistilled() : openDistilled())}
              >
                <span className={rowLabel}>Distilled</span>
              </Button>
            </span>
          )}

          {smartChapter && isGenerated && (
            <span ref={compareButtonRef} className="contents">
              <Button
                variant="quiet"
                size="sm"
                icon={SourceText}
                pressed={isCompareOpen}
                title={isCompareOpen ? 'Close the original text' : 'Show the original text with the Lens Reading'}
                onClick={() => (isCompareOpen ? closeCompare() : openCompare())}
              >
                <span className={rowLabel}>Compare</span>
              </Button>
            </span>
          )}

          {/* Highlights and notes (chunk 4b); read-only on the iPad, iPhone and Android reader. */}
          {smartChapter && isGenerated && !isEditing && (
            <Button
              variant="quiet"
              size="sm"
              icon={StickyNote}
              pressed={isNotesOpen}
              title="Your highlights and notes in this book"
              onClick={() => setIsNotesOpen((v) => !v)}
            >
              <span className={rowLabel}>Notes</span>
              {annotations.length > 0 ? <span className="tabular-nums"><span className="max-sm:hidden"> </span>({annotations.length})</span> : null}
            </Button>
          )}

          {smartChapter && (
            <Menu
              label="More"
              menuLabel="More for this chapter"
              icon={MoreHorizontal}
              labelClassName={rowLabel}
              noChevron
              size="sm"
              items={[
                isGenerated && { label: 'Original text', icon: SourceText, onSelect: () => handleOpenOriginal() },
                // Edit the Lens Reading and its history (chunk 4a). Desktop only.
                isGenerated && !isReaderOnly() && {
                  label: isEditing ? 'Stop editing' : 'Edit this chapter',
                  icon: Feather,
                  disabled: customResynthesize.isPending,
                  hint: customResynthesize.isPending ? 'Wait until it is compressed again' : undefined,
                  onSelect: () => setIsEditing((v) => !v),
                },
                isGenerated && !isReaderOnly() && { label: 'Earlier versions', icon: History, onSelect: () => setIsHistoryOpen(true) },
                // The iPad/iPhone reader cannot compress.
                !isReaderOnly() && !isEditing && {
                  label: customResynthesize.isPending ? 'Compressing again…' : 'Compress again…',
                  icon: Wand2,
                  disabled: smartStatus === 'generating' || customResynthesize.isPending,
                  hint: smartStatus === 'generating' ? 'This chapter is being compressed' : undefined,
                  onSelect: () => {
                    // A fresh dialog: no error or "Replace my edits" left from an earlier try or chapter.
                    customResynthesize.reset();
                    setIsResynthesizeModalOpen(true);
                  },
                },
                { kind: 'separator' },
                // On a tablet or phone the marks stay on the device (src-tauri/src/reading_progress.rs).
                isGenerated && {
                  kind: 'check',
                  label: 'Chapter read',
                  checked: Boolean(smartChapter.readAt),
                  disabled: updateProgress.isPending,
                  hint: 'Set on its own when you reach the end',
                  onSelect: () => {
                    if (smartChapter.readAt) {
                      hasFiredReadRef.current = false;
                      updateProgress.mutate({ smartChapterId: smartChapter.id, status: 'unread' });
                    } else {
                      hasFiredReadRef.current = true;
                      updateProgress.mutate({ smartChapterId: smartChapter.id, status: 'read', source: 'button' });
                    }
                  },
                },
                // On iPad and iPhone the app already fills the screen; Focus mode (band) hides the chrome.
                !isReaderOnly() && { kind: 'check', label: 'Full screen', checked: isFullscreen, hint: 'F11', onSelect: toggleFullscreen },
              ]}
            />
          )}
        </div>

        {/* Re-synthesis in flight banner */}
        {customResynthesize.isPending && (
          <div role="status" className="mb-6 p-3 rounded-lg bg-accent-wash border border-accent/40 flex items-center gap-2.5 text-caption text-ink">
            <span className="ui-spinner shrink-0" aria-hidden="true" />
            <span>Compressing this chapter again with your instructions. Every passage keeps its link to the source…</span>
          </div>
        )}

        {/* Content Area */}
        {isLoading || !chapterForReader ? (
          <ReaderSkeleton />
        ) : !isGenerated && smartStatus ? (
          <SmartChapterStatus
            status={smartStatus as 'pending' | 'generating' | 'failed'}
            title={smartChapter.title}
            reason={typeof (smartChapter.metadata as { error?: unknown } | undefined)?.error === 'string' ? ((smartChapter.metadata as { error: string }).error) : null}
            sequence={smartChapter.sequence}
            bookId={bookId}
            onGenerate={handleGenerate}
            busy={generating}
          />
        ) : isEditing && smartChapter ? (
          <LensEditor
            key={`${chapterId}:edit`}
            smartChapterId={smartChapter.id}
            bookId={bookId}
            baseVersion={smartChapter.updatedAt}
            blocks={canonicalBlocksFromMeta}
            onDone={() => {
              setIsEditing(false);
              refetchSmartChapter();
            }}
          />
        ) : (
          <ReaderView
            ref={readerViewRef}
            onReadAloudOpenChange={setIsReadAloudOpen}
            key={`${chapterId}:smart`}
            chapter={chapterForReader}
            representation={repForReader}
            mode="smart"
            fontSize={fontSize}
            align={align}
            onNavigateToSource={handleNavigateToSource}
            onOpenOriginal={openCompare}
            provenanceRepId={smartChapter?.id ?? null}
            smartState={{
              hasOutline,
              remaining: reallyRemaining,
              busy: generating,
              progress:
                generating && progressTotal > 0
                  ? {
                      synthesized: progressSynthesized,
                      total: batchTotal > 0 ? Math.min(progressTotal, synthesizedCount + batchTotal) : progressTotal,
                    }
                  : null,
              onGenerate: handleGenerate,
              onBeginSmartReading: handleBeginSmartReading,
            }}
          />
        )}
      </div>

      {/* Chapter Navigation Bar: always on screen, so the next chapter is at hand wherever the reader is. */}
      {smartChapters.length > 0 && (
        <div ref={chapterBarRef} className="reader-chapter-bar">
          <ChapterNav
            chapters={pickerChapters}
            currentId={chapterId}
            onNavigate={handleNavigate}
          />
        </div>
      )}

      {/* Custom Re-synthesis Modal (TASK 3) */}
      <Modal
        open={isResynthesizeModalOpen}
        onClose={() => setIsResynthesizeModalOpen(false)}
        title={`Compress chapter ${smartChapter?.sequence ?? ''} again`}
        description="The chapter is compressed again from the same source paragraphs. You can add instructions about style or focus."
        size="md"
        footer={
          <>
            <Button variant="quiet" disabled={customResynthesize.isPending} onClick={() => setIsResynthesizeModalOpen(false)}>
              Cancel
            </Button>
            <Button variant="main" icon={Wand2} loading={customResynthesize.isPending} onClick={() => handleCustomResynthesize(false)}>
              {customResynthesize.isPending ? 'Compressing again…' : 'Compress again'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <label htmlFor="custom-resynthesis-prompt" className="block text-ui-sm font-medium text-ink">
            Instructions (optional)
          </label>
          <Textarea
            id="custom-resynthesis-prompt"
            rows={4}
            value={customInstruction}
            onChange={(e) => setCustomInstruction(e.target.value)}
            disabled={customResynthesize.isPending}
            placeholder="For example: use bullet points for lists, and keep every formula."
          />
          <p className="text-caption text-ink-muted">
            Your instructions change how the chapter is written, not what it is written from. Each passage still links to its source paragraph, and the compression limits still apply.
          </p>
          {customResynthesize.isError && isHasEditsError(customResynthesize.error) ? (
            <div role="alert" className="p-2.5 rounded-lg bg-warn/10 border border-warn/40 text-ink text-caption space-y-2">
              <p>
                This chapter has your edits. Compressing it again replaces them with new text; your edited
                version stays in the chapter&rsquo;s History, where you can restore it.
              </p>
              <Button variant="danger" size="sm" icon={Wand2} loading={customResynthesize.isPending} onClick={() => handleCustomResynthesize(true)}>
                Replace my edits
              </Button>
            </div>
          ) : customResynthesize.isError && (
            <div role="alert" className="flex items-start gap-2 p-2.5 rounded-lg bg-err/10 border border-err/30 text-ink text-caption">
              <AlertCircle className="w-4 h-4 shrink-0 text-err" aria-hidden="true" />
              {customResynthesize.error?.message || 'The chapter could not be compressed again. Try again.'}
            </div>
          )}
        </div>
      </Modal>

      {distilledShown && (
        <DistilledPane
          bookId={bookId}
          chapterId={chapterId}
          isInstead={distilled === 'instead'}
          isCovered={distilled === 'instead' && compareShown && isLensCollapsed}
          chosen={chosenFact?.chapterId === chapterId ? chosenFact.index : null}
          onChoose={goToFact}
          onClose={closeDistilled}
        />
      )}

      {compareShown && (
        <ComparePane
          bookId={bookId}
          target={compareTarget}
          arrangement={arrangement}
          share={compareSize / (arrangement === 'beside' ? rest.width : rest.height)}
          onShare={(share) => setCompareShare(arrangement, clampShare(share))}
          onBeforeResize={holdPlace}
          smartChapterId={isGenerated ? smartChapter?.id ?? null : null}
          scrollerRef={originalRef}
          bookRef={originalBook}
          onPlace={onPlaceOriginal}
          follow={isEditing ? null : !compareFollow ? 'off' : isFollowPaused ? 'paused' : 'on'}
          onFollow={setFollow}
          onPauseFollow={() => setIsFollowPaused(true)}
          onLead={leadWithOriginal}
          onStepBoth={isFollowing && (followPath || sentences.isReady) ? stepBoth : null}
          canStepBoth={(direction, shown) => lensNeighbour(direction) !== undefined
            || (sentences.isReady ? linkBeyond(stepsFrom(shown, direction), direction) !== undefined : followPath !== null && hasChapterBeyond(followPath, stepsFrom(shown, direction), direction))}
          isOutside={(shown) => followPath !== null && partOfChapter(followPath, shown) === null}
          edge={isFollowing ? followEdge : 0}
          sentenceStatus={!isFollowing ? null : linkSearch.isSearching ? 'searching' : linkSearch.hasFailed ? 'failed' : sentences.status}
          onGoToSentence={goToSentence}
          onRetrySentences={() => void linkSearch.retry()}
          sentenceBlocks={sentenceBlocks}
          lensCollapsed={isLensCollapsed}
          onLensCollapsed={setIsLensCollapsed}
          onOpenPage={handleOpenOriginal}
          onClose={closeCompare}
        />
      )}

      {isFollowing && sentences.arrow}

      {isNotesOpen && (
        <NotesPanel
          annotations={annotations}
          chapters={smartChapters.map((sc) => ({ id: sc.id, title: sc.title || `Chapter ${sc.sequence}` }))}
          currentChapterId={chapterId || null}
          readOnly={annotationsReadOnly}
          onJump={jumpToAnnotation}
          onDelete={(id) => annotationActions.remove.mutate(id)}
          onClose={() => setIsNotesOpen(false)}
        />
      )}

      {smartChapter && !isReaderOnly() && (
        <LensHistory
          open={isHistoryOpen}
          onClose={() => setIsHistoryOpen(false)}
          smartChapterId={smartChapter.id}
          bookId={bookId}
          onRestored={() => {
            setIsHistoryOpen(false);
            setIsEditing(false);
            refetchSmartChapter();
          }}
        />
      )}
    </div>
  );
}

/** Long enough for the browser to drop a finger's glide, too short to notice. */
const GLIDE_STOP_MS = 80;

/** The room the notes take beside the Lens Reading. With the distilled version open they only do so while 30rem is left. */
const NOTES_REM = 22;

/** Follow eases back from a source this many screens away, at most. */
const SLACK_SCREENS = 4;

export default function ReaderRoute() {
  // Keyed by book: React Router reuses this element when only :bookId changes, and the page's
  // state (dialogs, errors, a source check being watched) belongs to the book it was set for.
  const { bookId = '' } = useParams<{ bookId: string }>();
  return (
    <ErrorBoundary key={bookId}>
      <ReaderContent />
    </ErrorBoundary>
  );
}