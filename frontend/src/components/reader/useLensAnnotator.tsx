/**
 * Highlights and notes on the Lens Reading (chunk 4b, docs/LENS_EDITING_AND_ANNOTATIONS.md):
 * select words to highlight them, click a highlight to change it. Shared by the reading view
 * (ReaderView) and Edit (LensEditor), so both offer the same popover. Only saved text is
 * highlightable: `units` names the passages that may be marked (`data-ann-unit`).
 */
import React, { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { SelectionPopover, loadAnnotatePrefs, saveAnnotatePrefs, type AnnotatePrefs, type PopoverState } from './SelectionPopover';
import { useAnnotationActions } from '../../hooks/useAnnotations';
import { selectedSentences } from '../../lib/selectedSentences';
import {
  rangeToUnits,
  snapRange,
  type Annotation,
  type AnnRange,
  type HlColour,
  type HlFont,
  type SelectedUnit,
  type UnitModel,
} from '../../lib/annotationRanges';

interface LensAnnotatorOptions {
  /** Off: no popover, and clicks and selections pass through untouched. */
  enabled: boolean;
  /** The tablet and phone reader: highlights open read-only, nothing new is made. */
  readerOnly: boolean;
  bookId: string;
  smartChapterId: string;
  /** The passages that can be highlighted, by unit key. */
  units: Map<string, UnitModel>;
  annotations: Annotation[];
  /** The element holding the passages (`data-ann-unit`). */
  articleRef: RefObject<HTMLElement>;
  /** Words were selected, but in no passage that can be highlighted. */
  onUnhighlightable?: () => void;
  /** Reads the selected sentences aloud; missing when read aloud is off or not offered here. */
  onRead?: (first: number, last: number) => void;
}

export function useLensAnnotator({ enabled, readerOnly, bookId, smartChapterId, units, annotations, articleRef, onUnhighlightable, onRead }: LensAnnotatorOptions) {
  const annotationActions = useAnnotationActions(bookId);
  const selectedRef = useRef<SelectedUnit[]>([]);
  const [annPopover, setAnnPopover] = useState<PopoverState | null>(null);
  const annPopoverRef = useRef<PopoverState | null>(null);
  annPopoverRef.current = annPopover;
  const [annError, setAnnError] = useState<string | null>(null);
  const [annPrefs, setAnnPrefs] = useState<AnnotatePrefs>(() => loadAnnotatePrefs());
  const closeAnnPopover = useCallback(() => {
    setAnnPopover(null);
    setAnnError(null);
  }, []);

  // An edited highlight's data refreshes after each change; keep the popover's copy current.
  useEffect(() => {
    setAnnPopover((p) => {
      if (!p || p.mode === 'new') return p;
      const fresh = annotations.find((a) => a.id === p.annotation.id);
      return fresh && fresh !== p.annotation ? { ...p, annotation: fresh } : p;
    });
  }, [annotations]);

  /** After a mouse or keyboard selection in the Lens Reading: offer to highlight it. */
  const canRead = onRead !== undefined;
  const onSelectionEnd = useCallback(() => {
    if (!enabled || (readerOnly && !canRead)) return;
    const root = articleRef.current;
    const sel = window.getSelection();
    if (!root || !sel || sel.rangeCount === 0 || sel.isCollapsed) {
      if (annPopoverRef.current?.mode === 'reselect') selectedRef.current = [];
      setAnnPopover((p) => (p?.mode === 'new' ? null : p));
      return;
    }
    const range = sel.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return;
    const sentences = canRead ? selectedSentences(range, root) : null;
    const saved = range.cloneRange();
    const getRect = () => saved.getBoundingClientRect();
    if (readerOnly) {
      setAnnPopover(sentences ? { mode: 'new', getRect, sentences, canHighlight: false } : null);
      return;
    }
    const selected = rangeToUnits(range, root).filter((u) => units.has(u.key));
    // "Change words": the selection is the highlight's new words; the popover stays.
    if (annPopoverRef.current?.mode === 'reselect') {
      selectedRef.current = selected;
      return;
    }
    if (selected.length === 0) {
      setAnnPopover((p) => (p?.mode === 'new' ? null : p));
      onUnhighlightable?.();
      return;
    }
    selectedRef.current = selected;
    setAnnError(null);
    setAnnPopover({ mode: 'new', getRect, sentences, canHighlight: true });
  }, [enabled, readerOnly, canRead, units, onUnhighlightable]);

  useEffect(() => {
    if (!enabled || readerOnly) return;
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.shiftKey || e.key === 'Shift') onSelectionEnd();
    };
    document.addEventListener('keyup', onKeyUp);
    return () => document.removeEventListener('keyup', onKeyUp);
  }, [enabled, readerOnly, onSelectionEnd]);

  // Touch selections end without a mouse-up: they are settled when they stop changing.
  useEffect(() => {
    if (!enabled || !readerOnly || !canRead) return;
    let timer = 0;
    const onChange = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(onSelectionEnd, 400);
    };
    document.addEventListener('selectionchange', onChange);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('selectionchange', onChange);
    };
  }, [enabled, readerOnly, canRead, onSelectionEnd]);

  /** The selected words as ranges (snapped as chosen), with up to 32 characters either side. */
  const selectionRanges = (): { ranges: AnnRange[]; prefix: string; suffix: string } | null => {
    const out: AnnRange[] = [];
    for (const sel of selectedRef.current) {
      const unit = units.get(sel.key);
      const snapped = unit && snapRange(unit, sel.start, sel.end, annPrefs.snap);
      if (unit && snapped) out.push({ blockId: sel.key, start: snapped[0], end: snapped[1], text: unit.plain.slice(snapped[0], snapped[1]) });
    }
    if (out.length === 0) return null;
    const first = units.get(out[0].blockId)!;
    const last = units.get(out[out.length - 1].blockId)!;
    const r0 = out[0];
    const rn = out[out.length - 1];
    return {
      ranges: out,
      prefix: first.plain.slice(Math.max(0, r0.start - 32), r0.start),
      suffix: last.plain.slice(rn.end, rn.end + 32),
    };
  };

  const createAnnotation = async (withNote: boolean, colour: HlColour) => {
    const picked = selectionRanges();
    if (!picked || !smartChapterId) return;
    try {
      const created = await annotationActions.create.mutateAsync({
        smartChapterId,
        ...picked,
        colour,
        font: annPrefs.font as HlFont,
      });
      window.getSelection()?.removeAllRanges();
      setAnnError(null);
      setAnnPopover({ mode: 'edit', annotation: created, focusNote: withNote });
    } catch (err) {
      setAnnError(err instanceof Error ? err.message : 'The highlight could not be saved.');
    }
  };

  const updateAnnotation = async (patch: { colour?: HlColour; font?: HlFont; note?: string }) => {
    if (!annPopover || annPopover.mode === 'new') return;
    try {
      const updated = await annotationActions.update.mutateAsync({ id: annPopover.annotation.id, ...patch });
      setAnnError(null);
      setAnnPopover({ mode: 'edit', annotation: updated });
    } catch (err) {
      setAnnError(err instanceof Error ? err.message : 'The change could not be saved.');
    }
  };

  /** "Change words": select the highlight's current words, for the reader to widen or narrow. */
  const startReselect = () => {
    if (!annPopover || annPopover.mode !== 'edit') return;
    const annotation = annPopover.annotation;
    setAnnError(null);
    setAnnPopover({ mode: 'reselect', annotation });
    const root = articleRef.current;
    const marks = root ? Array.from(root.querySelectorAll(`mark[data-ann-id="${CSS.escape(annotation.id)}"]`)) : [];
    const sel = window.getSelection();
    if (!root || !sel || marks.length === 0) {
      selectedRef.current = [];
      return;
    }
    const range = document.createRange();
    range.setStartBefore(marks[0]);
    range.setEndAfter(marks[marks.length - 1]);
    sel.removeAllRanges();
    sel.addRange(range);
    selectedRef.current = rangeToUnits(range, root).filter((u) => units.has(u.key));
  };

  const applyWords = async () => {
    if (!annPopover || annPopover.mode !== 'reselect') return;
    const picked = selectionRanges();
    if (!picked || !smartChapterId) {
      setAnnError('Select the words the highlight should cover first.');
      return;
    }
    try {
      const updated = await annotationActions.update.mutateAsync({ id: annPopover.annotation.id, smartChapterId, ...picked });
      window.getSelection()?.removeAllRanges();
      setAnnError(null);
      setAnnPopover({ mode: 'edit', annotation: updated });
    } catch (err) {
      setAnnError(err instanceof Error ? err.message : 'The new words could not be saved.');
    }
  };

  const cancelReselect = () => {
    if (!annPopover || annPopover.mode !== 'reselect') return;
    window.getSelection()?.removeAllRanges();
    setAnnError(null);
    setAnnPopover({ mode: 'edit', annotation: annPopover.annotation });
  };

  const deleteAnnotation = async () => {
    if (!annPopover || annPopover.mode === 'new') return;
    try {
      await annotationActions.remove.mutateAsync(annPopover.annotation.id);
      closeAnnPopover();
    } catch (err) {
      setAnnError(err instanceof Error ? err.message : 'The highlight could not be deleted.');
    }
  };

  /**
   * Clicks in the Lens Reading, before the sentences see them: a click that ends a selection
   * must not start reading aloud there, and a click on a highlight opens it.
   */
  const onArticleClickCapture = (e: React.MouseEvent) => {
    if (!enabled) return;
    // "Change words": clicks only change the selection (no reading aloud, no other highlight).
    if (annPopover?.mode === 'reselect') {
      e.stopPropagation();
      return;
    }
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && articleRef.current?.contains(sel.anchorNode)) {
      e.stopPropagation();
      return;
    }
    const target = e.target as Element;
    if (target.closest('a, button')) return;
    // On a tablet the tap that puts a selection away must not start reading there.
    if (readerOnly && annPopover?.mode === 'new') {
      e.stopPropagation();
      closeAnnPopover();
      return;
    }
    const mark = target.closest('mark.ann[data-ann-id]');
    const annotation = mark && annotations.find((a) => a.id === mark.getAttribute('data-ann-id'));
    if (annotation) {
      e.stopPropagation();
      setAnnError(null);
      setAnnPopover({ mode: readerOnly ? 'view' : 'edit', annotation });
    } else {
      // A plain click elsewhere in the text closes an open highlight.
      setAnnPopover((p) => (p && p.mode !== 'new' ? null : p));
    }
  };


  const popover =
    annPopover && enabled ? (
      <SelectionPopover
        state={annPopover}
        prefs={annPrefs}
        onPrefs={(p) => {
          setAnnPrefs(p);
          saveAnnotatePrefs(p);
        }}
        busy={annotationActions.create.isPending || annotationActions.update.isPending || annotationActions.remove.isPending}
        error={annError}
        onCreate={createAnnotation}
        onUpdate={updateAnnotation}
        onDelete={deleteAnnotation}
        onClose={closeAnnPopover}
        onRead={onRead && ((first, last) => {
          window.getSelection()?.removeAllRanges();
          closeAnnPopover();
          onRead(first, last);
        })}
        onReselect={startReselect}
        onApplyWords={applyWords}
        onCancelReselect={cancelReselect}
      />
    ) : null;

  return { onSelectionEnd, onArticleClickCapture, popover, isOpen: annPopover !== null, close: closeAnnPopover };
}
