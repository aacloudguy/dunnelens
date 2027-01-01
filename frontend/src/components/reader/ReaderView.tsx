import { figureFlagFor, figureFlags } from '../../lib/figureNotes';
import { KeyItemsList } from './KeyItemsList';
import { useGlossary } from '../../hooks/useGlossary';
import { ORIGIN_LABEL } from '../../lib/lensOrigin';
import { isOverlayOpen } from '@/lib/overlays';
import { groupCopiedText, wordDiff, type DiffOp } from '../../lib/lensBlocks';
import { useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../../api/client';
import { useLayoutStore } from '../../store/useLayoutStore';
import React, { forwardRef, useState, useEffect, useImperativeHandle, useMemo, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Chapter,
  ChapterRepresentation,
  CanonicalBlock as CanonicalBlockType,
  AiOriginal,
  parseRepresentationMetadata,
  groupSegmentsIntoRuns,
  type ParagraphAttribution,
  type RepresentationMetadata,
} from '../../types/domain';
import { CanonicalBlock, extractSentencesFromBlock, annotationUnits, renderInlineText } from './CanonicalBlock';
import { carriesLinks } from '../../lib/linkedBlocks';
import { TitleText } from '../shared/TitleText';
import { plainTitle, spokenText, spokenTitle } from '../../lib/titleText';
import { useLensAnnotator } from './useLensAnnotator';
import { useAnnotations } from '../../hooks/useAnnotations';
import { highlightsByUnit, type Highlight } from '../../lib/annotationRanges';
import { completePendingAnnotationJump } from '../../lib/annotationJump';
import { SmartEmptyState } from './SmartEmptyState';
import { KindMarker } from './KindMarker';
import { useProvenance } from '../../hooks/useProvenance';
import { ProvenancePreview } from './ProvenancePreview';
import {
  useTtsPlayer,
  getPendingAdvance,
  PENDING_ADVANCE_MAX_AGE_MS,
  setPendingAdvance,
  clearPendingAdvance,
  matchesTargetChapter,
} from '../../hooks/useTtsPlayer';
import { useSystemSpeech } from '../../hooks/useSystemSpeech';
import { isReaderOnly } from '../../lib/shell';
import { systemVoice } from '../../lib/systemVoice';

/** Kokoro on the desktop; the device's own voice in the iPad/iPhone reader. Fixed per run, so hook order is stable. */
const useReadAloud = isReaderOnly() ? useSystemSpeech : useTtsPlayer;
// The companion reads with the device's voice (lib/systemVoice: speechSynthesis, or Android's
// TextToSpeech through MainActivity.kt). With neither, the read-aloud bar stays hidden instead
// of opening on an error.
const hasVoice = !isReaderOnly() || systemVoice() !== null;

/** Whether the Reader offers read aloud: there is a voice, and Settings → Read aloud is on. */
export const useCanReadAloud: () => boolean = isReaderOnly()
  ? () => hasVoice
  : () => {
      const { settings } = useSettings();
      return settings?.tts?.enabled ?? true;
    };
import { useSmartChapters } from '../../hooks/useSmartChapters';
import { useChapters } from '../../hooks/useChapters';
import { AudioPlayerBar } from './AudioPlayerBar';
import { useSettings } from '../../hooks/useSettings';
import { selectedSentences } from '../../lib/selectedSentences';
import { useScrollDirection } from '../../hooks/useScrollDirection';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { Feather, Undo2 } from '@/components/ui/icons';
import { Button } from '../ui';

const NO_BLOCKS: CanonicalBlockType[] = [];

/** Stand-in for a paragraph that has no attribution row: shown as not source-checked. */
function notVerifiedRow(paragraphIndex: number): ParagraphAttribution {
  return {
    paragraph_index: paragraphIndex,
    segments: [],
    source_chunk_ids: [],
    weights: {},
    method: 'unverified',
    confidence: 'none',
    grounded: false,
    fell_back: true,
    fallback_reason: 'not_verified',
  };
}

export interface ReaderViewProps {
  chapter: Chapter;
  representation: ChapterRepresentation | null;
  mode: 'original' | 'smart';
  fontSize: number;
  align: 'left' | 'justify';
  highlightChunkId?: string | null;
  // 5.8.0h: array of chunk IDs so multi-source paragraphs highlight every
  // contributing block in the Research viewer, not just the primary one.
  // targetChapterId: the source chapter to open, which is the one whose link was chosen.
  onNavigateToSource?: (chunkIds: string[], targetChapterId?: string | null) => void;
  provenanceRepId?: string | null;
  smartState?: {
    hasOutline: boolean;
    remaining: number;
    busy: boolean;
    progress: { synthesized: number; total: number } | null;
    onGenerate: (n: number) => void;
    onBeginSmartReading: () => void;
  };
  /** Opens the original (source) text of this book. Offered in the Lens Reading marker's popover. */
  onOpenOriginal?: () => void;
  /** Tells the page whether the read-aloud bar is open (the Reader's Listen button shows it pressed). */
  onReadAloudOpenChange?: (open: boolean) => void;
}

/** What the Reader's top row can ask of the view (Listen button). */
export interface ReaderViewHandle {
  /** Opens the read-aloud bar and starts reading from the current sentence, or the first. */
  startListening: () => void;
  /** Stops reading and closes the bar. */
  stopListening: () => void;
}

/** Keys that belong to the focused control, not to read aloud. */
function isOwnKeyTarget(target: HTMLElement | null): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A', 'SUMMARY'].includes(target.tagName)) return true;
  const role = target.getAttribute('role');
  return role !== null && ['button', 'link', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'switch', 'radio', 'checkbox', 'slider', 'tab'].includes(role);
}

function getSmartBlocks(representation: ChapterRepresentation | null, meta: RepresentationMetadata): CanonicalBlockType[] {
  if (!representation) return [];
  if (Array.isArray(meta.canonicalBlocks) && meta.canonicalBlocks.length > 0) {
    return meta.canonicalBlocks;
  }
  // Fallback: if only `content` is present, we render a single paragraph
  // block so the reader at least sees something derived (not empty).
  if (representation.content && representation.content.trim().length > 0) {
    return [{ type: 'paragraph', text: representation.content }];
  }
  return [];
}

export const ReaderView = forwardRef<ReaderViewHandle, ReaderViewProps>(function ReaderView({
  chapter,
  representation,
  mode,
  fontSize,
  align,
  highlightChunkId,
  onNavigateToSource,
  provenanceRepId,
  smartState,
  onOpenOriginal,
  onReadAloudOpenChange,
}, ref) {
  const wordCount = chapter.wordCount ?? 0;
  const minutes = Math.max(1, Math.round(wordCount / 200));
  const blocks = chapter.canonicalBlocks ?? chapter.canonical_blocks ?? [];
  const originalBlocks: CanonicalBlockType[] = useMemo(() => {
    if (blocks.length > 0) return blocks;
    if (chapter.content && chapter.content.trim().length > 0) {
      return chapter.content
        .split(/\n\s*\n/)
        .filter(Boolean)
        .map((p) => ({ type: 'paragraph', text: p.trim() }));
    }
    return [];
  }, [blocks, chapter.content]);

  // Parsed once per representation, not per render: read aloud re-renders the page at every
  // sentence, and new block objects would make every CanonicalBlock render again.
  const meta: RepresentationMetadata = useMemo(
    () => (representation ? parseRepresentationMetadata(representation) : {}),
    [representation],
  );
  const smartBlocks = useMemo(
    () => (mode === 'smart' ? getSmartBlocks(representation, meta) : NO_BLOCKS),
    [mode, representation, meta],
  );
  const glossaryBookId = mode === 'smart' ? chapter.bookId : undefined;
  const glossaryEntries = useGlossary(glossaryBookId);
  const glossary = useMemo(
    () => (glossaryBookId && glossaryEntries.length > 0
      ? { bookId: glossaryBookId, byAbbr: new Map(glossaryEntries.map((e) => [e.abbr, e])) }
      : null),
    [glossaryBookId, glossaryEntries],
  );
  const figureDoubts = useMemo(() => (mode === 'smart' ? figureFlags(meta) : []), [mode, meta]);
  const repText = representation?.content ?? '';
  const smartWordCount = repText.trim() ? repText.trim().split(/\s+/).length : 0;
  const smartMinutes = Math.max(1, Math.round(smartWordCount / 200));

  // Compute sentence array & offsets for TTS (including chapter title as sentence 0)
  const activeBlocks = mode === 'smart' ? smartBlocks : originalBlocks;
  const rawTitle = chapter?.title || '';
  const titleSentence = spokenTitle(rawTitle.replace(/^#+\s*/, ''));

  const [blockSentenceOffsets, blockSentenceEnds] = useMemo(() => {
    const offsets: number[] = [];
    const ends: number[] = [];
    let cur = titleSentence ? 1 : 0;
    for (const blk of activeBlocks) {
      offsets.push(cur);
      cur += extractSentencesFromBlock(blk).length;
      ends.push(cur);
    }
    return [offsets, ends];
  }, [activeBlocks, titleSentence]);

  // What the voice says: the shown words without Markdown or LaTeX, formulas in words. One entry
  // per shown sentence, so the indices (highlight, [ ], resume) stay the page's; an entry with
  // nothing to say is skipped by both players.
  const allSentences = useMemo(() => {
    const all: string[] = [];
    if (titleSentence) {
      all.push(titleSentence);
    }
    for (const blk of activeBlocks) {
      all.push(...extractSentencesFromBlock(blk).map(spokenText));
    }
    return all;
  }, [activeBlocks, titleSentence]);

  const bookId = chapter.bookId || representation?.book_id || '';
  const chapterId = chapter.id;

  const navigate = useNavigate();
  const { chapters: smartChapters } = useSmartChapters(bookId);
  const { chapters: originalChapters } = useChapters(bookId);
  const chapters = useMemo(() => {
    if (mode === 'smart') {
      const generated = (smartChapters || [])
        .filter((c) => c.status === 'generated')
        .sort((a, b) => a.sequence - b.sequence);
      if (generated.length > 0) return generated;
    }
    return (originalChapters || []).sort((a, b) => a.number - b.number);
  }, [mode, smartChapters, originalChapters]);

  const handleChapterComplete = useCallback(() => {
    const currentChapterIndex = chapters.findIndex((c) => c.id === chapterId);
    if (currentChapterIndex === -1) {
      return;
    }
    const nextChapter = chapters[currentChapterIndex + 1];
    if (!nextChapter) {
      // Book end — stop playback, do NOT navigate
      clearPendingAdvance();
      return;
    }

    setPendingAdvance({
      bookId,
      targetChapterId: nextChapter.id,
      timestamp: Date.now(),
    });
    navigate(`/read/${bookId}/${nextChapter.id}`);
  }, [chapters, chapterId, bookId, navigate]);

  // Composite ID ensures player resets when toggling between smart and original modes
  const ttsChapterKey = `${chapterId}:${mode}`;
  const player = useReadAloud(allSentences, bookId, ttsChapterKey, {
    onChapterComplete: handleChapterComplete,
  });
  player.onChapterComplete = handleChapterComplete;

  // Auto-advance handler for transitioning across chapters with StrictMode and React Query race protection
  useEffect(() => {
    const token = getPendingAdvance();
    if (!token) return;

    if (Date.now() - token.timestamp >= PENDING_ADVANCE_MAX_AGE_MS) {
      clearPendingAdvance();
      return;
    }

    if (token.bookId !== bookId) {
      clearPendingAdvance();
      return;
    }

    // Still transitioning to target chapter — do NOT clear token prematurely
    if (!matchesTargetChapter(token.targetChapterId, chapterId)) {
      return;
    }

    // Wait until sentences are ready for this chapter before resuming.
    // Ensure body content is loaded, not just the prepended title sentence!
    const minSentences = titleSentence ? 2 : 1;
    const hasEnoughSentences = allSentences.length >= minSentences;

    // If body text is still loading (allSentences only contains title), wait for next render.
    // However, if after a brief delay (400ms) only 1 sentence exists (genuinely 1-sentence chapter),
    // still proceed so the reader doesn't hang.
    if (!hasEnoughSentences) {
      if (allSentences.length > 0) {
        const fallbackTimer = setTimeout(() => {
          if (!player.isPlaying) {
            player.setAutoAdvance(true);
            player.resumeAtSentence0();
          }
        }, 400);
        return () => clearTimeout(fallbackTimer);
      }
      return;
    }

    if (player.isPlaying) {
      return;
    }

    player.setAutoAdvance(true);
    player.resumeAtSentence0();
  }, [
    chapterId,
    allSentences.length,
    bookId,
    titleSentence,
    player.isPlaying,
    player.resumeAtSentence0,
    player.setAutoAdvance,
  ]);

  const isTitleActive = Boolean(
    titleSentence && player.activeSentenceIndex === 0 && player.isPlaying
  );

  // Read aloud on demand (2026-12 page-first Reader): the bar opens when reading starts (Listen,
  // a click on a sentence or the title, Space, or auto-advance into this chapter) and closes with its
  // close button or Listen. It no longer greets every chapter.
  const [isBarVisible, setIsBarVisible] = useState(false);
  useEffect(() => {
    if (player.isPlaying || player.isWarming) {
      setIsBarVisible(true);
    }
  }, [player.isPlaying, player.isWarming]);

  useEffect(() => {
    onReadAloudOpenChange?.(isBarVisible);
  }, [isBarVisible, onReadAloudOpenChange]);

  // The read-aloud bar stays pinned under the toolbar only while it is in use: reading,
  // starting, or paused partway through (or while keyboard focus is in it). Otherwise it
  // scrolls away with the page, and comes back pinned as soon as the reader scrolls up.
  const { direction, isAtTop } = useScrollDirection();
  const [barHasFocus, setBarHasFocus] = useState(false);
  const isReadAloudInUse =
    player.isPlaying || player.isWarming || player.activeSentenceIndex !== null;
  const isBarPinned = isReadAloudInUse || barHasFocus || direction === 'up' || isAtTop;

  const prefersReducedMotion = useReducedMotion();
  const [userIsScrolling, setUserIsScrolling] = useState(false);
  const isProgrammaticScrollRef = useRef(false);
  const userScrollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const handleUserScroll = () => {
      if (isProgrammaticScrollRef.current) return;
      setUserIsScrolling(true);
      if (userScrollTimeoutRef.current) clearTimeout(userScrollTimeoutRef.current);
      userScrollTimeoutRef.current = setTimeout(() => {
        setUserIsScrolling(false);
      }, 5000);
    };

    window.addEventListener('wheel', handleUserScroll, { passive: true });
    window.addEventListener('touchstart', handleUserScroll, { passive: true });
    window.addEventListener('touchmove', handleUserScroll, { passive: true });

    return () => {
      window.removeEventListener('wheel', handleUserScroll);
      window.removeEventListener('touchstart', handleUserScroll);
      window.removeEventListener('touchmove', handleUserScroll);
      if (userScrollTimeoutRef.current) clearTimeout(userScrollTimeoutRef.current);
    };
  }, []);

  useEffect(() => {
    if (player.autoScroll === false) return;
    if (player.activeSentenceIndex === null || player.activeSentenceIndex === undefined) return;
    if (userIsScrolling) return;

    const el = document.querySelector(`[data-sentence-index="${player.activeSentenceIndex}"]`);
    if (el) {
      isProgrammaticScrollRef.current = true;
      el.scrollIntoView({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'center',
      });
      const timer = setTimeout(() => {
        isProgrammaticScrollRef.current = false;
      }, 800);
      return () => clearTimeout(timer);
    }
  }, [player.activeSentenceIndex, player.autoScroll, userIsScrolling, prefersReducedMotion]);

  // Active preview card state for segment runs
  const [activePreview, setActivePreview] = useState<{
    paraIndex: number;
    runIndex: number;
    chunkId: string;
    chunkIds?: string[];
  } | null>(null);
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const [hoveredRunByPara, setHoveredRunByPara] = useState<Record<number, number | null>>({});

  // Fetch provenance with chunks expanded
  const targetRepId = mode === 'smart' ? representation?.id : (provenanceRepId || representation?.id);
  const { provenance, isLoading: provenanceLoading } = useProvenance(targetRepId, 'chunks');
  // A paragraph with no attribution row was never source-checked (for example, verification
  // failed during import). It must not look sourced: once loading is over, show it as
  // unverified, muted with a dotted underline, like any other unsourced passage.
  const provenanceSettled = Boolean(targetRepId) && !provenanceLoading;

  // Inverted map: block_id -> chunk_id for Original mode targeting
  const chunks = provenance?.chunks || {};
  const blockToChunkMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const [cid, c] of Object.entries(chunks)) {
      if (Array.isArray(c.block_ids)) {
        for (const bid of c.block_ids) {
          if (bid) {
            map[bid] = cid;
          }
        }
      }
    }
    return map;
  }, [chunks]);

  // Scroll to highlighted chunk in Original mode
  useEffect(() => {
    if (mode !== 'original' || !highlightChunkId) return;

    const timer = setTimeout(() => {
      // 1. Try finding element with data-chunk-id === highlightChunkId
      let el = document.querySelector(`[data-chunk-id="${highlightChunkId}"]`);

      // 2. Fall back to first block referenced by the chunk's block_ids array
      if (!el && chunks[highlightChunkId]?.block_ids?.length) {
        const fallbackBlockId = chunks[highlightChunkId].block_ids[0];
        el = document.getElementById(fallbackBlockId) || document.querySelector(`[data-block-id="${fallbackBlockId}"]`);
      }

      // 3. Fall back to source_page if available
      if (!el && chunks[highlightChunkId]?.source_page !== null && chunks[highlightChunkId]?.source_page !== undefined) {
        const pageNum = chunks[highlightChunkId].source_page;
        el = document.querySelector(`[data-source-page="${pageNum}"]`);
      }

      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else {
        console.warn(`[ReaderView] Target element for chunk ${highlightChunkId} not found in chapter ${chapter.id}`);
      }
    }, 120);

    return () => clearTimeout(timer);
  }, [mode, highlightChunkId, chunks, blockToChunkMap, chapter.id]);

  const targetChunk = highlightChunkId ? chunks[highlightChunkId] : null;

  // ── Highlights and notes (chunk 4b, docs/LENS_EDITING_AND_ANNOTATIONS.md) ──────────────────
  const readerOnly = isReaderOnly();
  const smartChapterId = mode === 'smart' ? representation?.id ?? '' : '';
  const { annotations } = useAnnotations(mode === 'smart' ? bookId : null);
  const units = useMemo(
    () => annotationUnits(smartBlocks),
    [smartBlocks]
  );
  const highlights = useMemo(
    () => highlightsByUnit(annotations, units, smartChapterId),
    [annotations, units, smartChapterId]
  );
  // ── Edits of what DunneLens wrote: marked in place, shown in full, undone on demand ──────────
  const queryClient = useQueryClient();
  /** Block id -> the word diff between what DunneLens wrote and the edit, for edited blocks. */
  const editDiffs = useMemo(() => {
    const out = new Map<string, { ops: DiffOp[]; inserted: Array<[number, number]> }>();
    if (mode !== 'smart') return out;
    smartBlocks.forEach((b, i) => {
      const ai = (b as { ai?: AiOriginal }).ai;
      if ((b as { origin?: string }).origin !== 'edited' || !ai?.block) return;
      const key = b.id || `lp-i${i}`;
      const now = units.get(key);
      const then = annotationUnits([{ ...ai.block, id: key } as unknown as CanonicalBlockType]).get(key);
      if (now && then) out.set(key, wordDiff(then.plain, now.plain, { before: then.atoms, after: now.atoms }));
    });
    return out;
  }, [mode, smartBlocks, units]);
  /** Highlights plus the reader's added words (drawn as <ins>, outermost). */
  const displayHighlights = useMemo(() => {
    if (editDiffs.size === 0) return highlights;
    const out = new Map(highlights);
    for (const [key, d] of editDiffs) {
      const marks: Highlight[] = d.inserted.map(([start, end]) => ({
        annId: '', start, end, colour: 'yellow', font: 'reading', hasNote: false, order: -1, kind: 'edit',
      }));
      if (marks.length) out.set(key, [...marks, ...(out.get(key) ?? [])]);
    }
    return out;
  }, [highlights, editDiffs]);
  const [showChangesFor, setShowChangesFor] = useState<Set<string>>(() => new Set());
  const [showAllChanges, setShowAllChanges] = useState(false);
  const [undoing, setUndoing] = useState<string | null>(null);
  const [undoError, setUndoError] = useState<{ id: string; message: string } | null>(null);
  const changesOpen = (id: string) => editDiffs.has(id) && (showAllChanges || showChangesFor.has(id));
  const toggleChanges = (id: string) =>
    setShowChangesFor((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  const undoEdit = async (blockId: string) => {
    if (!representation) return;
    setUndoing(blockId);
    setUndoError(null);
    try {
      await apiClient(`/api/smart-chapters/${encodeURIComponent(representation.id)}/blocks/${encodeURIComponent(blockId)}/revert`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setShowChangesFor((prev) => {
        const next = new Set(prev);
        next.delete(blockId);
        return next;
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['smart-chapters', representation.id] }),
        queryClient.invalidateQueries({ queryKey: ['provenance', representation.id] }),
      ]);
    } catch (err) {
      setUndoError({ id: blockId, message: err instanceof Error ? err.message : 'Your edit could not be undone.' });
    } finally {
      setUndoing(null);
    }
  };

  const canReadAloud = useCanReadAloud();
  const canListen = canReadAloud && allSentences.length > 0;

  // Where read aloud starts next, when a click only marks the place (Settings → Read aloud).
  const readOnClick = useLayoutStore((st) => st.readOnClick);
  const [startAt, setStartAt] = useState<number | null>(null);
  // What was asked for: marked until the voice, which can take a while, starts on it. A selection
  // is kept to its end, so that the sentence after it is marked only once it has been read.
  const [asked, setAsked] = useState<{ first: number; last: number; isSelection: boolean; isHeard: boolean } | null>(null);
  useEffect(() => {
    setStartAt(null);
    setAsked(null);
  }, [ttsChapterKey, allSentences]);
  const { activeSentenceIndex: heard, isPlaying: isVoiceOn, isWarming: isVoiceLoading } = player;
  useEffect(() => {
    if (!asked) return;
    if (!asked.isHeard) {
      if (isVoiceOn && !isVoiceLoading && heard === asked.first) setAsked(asked.isSelection ? { ...asked, isHeard: true } : null);
    } else if (heard === null && !isVoiceOn) {
      setAsked(null);
      setStartAt(asked.last + 1 < allSentences.length ? asked.last + 1 : null); // Play goes on from here
    } else if (heard !== null && (heard < asked.first || heard > asked.last)) {
      setAsked(null);
    }
  }, [asked, heard, isVoiceOn, isVoiceLoading, allSentences.length]);

  const readFrom = (index: number) => {
    if (!canListen) return;
    setStartAt(null);
    setAsked({ first: index, last: index, isSelection: false, isHeard: false });
    setIsBarVisible(true);
    setUserIsScrolling(false);
    player.seekToSentence(index);
  };
  const readSelection = (first: number, last: number) => {
    if (!canListen) return;
    setStartAt(null);
    setAsked({ first, last, isSelection: true, isHeard: false });
    setIsBarVisible(true);
    setUserIsScrolling(false);
    player.playRange(first, last);
  };
  /** A click on a sentence or the title: reads from there, or marks it for Play. Again takes the mark away. */
  const clickSentence = (index: number) => {
    if (!canListen) return;
    if (readOnClick) readFrom(index);
    else setStartAt((cur) => (cur === index ? null : index));
  };

  const articleRef = useRef<HTMLElement>(null);
  /** Play, Listen and Space: the marked place, or with clicks only marking the selected text, else on from where it was. */
  const startOrResume = () => {
    const sel = window.getSelection();
    const root = articleRef.current;
    const range = !readOnClick && root && sel && sel.rangeCount > 0 && !sel.isCollapsed ? sel.getRangeAt(0) : null;
    const picked = range && root?.contains(range.commonAncestorContainer) ? selectedSentences(range, root) : null;
    if (picked) {
      sel?.removeAllRanges();
      closeSelectionCard();
      readSelection(picked[0], picked[1]);
    } else if (startAt !== null) {
      readFrom(startAt);
    } else if (asked && !asked.isHeard) {
      if (asked.isSelection) readSelection(asked.first, asked.last);
      else readFrom(asked.first);
    } else {
      setIsBarVisible(true);
      setUserIsScrolling(false);
      player.play();
    }
  };

  // The mark is an attribute, so that marking a place does not render the chapter's blocks again.
  useEffect(() => {
    const root = articleRef.current;
    if (!root) return;
    for (const el of root.querySelectorAll('[data-read-start]')) el.removeAttribute('data-read-start');
    const [first, last] = startAt !== null ? [startAt, startAt] : asked && !asked.isHeard ? [asked.first, asked.last] : [0, -1];
    for (let i = first; i <= last; i += 1) root.querySelector(`[data-sentence-index="${i}"]`)?.setAttribute('data-read-start', '');
  });

  const { onSelectionEnd, onArticleClickCapture, popover: annotationPopover, close: closeSelectionCard } = useLensAnnotator({
    enabled: mode === 'smart',
    readerOnly,
    bookId,
    smartChapterId,
    units,
    annotations,
    articleRef,
    onRead: canListen ? readSelection : undefined,
  });

  useEffect(() => {
    if (highlights.size > 0) completePendingAnnotationJump(prefersReducedMotion);
  }, [highlights, prefersReducedMotion]);

  const startOrResumeRef = useRef(startOrResume);
  startOrResumeRef.current = startOrResume;
  const startListening = useCallback(() => {
    if (canListen) startOrResumeRef.current();
  }, [canListen]);

  const stopListening = useCallback(() => {
    clearPendingAdvance();
    setAsked(null);
    player.stop();
    setIsBarVisible(false);
  }, [player]);

  useImperativeHandle(ref, () => ({ startListening, stopListening }), [startListening, stopListening]);

  // Read-aloud keys work anywhere in the Reader, bar open or not: Space reads or pauses, [ and ]
  // step a sentence while the bar is open. Keys aimed at a focused control (a button, a link, a
  // list option, a field) stay with that control.
  useEffect(() => {
    if (!canListen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.defaultPrevented) return;
      if (isOwnKeyTarget(e.target as HTMLElement | null)) return;
      // With clicks only marking the place, Space reads the selected text although its card is open.
      const readsSelection = e.code === 'Space' && !readOnClick && document.querySelector('[data-selection-card]') !== null;
      if (isOverlayOpen() && !readsSelection) return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (player.isPlaying) {
          player.pause();
        } else {
          startOrResumeRef.current();
        }
      } else if (isBarVisible && e.key === '[') {
        e.preventDefault();
        player.stepBackward();
      } else if (isBarVisible && e.key === ']') {
        e.preventDefault();
        player.stepForward();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [canListen, isBarVisible, player, readOnClick]);

  // CanonicalBlock is memoised, so what it is given must keep its identity between renders.
  // Rows for paragraphs never source-checked are made once per provenance answer.
  const unverifiedRows = useMemo(() => new Map<number, ParagraphAttribution>(), [provenance, provenanceSettled]);
  const provenanceRowFor = (paraIndex: number): ParagraphAttribution | null => {
    const found = provenance?.paragraphs?.find((p) => p.paragraph_index === paraIndex);
    if (found) return found;
    if (!provenanceSettled) return null;
    let row = unverifiedRows.get(paraIndex);
    if (!row) {
      row = notVerifiedRow(paraIndex);
      unverifiedRows.set(paraIndex, row);
    }
    return row;
  };
  // Read aloud moves one sentence at a time: each block is told the active sentence only when it
  // is one of its own, so only the blocks it leaves and enters render again.
  const activeSentenceIn = (i: number): number | null => {
    const a = player.activeSentenceIndex;
    return a !== null && a >= blockSentenceOffsets[i] && a < blockSentenceEnds[i] ? a : null;
  };
  // Handlers with a fixed identity that call this render's code (latest state, no stale closure).
  const latestHandlers = useRef({
    sentenceClick: (_globalIdx: number) => {},
    hoverRun: (_paraIndex: number, _runIdx: number | null) => {},
    clickRun: (_paraIndex: number, _runIdx: number, _chipEl: HTMLElement) => {},
    clickSingleChip: (_paraIndex: number, _chipEl: HTMLElement) => {},
  });
  latestHandlers.current = {
    sentenceClick: clickSentence,
    hoverRun: (paraIndex, runIdx) =>
      setHoveredRunByPara((prev) => ({ ...prev, [paraIndex]: runIdx })),
    clickRun: (paraIndex, runIdx, chipEl) => {
      if (activePreview?.paraIndex === paraIndex && activePreview?.runIndex === runIdx) {
        setActivePreview(null);
        setAnchorEl(null);
      } else {
        const provenanceRow = provenanceRowFor(paraIndex);
        const runs = groupSegmentsIntoRuns(provenanceRow?.segments);
        const targetRun = runs.find((r) => r.runIndex === runIdx);
        const targetChunkId =
          targetRun?.chunkId || provenanceRow?.source_chunk_ids?.[0] || '';
        setActivePreview({
          paraIndex,
          runIndex: runIdx,
          chunkId: targetChunkId,
          chunkIds: targetRun?.chunkIds && targetRun.chunkIds.length > 0
            ? targetRun.chunkIds
            : (targetChunkId ? [targetChunkId] : []),
        });
        setAnchorEl(chipEl);
      }
    },
    clickSingleChip: (paraIndex, chipEl) => {
      if (activePreview?.paraIndex === paraIndex && activePreview?.runIndex === -1) {
        setActivePreview(null);
        setAnchorEl(null);
      } else {
        const provenanceRow = provenanceRowFor(paraIndex);
        const targetChunkId = provenanceRow?.source_chunk_ids?.[0] || '';
        const sourceChunkIds = provenanceRow?.source_chunk_ids;
        setActivePreview({
          paraIndex,
          runIndex: -1,
          chunkId: targetChunkId,
          chunkIds: Array.isArray(sourceChunkIds) && sourceChunkIds.length > 0
            ? sourceChunkIds
            : (targetChunkId ? [targetChunkId] : []),
        });
        setAnchorEl(chipEl);
      }
    },
  };
  const onSentenceClick = useCallback((globalIdx: number) => latestHandlers.current.sentenceClick(globalIdx), []);
  const paraHandlerCache = useRef(new Map<number, {
    onHoverRun: (runIdx: number | null) => void;
    onClickRun: (runIdx: number, chipEl: HTMLElement) => void;
    onClickSingleChip: (chipEl: HTMLElement) => void;
  }>());
  const paraHandlers = (paraIndex: number) => {
    let h = paraHandlerCache.current.get(paraIndex);
    if (!h) {
      h = {
        onHoverRun: (runIdx) => latestHandlers.current.hoverRun(paraIndex, runIdx),
        onClickRun: (runIdx, chipEl) => latestHandlers.current.clickRun(paraIndex, runIdx, chipEl),
        onClickSingleChip: (chipEl) => latestHandlers.current.clickSingleChip(paraIndex, chipEl),
      };
      paraHandlerCache.current.set(paraIndex, h);
    }
    return h;
  };

  // Track paragraph index counter for Smart blocks
  let smartParagraphCounter = 0;
  const copiedTextLayout = useLayoutStore((st) => st.copiedTextLayout);

  return (
    <>
      {canReadAloud && isBarVisible && allSentences.length > 0 && (
        <div
          className={`${isBarPinned ? 'sticky top-[var(--shell-toolbar-h,0px)]' : 'relative'} z-10 mb-4`}
          data-pinned={isBarPinned ? 'true' : 'false'}
          onFocus={() => setBarHasFocus(true)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setBarHasFocus(false);
          }}
        >
          <AudioPlayerBar
            player={player}
            onPlay={startOrResume}
            playTitle={startAt !== null ? 'Play from the marked sentence (Space)' : 'Play (Space)'}
            onDismiss={stopListening}
            isAutoScrollPaused={userIsScrolling}
            onResumeAutoScroll={() => setUserIsScrolling(false)}
          />
        </div>
      )}
      <article
        ref={articleRef}
        onMouseUp={onSelectionEnd}
        onClickCapture={onArticleClickCapture}
        className={`prose prose-reader${mode === 'original' ? ' source-text' : ''}`}
        data-mode={mode}
        data-click-reads={canListen && readOnClick}
        aria-label={mode === 'original' ? 'Original text' : 'Lens Reading'}
        style={{ '--reading-size': `${fontSize / 16}rem`, textAlign: align } as React.CSSProperties}
      >
      {mode === 'original' ? (
        <div className="reader-original">
          <KindMarker kind="original" meta={`${wordCount.toLocaleString()} words · about ${minutes} min`} />

          <h1
            className={`display reader-title transition-colors rounded ${isTitleActive ? 'tts-active' : ''} ${
              titleSentence ? 'cursor-pointer' : ''
            }`}
            data-sentence-index={titleSentence ? 0 : undefined}
            tabIndex={titleSentence ? 0 : undefined}
            role={titleSentence ? 'button' : undefined}
            aria-label={titleSentence ? `Chapter title: ${plainTitle(chapter.title)}` : undefined}
            onClick={() => {
              if (titleSentence) clickSentence(0);
            }}
            onKeyDown={(e) => {
              if (titleSentence && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                readFrom(0);
              }
            }}
          >
            <TitleText title={chapter.title} />
          </h1>


          {blocks.length > 0 ? (
            blocks.map((block, i) => {
              const explicitBlockId = block.id;
              const fallbackBlockId = `blk-${chapter.id}-${i}`;
              const blockId = explicitBlockId || fallbackBlockId;

              // Find chunk ID mapped to this block
              let chunkId = (explicitBlockId && blockToChunkMap[explicitBlockId]) || blockToChunkMap[fallbackBlockId];
              if (!chunkId) {
                // Check if any chunk sequence matches block index
                for (const c of Object.values(chunks)) {
                  if (c.sequence === i) {
                    chunkId = c.id;
                    break;
                  }
                }
              }

              const isHighlighted = Boolean(
                highlightChunkId && (
                  chunkId === highlightChunkId ||
                  (targetChunk?.block_ids?.includes(blockId)) ||
                  (explicitBlockId && targetChunk?.block_ids?.includes(explicitBlockId))
                )
              );

              const thisChunk = chunkId ? chunks[chunkId] : null;
              const isNeighboring = Boolean(
                !isHighlighted &&
                targetChunk &&
                targetChunk.sequence !== null &&
                targetChunk.sequence !== undefined &&
                thisChunk &&
                thisChunk.sequence !== null &&
                thisChunk.sequence !== undefined &&
                Math.abs(thisChunk.sequence - targetChunk.sequence) === 1
              );

              const blockClasses = [
                'canonical-block',
                isHighlighted ? 'chunk-highlighted' : '',
                isNeighboring ? 'chunk-neighboring' : '',
              ].filter(Boolean).join(' ');

              return (
                <div
                  key={i}
                  id={fallbackBlockId}
                  data-block-id={blockId}
                  data-chunk-id={chunkId || undefined}
                  className={blockClasses}
                >
                  <CanonicalBlock
                    block={block}
                    sentenceOffset={blockSentenceOffsets[i]}
                    activeSentenceIndex={activeSentenceIn(i)}
                    onSentenceClick={onSentenceClick}
                    isTtsActive={false}
                  />
                </div>
              );
            })
          ) : (
            <div>
              <p className="text-caption text-ink-muted italic">
                Shown as plain text: this chapter has no structured blocks.
              </p>
              {(chapter.content || '')
                .split(/\n\s*\n/)
                .filter(Boolean)
                .map((para, i) => (
                  <p key={i}>{para.trim()}</p>
                ))}
            </div>
          )}
        </div>
      ) : representation && smartBlocks.length > 0 ? (
        <div className="reader-smart">
          <KindMarker
            kind="lens"
            meta={`${smartWordCount.toLocaleString()} words · about ${smartMinutes} min`}
            onOpenOther={onOpenOriginal}
          />
          {editDiffs.size > 0 && (
            <div className="reader-edited not-prose">
              <span className="flex flex-wrap items-center gap-2 text-caption text-ink">
                <Feather aria-hidden="true" className="w-4 h-4 text-warn" />
                You edited {editDiffs.size === 1 ? 'one passage' : `${editDiffs.size} passages`} of this chapter; the words you changed are underlined.
                <Button variant="quiet" size="sm" pressed={showAllChanges} onClick={() => setShowAllChanges((v) => !v)}>
                  {showAllChanges ? 'Hide changes' : 'Show all changes'}
                </Button>
              </span>
            </div>
          )}

          {meta.fell_back === true && (
            <p className="not-prose text-caption text-ink-muted mt-1 mb-0">
              {meta.duplicate === true
                ? 'Fallback text: the model could not write distinct text for this chapter, so this repeats an extract of the source.'
                : 'Structured extract: no model was available, so this chapter was extracted from the source, not compressed.'}
            </p>
          )}

          {meta.short_draft === true && (
            <p className="not-prose text-caption text-ink-muted mt-1 mb-0">
              Shorter than it should be: the model wrote
              {typeof meta.short_draft_words === 'number' ? ` only ${meta.short_draft_words} words` : ' very little'}, then
              stopped answering when asked for more.
              {!isReaderOnly() && ' To try again, choose Compress again… in the More menu.'}
            </p>
          )}

          {/* Chapters written before 27 December 2026, when a chapter had a word limit. */}
          {meta.over_limit === true && (
            <p className="not-prose text-caption text-ink-muted mt-1 mb-0">
              Longer than usual: the model wrote
              {typeof meta.over_limit_words === 'number' ? ` ${meta.over_limit_words} words` : ' more than the limit'}, then
              stopped answering when asked for a shorter version.
              {!isReaderOnly() && ' To try again, choose Compress again… in the More menu.'}
            </p>
          )}

          <h1
            className={`display reader-title transition-colors rounded ${isTitleActive ? 'tts-active' : ''} ${
              titleSentence ? 'cursor-pointer' : ''
            }`}
            data-sentence-index={titleSentence ? 0 : undefined}
            tabIndex={titleSentence ? 0 : undefined}
            role={titleSentence ? 'button' : undefined}
            aria-label={titleSentence ? `Chapter title: ${plainTitle(chapter.title)}` : undefined}
            onClick={() => {
              if (titleSentence) clickSentence(0);
            }}
            onKeyDown={(e) => {
              if (titleSentence && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                readFrom(0);
              }
            }}
          >
            <TitleText title={chapter.title} />
          </h1>


          {(() => {
          const renderSmartBlock = (block: CanonicalBlockType, i: number) => {
            const isParagraph = carriesLinks(block as { type: string; origin?: string }); // or a list with links
            const currentParaIndex = isParagraph ? smartParagraphCounter++ : -1;
            // Who wrote it (chunk 4a): the reader's own words have no source to check, so they
            // are never shown as unsourced AI text.
            const origin = (block as { origin?: string }).origin;
            const provenanceRow = isParagraph && origin !== 'yours'
              ? provenanceRowFor(currentParaIndex)
              : null;

            return (
              <div
                key={i}
                id={`sblk-${representation.id}-${i}`}
                data-block-id={block.id}
                data-origin={origin && origin !== 'ai' ? origin : undefined}
                title={origin && origin !== 'ai' ? ORIGIN_LABEL[origin as keyof typeof ORIGIN_LABEL] : undefined}
                data-last-canonical-block={i === smartBlocks.length - 1 ? 'true' : undefined}
                className={`canonical-block relative group transition-colors rounded ${
                  isParagraph ? 'px-1 -mx-1' : ''
                } ${
                  isParagraph && activePreview?.paraIndex === currentParaIndex
                    ? 'reader-selected-passage'
                    : ''
                }`}
              >
                {origin && origin !== 'ai' && (
                  <span className="sr-only">{ORIGIN_LABEL[origin as keyof typeof ORIGIN_LABEL]}: </span>
                )}
                {(() => {
                  const key = block.id || `lp-i${i}`;
                  const diff = editDiffs.get(key);
                  if (!diff || !changesOpen(key)) return null;
                  return (
                    <p className="lens-diff" aria-label="Your changes to what DunneLens wrote">
                      {diff.ops.map((op, k) =>
                        op.type === 'same' ? <React.Fragment key={k}>{renderInlineText(op.text)}</React.Fragment>
                          : op.type === 'ins' ? <ins key={k} className="lens-ins">{renderInlineText(op.text)}</ins>
                            : <del key={k} className="lens-del" title="DunneLens wrote this">{renderInlineText(op.text)}</del>
                      )}
                    </p>
                  );
                })()}
                {!changesOpen(block.id || `lp-i${i}`) && (
                  <CanonicalBlock
                    block={block}
                    sentenceOffset={blockSentenceOffsets[i]}
                    activeSentenceIndex={activeSentenceIn(i)}
                    onSentenceClick={onSentenceClick}
                    isTtsActive={false}
                    provenanceRow={provenanceRow}
                    unitKey={block.id || `lp-i${i}`}
                    highlights={displayHighlights}
                    figureFlags={figureDoubts}
                    glossary={glossary}
                    activeRunIndex={
                      activePreview?.paraIndex === currentParaIndex
                        ? activePreview.runIndex
                        : null
                    }
                    hoveredRunIndex={hoveredRunByPara[currentParaIndex] ?? null}
                    {...(isParagraph ? paraHandlers(currentParaIndex) : {})}
                    isSingleChipActive={
                      activePreview?.paraIndex === currentParaIndex &&
                      activePreview?.runIndex === -1
                    }
                  />
                )}
                {isParagraph && figureDoubts.length > 0 && extractSentencesFromBlock(block).map((sent, k) => {
                  const flag = figureFlagFor(sent, figureDoubts);
                  if (!flag) return null;
                  return (
                    <p key={k} className="figure-note not-prose">
                      {flag.quote
                        ? <>Check the figure in the underlined sentence. The original says: “{renderInlineText(flag.quote)}”</>
                        : flag.table
                          ? `Check the figure in the underlined sentence. In a table of the original, “${flag.table.column}” for “${flag.table.row}” is ${flag.table.value}.`
                        : 'Check the figure in the underlined sentence. DunneLens did not find it in the original.'}
                    </p>
                  );
                })}
                {(() => {
                  const key = block.id || `lp-i${i}`;
                  const diff = editDiffs.get(key);
                  if (origin !== 'edited') return null;
                  const open = changesOpen(key);
                  return (
                    // Its buttons must not reach the paragraph (a click there starts reading aloud).
                    <div className="lens-edit-bar not-prose" data-edit-bar="" onClick={(e) => e.stopPropagation()}>
                      <Feather aria-hidden="true" className="w-3.5 h-3.5 text-warn" />
                      <span>Edited by you</span>
                      {diff && !showAllChanges && (
                        <Button variant="quiet" size="sm" pressed={open} onClick={() => toggleChanges(key)}>
                          {open ? 'Hide changes' : 'Show changes'}
                        </Button>
                      )}
                      {diff && !readerOnly && (
                        <Button variant="quiet" size="sm" icon={Undo2} loading={undoing === key} disabled={undoing != null} onClick={() => undoEdit(key)}>
                          Undo my edit
                        </Button>
                      )}
                      {undoError?.id === key && <span role="alert" className="text-err">{undoError.message}</span>}
                    </div>
                  );
                })()}
              </div>
            );
          };
          // Copied text beside its paragraph (device setting; CSS lays it out only where there is room).
          if (copiedTextLayout !== 'beside') return smartBlocks.map((b, i) => renderSmartBlock(b, i));
          return groupCopiedText(smartBlocks as { type: string; origin?: string }[]).map((g) => (g.margin.length === 0
            ? renderSmartBlock(smartBlocks[g.main], g.main)
            : (
              <div key={`g-${g.main}`} className="lens-margin-group">
                {renderSmartBlock(smartBlocks[g.main], g.main)}
                <div className="lens-margin-notes" aria-label="Copied text beside this passage">
                  {g.margin.map((m) => renderSmartBlock(smartBlocks[m], m))}
                </div>
              </div>
            )));
          })()}

          {/* Floating preview card anchored to the active chip */}
          {activePreview && anchorEl && (
            <ProvenancePreview
              paragraph_index={activePreview.paraIndex}
              provenanceRow={
                provenance?.paragraphs?.find(
                  (p) => p.paragraph_index === activePreview.paraIndex
                ) || null
              }
              chunk={chunks[activePreview.chunkId] || null}
              chunkIds={activePreview.chunkIds}
              chunks={chunks}
              anchorRef={anchorEl}
              onNavigate={(chunkId, targetChapterId) => {
                setActivePreview(null);
                setAnchorEl(null);
                if (onNavigateToSource) {
                  // 5.8.0h: pass every chunk ID for this paragraph so the
                  // Research viewer highlights all contributing blocks, not
                  // just the primary one. Falls back to the single chunkId
                  // when the active preview has no array (defensive).
                  const idsToHighlight =
                    activePreview?.chunkIds && activePreview.chunkIds.length > 0
                      ? activePreview.chunkIds
                      : (chunkId ? [chunkId] : []);
                  onNavigateToSource(idsToHighlight, targetChapterId);
                }
              }}
              onClose={() => {
                setActivePreview(null);
                setAnchorEl(null);
              }}
            />
          )}
        </div>
      ) : smartState ? (
        <SmartEmptyState
          hasOutline={smartState.hasOutline}
          remaining={smartState.remaining}
          busy={smartState.busy}
          progress={smartState.progress}
          onGenerate={smartState.onGenerate}
          onBeginSmartReading={smartState.onBeginSmartReading}
        />
      ) : (
        <SmartEmptyState
          hasOutline={false}
          remaining={0}
          busy={false}
          progress={null}
          onGenerate={() => {}}
          onBeginSmartReading={() => {}}
        />
      )}
    </article>
    {mode === 'smart' && representation && smartBlocks.length > 0 && provenanceRepId && (
      <KeyItemsList smartChapterId={provenanceRepId} onOpen={(chunkId) => onNavigateToSource?.([chunkId])} />
    )}
    {annotationPopover}
  </>
);
});
