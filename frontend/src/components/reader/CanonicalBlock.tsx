import React from 'react';
import {
  CanonicalBlock as CanonicalBlockType,
  ParagraphBlock,
  ListBlock,
  SegmentRun,
  ParagraphAttribution,
  groupSegmentsIntoRuns,
  splitIntoSentences,
  ParagraphSentence,
} from '../../types/domain';

import { MathRenderer } from './MathRenderer';
import { overlayParts, validOverlay } from '../../lib/mathOverlay';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { emphasisSpans } from '../../lib/emphasis';
import { findMathSpans, unescapeDollars } from '../../lib/mathSpans';
import { MD_LINK, linkGroupsAt, linkTarget, maskMath, inlineLeaves } from '../../lib/inlineLeaves';
import { figureFlagFor, type FigureFlag } from '../../lib/figureNotes';
import { withGlossary, type GlossaryLookup } from './glossaryTerms';
import { mendSplitMarkdownLinks, mendSplitEmphasis } from '../../lib/sentenceMend';
import {
  splitLeaves,
  sentencePlainLength,
  unitModel,
  type Highlight,
  type Piece,
  type UnitModel,
} from '../../lib/annotationRanges';

type MathPart = { type: 'text' | 'math'; value: string; display?: boolean; len?: number };

/** Text and mathematics in order (lib/mathSpans decides where mathematics is; \$ shows as $). */
function splitMath(text: string): MathPart[] {
  const parts: MathPart[] = [];
  let last = 0;
  for (const sp of findMathSpans(text)) {
    if (sp.start > last) parts.push({ type: 'text', value: unescapeDollars(text.slice(last, sp.start)) });
    parts.push({ type: 'math', value: sp.body, display: sp.display, len: sp.end - sp.start });
    last = sp.end;
  }
  if (last < text.length) parts.push({ type: 'text', value: unescapeDollars(text.slice(last)) });
  return parts;
}

/** Plain text with its mathematics typeset. */
function renderMathText(text: string): React.ReactNode {
  if (!text) return null;
  const parts = splitMath(text);
  if (parts.length === 1 && parts[0].type === 'text') return parts[0].value;
  return parts.map((part, i) =>
    part.type === 'math' ? (
      <MathRenderer key={i} latex={part.value} displayMode={part.display} annLen={part.len} />
    ) : (
      <React.Fragment key={i}>{part.value}</React.Fragment>
    )
  );
}

// Inline emphasis (bold, italic, code, strike), nested as written; the text inside may hold
// mathematics. Spans come from lib/emphasis.ts, shared in kind with the DunneNote export.
function renderEmphasis(text?: string | null): React.ReactNode {
  if (!text) return null;
  const str = String(text);
  if (!/[*`~]/.test(str)) return renderMathText(str);
  return renderEmphasisRange(str, maskMath(str), 0, str.length);
}

function renderEmphasisRange(str: string, masked: string, from: number, to: number): React.ReactNode {
  const spans = emphasisSpans(masked, from, to);
  if (!spans.length) return renderMathText(str.slice(from, to));
  const parts: React.ReactNode[] = [];
  let last = from;
  for (const sp of spans) {
    if (sp.start > last) {
      parts.push(<React.Fragment key={`p${last}`}>{renderMathText(str.slice(last, sp.start))}</React.Fragment>);
    }
    const inner = () => renderEmphasisRange(str, masked, sp.start + sp.open, sp.end - sp.open);
    if (sp.kind === 'code') parts.push(<code key={sp.start}>{str.slice(sp.start + 1, sp.end - 1)}</code>);
    else if (sp.kind === 'strong-em') parts.push(<strong key={sp.start}><em>{inner()}</em></strong>);
    else if (sp.kind === 'strong') parts.push(<strong key={sp.start}>{inner()}</strong>);
    else if (sp.kind === 'em') parts.push(<em key={sp.start}>{inner()}</em>);
    else parts.push(<del key={sp.start}>{inner()}</del>);
    last = sp.end;
  }
  if (last < to) parts.push(<React.Fragment key={`p${last}`}>{renderMathText(str.slice(last, to))}</React.Fragment>);
  return parts.length === 1 ? parts[0] : parts;
}

// Markdown images and links (`![alt](src)`, `[text](url)`): lib/inlineLeaves.ts holds the
// pattern and the rules, shared with the DunneNote export's (notebookExportService.js,
// markdownSpans). An import keeps only a picture's reference, never the file, so a figure becomes
// a placeholder that says so; a web link keeps its target; any other link keeps only its text.
function renderMarkdownInline(text: string): React.ReactNode {
  if (!text.includes('](')) return renderEmphasis(text);
  const parts: React.ReactNode[] = [];
  let last = 0;
  const masked = maskMath(text);
  for (const mm of masked.matchAll(MD_LINK)) {
    const at = mm.index ?? 0;
    const m = linkGroupsAt(text, at, mm);
    if (at > last) parts.push(<React.Fragment key={`t${at}`}>{renderEmphasis(text.slice(last, at))}</React.Fragment>);
    const [, bang, label, url] = m;
    if (bang) {
      const alt = label.replace(/[*_`~]/g, '').trim();
      parts.push(
        <em key={`f${at}`} className="reader-figure-placeholder" data-ann-skip="">
          [Figure{alt ? `: ${alt}` : ''}, image not included]
        </em>
      );
    } else {
      const href = linkTarget(url);
      parts.push(
        href ? (
          <a
            key={`a${at}`}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
          >
            {renderEmphasis(label || url)}
          </a>
        ) : (
          <React.Fragment key={`l${at}`}>{renderEmphasis(label)}</React.Fragment>
        )
      );
    }
    last = at + m[0].length;
  }
  if (last === 0) return renderEmphasis(text);
  if (last < text.length) parts.push(<React.Fragment key={`t${last}`}>{renderEmphasis(text.slice(last))}</React.Fragment>);
  return parts;
}

export function renderInlineText(text?: string | null): React.ReactNode {
  if (!text) return null;
  return renderMarkdownInline(String(text));
}

/** One piece of a highlighted run: the leaf's own markup, then its highlights around it. */
function renderPiece(piece: Piece, key: string): React.ReactNode {
  const { leaf } = piece;
  let node: React.ReactNode;
  if (leaf.kind === 'math') node = <MathRenderer latex={leaf.text} displayMode={leaf.display} annLen={leaf.plain.length} />;
  else if (leaf.kind === 'code') node = <code>{piece.text}</code>;
  else if (leaf.kind === 'figure') {
    node = (
      <em className="reader-figure-placeholder" data-ann-skip="">
        [Figure{leaf.text ? `: ${leaf.text}` : ''}, image not included]
      </em>
    );
  } else node = piece.text;
  for (const m of [...leaf.marks].reverse()) {
    node = m === 'strong' ? <strong>{node}</strong> : m === 'em' ? <em>{node}</em> : <del>{node}</del>;
  }
  if (leaf.href) {
    node = (
      <a href={leaf.href} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>
        {node}
      </a>
    );
  }
  for (const h of [...piece.hls].reverse()) {
    if (h.kind === 'edit') {
      node = <ins className="lens-ins" title="Your change">{node}</ins>;
      continue;
    }
    node = (
      <mark
        className={`ann hl-${h.colour} ann-font-${h.font}${h.hasNote ? ' ann-has-note' : ''}`}
        data-ann-id={h.annId}
      >
        {node}
      </mark>
    );
  }
  return <React.Fragment key={key}>{node}</React.Fragment>;
}

/**
 * Inline text with highlights (chunk 4b). `base` is where this run starts in its unit's plain
 * text (lib/annotationRanges.ts). Renders as renderInlineText does, cut at highlight edges.
 */
export function renderHighlightedText(text: string | null | undefined, base: number, hls: Highlight[] | undefined): React.ReactNode {
  if (!text) return null;
  if (!hls || hls.length === 0) return renderInlineText(text);
  const { pieces } = splitLeaves(inlineLeaves(text), base, hls);
  return pieces.map((p, i) => renderPiece(p, String(i)));
}

/** Plain-text start of each sentence of a paragraph unit (sentences joined by one space). */
function sentenceBases(sentences: string[]): number[] {
  const out: number[] = [];
  let at = 0;
  for (const s of sentences) {
    out.push(at);
    at += sentencePlainLength(s) + 1;
  }
  return out;
}

/** The text a quote block shows: its Source tags removed. */
function quoteText(text?: string | null): string {
  return (text || '')
    .replace(/\s*\[Source \d+\]/g, '')
    .replace(/\s*\(Sources? \d+(?:\s*-\s*\d+)?(?:\s*,\s*\d+(?:\s*-\s*\d+)?)*\)/g, '')
    .replace(SOURCE_TAG_LISTS, '')
    .trim();
}

function getAlignClass(align?: string): string | undefined {
  if (align === 'center') return 'align-center';
  if (align === 'right') return 'align-right';
  return undefined;
}

/**
 * Model tag lists such as "[Source 5, Source 6]" or "[Sources 2-4]". They are
 * stripped from each sentence AFTER splitting and never filtered out, so the
 * sentence count (and with it Source chip placement, TTS indices and the
 * DunneNote export, notebookExportService SOURCE_TAG_LISTS) stays unchanged.
 */
const SOURCE_TAG_LISTS = /\s*\[Sources?\s+\d+(?:\s*[,–-]\s*(?:Sources?\s+)?\d+)*\]/gi;

export function stripSourceTagLists(text: string): string {
  return text.replace(SOURCE_TAG_LISTS, '').trim();
}

export function extractSentencesFromBlock(block: CanonicalBlockType): string[] {
  // A list item is one sentence, whatever it holds, so places in a list stay the items'.
  if (block.type === 'list') return (block.items || []).map((it) => (typeof it === 'string' ? quoteText(it) : ''));
  if (block.type !== 'paragraph') return [];
  const p = block as ParagraphBlock;
  const cleaned = (p.text || '')
    .replace(/\s*\[Source \d+\]/g, '')
    .replace(/\s*\(Sources? \d+(?:\s*-\s*\d+)?(?:\s*,\s*\d+(?:\s*-\s*\d+)?)*\)/g, '')
    .trim();
  if (!cleaned) return [];
  if (p.sentences && p.sentences.length > 0) {
    const stored = (p.sentences as ParagraphSentence[])
      .map((s) =>
        (s.text || '')
          .replace(/\s*\[Source \d+\]/g, '')
          .replace(/\s*\(Sources? \d+(?:\s*-\s*\d+)?(?:\s*,\s*\d+(?:\s*-\s*\d+)?)*\)/g, '')
          .trim()
      )
      .filter(Boolean)
      .map(stripSourceTagLists);
    return mendSplitEmphasis(mendSplitMarkdownLinks(stored));
  }
  return mendSplitEmphasis(mendSplitMarkdownLinks(splitIntoSentences(cleaned).map(stripSourceTagLists)));
}

export interface CanonicalBlockProps {
  block: CanonicalBlockType;
  isTtsActive?: boolean;
  activeSentenceIndex?: number | null;
  sentenceOffset?: number;
  onSentenceClick?: (globalIndex: number) => void;
  provenanceRow?: ParagraphAttribution | null;
  activeRunIndex?: number | null;
  hoveredRunIndex?: number | null;
  onHoverRun?: (runIndex: number | null) => void;
  onClickRun?: (runIndex: number, chipEl: HTMLElement) => void;
  onClickSingleChip?: (chipEl: HTMLElement) => void;
  isSingleChipActive?: boolean;
  /**
   * Annotation unit key (chunk 4b): the block's id. When set, the block's text elements carry
   * data-ann-unit so a selection can be measured, and `highlights` (by unit key) are drawn.
   */
  unitKey?: string;
  highlights?: Map<string, Highlight[]>;
  /**
   * Research (roadmap 5c): typeset the formulas DunneLens read from a PDF (`block.mathOverlay`)
   * over the page's text, marked as derived. Off: the page's text, word for word.
   */
  typesetFormulas?: boolean;
  /** Sentences whose figures could not be confirmed when the chapter was written. */
  figureFlags?: readonly FigureFlag[];
  /** The book's abbreviations; choosing one in the text shows its full name. */
  glossary?: GlossaryLookup | null;
}

interface CanonicalParagraphProps {
  glossary?: GlossaryLookup | null;
  figureFlags?: readonly FigureFlag[];
  block: ParagraphBlock;
  isTtsActive?: boolean;
  activeSentenceIndex?: number | null;
  sentenceOffset?: number;
  onSentenceClick?: (globalIndex: number) => void;
  provenanceRow?: ParagraphAttribution | null;
  activeRunIndex?: number | null;
  hoveredRunIndex?: number | null;
  onHoverRun?: (runIndex: number | null) => void;
  onClickRun?: (runIndex: number, chipEl: HTMLElement) => void;
  onClickSingleChip?: (chipEl: HTMLElement) => void;
  isSingleChipActive?: boolean;
  unitKey?: string;
  highlights?: Map<string, Highlight[]>;
}

interface RunChipProps {
  activeRunIndex?: number | null;
  hoveredRunIndex?: number | null;
  onHoverRun?: (runIndex: number | null) => void;
  onClickRun?: (runIndex: number, chipEl: HTMLElement) => void;
}

/** The Source chips that stand after the last sentence of a run. */
function RunChips({ runs, activeRunIndex, hoveredRunIndex, onHoverRun, onClickRun }: RunChipProps & { runs: SegmentRun[] }) {
  return (
    <>
      {runs.map((run) => {
        const count = run.chunkIds?.length || 1;
        return (
          <button
            key={run.runIndex}
            type="button"
            data-ann-skip=""
            data-segment-run-index={run.runIndex}
            onMouseEnter={() => onHoverRun?.(run.runIndex)}
            onMouseLeave={() => onHoverRun?.(null)}
            onClick={(e) => {
              e.stopPropagation();
              onClickRun?.(run.runIndex, e.currentTarget);
            }}
            className={`segment-source-chip ${
              activeRunIndex === run.runIndex ? 'active' : hoveredRunIndex === run.runIndex ? 'hovered' : ''
            }`}
            aria-label={`Show the source of passage ${run.runIndex + 1}`}
            aria-expanded={activeRunIndex === run.runIndex}
          >
            {count > 1 ? `Source (${count})` : 'Source'}
          </button>
        );
      })}
    </>
  );
}

/** The one Source chip of a paragraph or list whose links are not per sentence. */
function SingleChip({ onClick, active }: { onClick?: (chipEl: HTMLElement) => void; active?: boolean }) {
  return (
    <button
      type="button"
      data-ann-skip=""
      onClick={(e) => {
        e.stopPropagation();
        onClick?.(e.currentTarget);
      }}
      className={`segment-source-chip ${active ? 'active' : ''}`}
      aria-label="Show the source of this passage"
      aria-expanded={active}
    >
      Source
    </button>
  );
}

/**
 * A list of the Lens Reading. Each item counts as one sentence: it is read aloud, clicked and
 * linked to its source as a sentence of a paragraph is (linkedBlocks.ts).
 */
function LensList({
  block,
  activeSentenceIndex,
  sentenceOffset = 0,
  onSentenceClick,
  provenanceRow,
  onClickSingleChip,
  isSingleChipActive,
  unitKey,
  highlights,
  figureFlags,
  glossary,
  ...chips
}: Omit<CanonicalParagraphProps, 'block' | 'isTtsActive'> & { block: ListBlock }) {
  const items = extractSentencesFromBlock(block);
  const ListTag = block.ordered ? 'ol' : 'ul';
  const ungrounded = provenanceRow?.grounded === false || provenanceRow?.method === 'ungrounded';
  const runs = provenanceRow && !ungrounded ? groupSegmentsIntoRuns(provenanceRow.segments) : [];
  const lit = runs.filter((r) => r.runIndex === chips.hoveredRunIndex || r.runIndex === chips.activeRunIndex);
  const seenTerms = new Set<string>();
  const status = !ungrounded ? null
    : provenanceRow?.fallback_reason === 'not_verified' ? 'Sources not checked yet.'
      : provenanceRow?.method === 'unverified' ? 'Source check incomplete: candidate passages were found but not verified.'
        : null;
  return (
    <>
      {status && <p className="font-ui not-italic text-caption text-ink-muted" data-ann-skip="">{status}</p>}
      <ListTag start={block.ordered && block.start && block.start > 1 ? block.start : undefined}>
        {items.map((item, i) => {
          const at = sentenceOffset + i;
          const unit = unitKey ? `${unitKey}/${i}` : undefined;
          const hls = unit ? highlights?.get(unit) : undefined;
          const drawn = hls && hls.length ? renderHighlightedText(item, 0, hls) : renderInlineText(item);
          const shown = glossary ? withGlossary(drawn, item, glossary, seenTerms) : drawn;
          const run = runs.find((r) => i >= r.sentenceStart && i <= r.sentenceEnd);
          const look = [
            'sentence-span',
            ungrounded ? 'text-ink-muted underline decoration-dotted decoration-ink-muted/50' : '',
            lit.some((r) => i >= r.sentenceStart && i <= r.sentenceEnd) ? 'segment-highlighted' : '',
            activeSentenceIndex === at ? 'tts-active' : '',
            onSentenceClick ? 'cursor-pointer' : '',
          ].filter(Boolean).join(' ');
          return (
            <li key={i} data-ann-unit={item ? unit : undefined}>
              {ungrounded && !status && <span className="sr-only" data-ann-skip="">No source paragraph. </span>}
              <span
                data-sentence-index={at}
                className={look}
                title={ungrounded ? 'No source paragraph' : undefined}
                onClick={() => onSentenceClick?.(at)}
                onMouseEnter={() => { if (run) chips.onHoverRun?.(run.runIndex); }}
                onMouseLeave={() => { if (run) chips.onHoverRun?.(null); }}
              >
                {figureFlags && figureFlagFor(item, figureFlags) ? <span className="figure-doubt">{shown}</span> : shown}
                <RunChips runs={runs.filter((r) => Math.min(r.sentenceEnd, items.length - 1) === i)} {...chips} />
              </span>
              {provenanceRow && !ungrounded && runs.length === 0 && i === items.length - 1 && (
                <SingleChip onClick={onClickSingleChip} active={isSingleChipActive} />
              )}
            </li>
          );
        })}
      </ListTag>
    </>
  );
}

function CanonicalParagraph({
  block,
  isTtsActive,
  activeSentenceIndex,
  sentenceOffset = 0,
  onSentenceClick,
  provenanceRow,
  activeRunIndex,
  hoveredRunIndex,
  onHoverRun,
  onClickRun,
  onClickSingleChip,
  isSingleChipActive,
  unitKey,
  highlights,
  figureFlags,
  glossary,
}: CanonicalParagraphProps) {
  const paragraphRef = React.useRef<HTMLParagraphElement>(null);

  const sentences = extractSentencesFromBlock(block);
  const unitHls = unitKey ? highlights?.get(unitKey) : undefined;
  const bases = unitHls && unitHls.length ? sentenceBases(sentences) : null;
  const seenTerms = new Set<string>();
  const renderSentence = (sent: string, sIdx: number) => {
    const drawn = bases ? renderHighlightedText(sent, bases[sIdx], unitHls) : renderInlineText(sent);
    const shown = glossary ? withGlossary(drawn, sent, glossary, seenTerms) : drawn;
    return figureFlags && figureFlagFor(sent, figureFlags) ? <span className="figure-doubt">{shown}</span> : shown;
  };
  const unitAttr = unitKey && sentences.length > 0 ? unitKey : undefined;
  const runs = provenanceRow && provenanceRow.grounded !== false && provenanceRow.method !== 'ungrounded'
    ? groupSegmentsIntoRuns(provenanceRow.segments)
    : [];

  const isUngrounded =
    provenanceRow?.grounded === false || provenanceRow?.method === 'ungrounded';

  React.useEffect(() => {
    if (import.meta.env.DEV && paragraphRef.current && provenanceRow && !isUngrounded) {
      // A grounded paragraph without segments (an edited one, chunk 4a) has one paragraph-level chip.
      const expected = runs.length || 1;
      const rendered = paragraphRef.current.querySelectorAll('.segment-source-chip').length;
      if (expected !== rendered) {
        console.error(
          `[ChipMismatch] para ${provenanceRow.paragraph_index}: expected ${expected}, rendered ${rendered}`
        );
      }
    }
  }, [runs.length, provenanceRow, isUngrounded]);

  const hasActiveChip =
    (activeRunIndex !== null && activeRunIndex !== undefined) || Boolean(isSingleChipActive);

  const isAnySentenceActive =
    activeSentenceIndex !== null &&
    activeSentenceIndex !== undefined &&
    activeSentenceIndex >= sentenceOffset &&
    activeSentenceIndex < sentenceOffset + sentences.length;
  const isParagraphTtsActive = Boolean(isTtsActive || isAnySentenceActive);

  if (provenanceRow) {
    if (runs.length > 0) {
      return (
        <p
          ref={paragraphRef}
          className="reader-paragraph"
          data-ann-unit={unitAttr}
          data-tts-active={isParagraphTtsActive ? 'true' : 'false'}
          data-source-page={block.sourcePage !== undefined ? block.sourcePage : undefined}
          data-has-active-chip={hasActiveChip ? 'true' : undefined}
        >
          {sentences.map((sent, sIdx) => {
            const globalIdx = sentenceOffset + sIdx;
            const isTtsCurrent = activeSentenceIndex === globalIdx;
            const matchingRuns = runs.filter(
              (r) => Math.min(r.sentenceEnd, sentences.length - 1) === sIdx
            );
            const hoveredRun =
              hoveredRunIndex !== null && hoveredRunIndex !== undefined
                ? runs.find((r) => r.runIndex === hoveredRunIndex)
                : null;
            const activeRun =
              activeRunIndex !== null && activeRunIndex !== undefined
                ? runs.find((r) => r.runIndex === activeRunIndex)
                : null;
            const isHighlighted = Boolean(
              (hoveredRun && sIdx >= hoveredRun.sentenceStart && sIdx <= hoveredRun.sentenceEnd) ||
              (activeRun && sIdx >= activeRun.sentenceStart && sIdx <= activeRun.sentenceEnd)
            );

            const runForSentence = runs.find(
              (r) => sIdx >= r.sentenceStart && sIdx <= r.sentenceEnd
            );

            return (
              <React.Fragment key={sIdx}>
                <span
                  data-sentence-index={globalIdx}
                  className={`sentence-span ${isHighlighted ? 'segment-highlighted' : ''} ${
                    isTtsCurrent ? 'tts-active' : ''
                  } ${onSentenceClick ? 'cursor-pointer' : ''}`.trim()}
                  onClick={() => onSentenceClick?.(globalIdx)}
                  onMouseEnter={() => {
                    if (runForSentence) onHoverRun?.(runForSentence.runIndex);
                  }}
                  onMouseLeave={() => {
                    if (runForSentence) onHoverRun?.(null);
                  }}
                >
                  {renderSentence(sent, sIdx)}
                  <RunChips runs={matchingRuns} {...{ activeRunIndex, hoveredRunIndex, onHoverRun, onClickRun }} />
                </span>
                {sIdx < sentences.length - 1 ? ' ' : ''}
              </React.Fragment>
            );
          })}
        </p>
      );
    }

    // If ungrounded: honest silence on chips, but preserve sentence-index structure
    if (isUngrounded) {
      return (
        <p
          ref={paragraphRef}
          className="reader-paragraph"
          data-ann-unit={unitAttr}
          data-tts-active={isParagraphTtsActive ? 'true' : 'false'}
          data-source-page={block.sourcePage !== undefined ? block.sourcePage : undefined}
        >
          {provenanceRow?.fallback_reason === 'not_verified' ? (
            <span className="block font-ui not-italic text-caption text-ink-muted" data-ann-skip="">
              Sources not checked yet.
            </span>
          ) : provenanceRow?.method === 'unverified' ? (
            <span className="block font-ui not-italic text-caption text-ink-muted" data-ann-skip="">
              Source check incomplete: candidate passages were found but not verified.
            </span>
          ) : (
            <span className="sr-only" data-ann-skip="">No source paragraph. </span>
          )}
          {sentences.map((sent, sIdx) => {
            const globalIdx = sentenceOffset + sIdx;
            const isTtsCurrent = activeSentenceIndex === globalIdx;
            return (
              <React.Fragment key={sIdx}>
                <span
                  data-sentence-index={globalIdx}
                  className={`sentence-span text-ink-muted underline decoration-dotted decoration-ink-muted/50 ${
                    isTtsCurrent ? 'tts-active' : ''
                  } ${onSentenceClick ? 'cursor-pointer' : ''}`.trim()}
                  title="No source paragraph"
                  onClick={() => onSentenceClick?.(globalIdx)}
                >
                  {renderSentence(sent, sIdx)}
                </span>
                {sIdx < sentences.length - 1 ? ' ' : ''}
              </React.Fragment>
            );
          })}
        </p>
      );
    }

    // Fallback: grounded paragraph with no segments -> single paragraph-level chip at the end
    return (
      <p
        ref={paragraphRef}
        className="reader-paragraph"
        data-ann-unit={unitAttr}
        data-tts-active={isParagraphTtsActive ? 'true' : 'false'}
        data-source-page={block.sourcePage !== undefined ? block.sourcePage : undefined}
        data-has-active-chip={hasActiveChip ? 'true' : undefined}
      >
        {sentences.map((sent, sIdx) => {
          const globalIdx = sentenceOffset + sIdx;
          const isTtsCurrent = activeSentenceIndex === globalIdx;
          return (
            <React.Fragment key={sIdx}>
              <span
                data-sentence-index={globalIdx}
                className={`sentence-span ${isTtsCurrent ? 'tts-active' : ''} ${
                  onSentenceClick ? 'cursor-pointer' : ''
                }`.trim()}
                onClick={() => onSentenceClick?.(globalIdx)}
              >
                {renderSentence(sent, sIdx)}
              </span>
              {sIdx < sentences.length - 1 ? ' ' : ''}
            </React.Fragment>
          );
        })}
        <SingleChip onClick={onClickSingleChip} active={isSingleChipActive} />
      </p>
    );
  }

  return (
    <p
      ref={paragraphRef}
      className="reader-paragraph"
      data-ann-unit={unitAttr}
      data-tts-active={isParagraphTtsActive ? 'true' : 'false'}
      data-source-page={block.sourcePage !== undefined ? block.sourcePage : undefined}
    >
      {sentences.length > 0 ? (
        sentences.map((sent, sIdx) => {
          const globalIdx = sentenceOffset + sIdx;
          const isTtsCurrent = activeSentenceIndex === globalIdx;
          return (
            <React.Fragment key={sIdx}>
              <span
                data-sentence-index={globalIdx}
                className={`sentence-span ${isTtsCurrent ? 'tts-active' : ''} ${
                  onSentenceClick ? 'cursor-pointer' : ''
                }`.trim()}
                onClick={() => onSentenceClick?.(globalIdx)}
              >
                {renderSentence(sent, sIdx)}
              </span>
              {sIdx < sentences.length - 1 ? ' ' : ''}
            </React.Fragment>
          );
        })
      ) : (
        renderInlineText(
          (block.text || '')
            .replace(/\s*\[Source \d+\]/g, '')
            .replace(/\s*\(Sources? \d+(?:\s*-\s*\d+)?(?:\s*,\s*\d+(?:\s*-\s*\d+)?)*\)/g, '')
            .replace(SOURCE_TAG_LISTS, '')
            .trim()
        )
      )}
    </p>
  );
}

function CanonicalBlockView({
  block,
  isTtsActive = false,
  activeSentenceIndex,
  sentenceOffset = 0,
  onSentenceClick,
  provenanceRow,
  activeRunIndex,
  hoveredRunIndex,
  onHoverRun,
  onClickRun,
  onClickSingleChip,
  isSingleChipActive,
  unitKey,
  highlights,
  figureFlags,
  glossary,
  typesetFormulas,
}: CanonicalBlockProps): React.ReactElement | null {
  const formulas =
    typesetFormulas && (block.type === 'paragraph' || block.type === 'quote')
      ? validOverlay(block.text, block.mathOverlay)
      : [];
  if (formulas.length > 0 && (block.type === 'paragraph' || block.type === 'quote')) {
    const body = <FormulaLayerText text={block.text} overlay={formulas} />;
    return block.type === 'quote' ? (
      <blockquote><p>{body}</p></blockquote>
    ) : (
      <p className="reader-paragraph" data-source-page={block.sourcePage}>{body}</p>
    );
  }
  const hlFor = (key: string | undefined) => (key ? highlights?.get(key) : undefined);
  const unitText = (text: string | undefined | null, key: string | undefined) => {
    const hls = hlFor(key);
    return hls && hls.length ? renderHighlightedText(text, 0, hls) : renderInlineText(text);
  };
  switch (block.type) {
    case 'paragraph': {
      const para = block as ParagraphBlock;
      // Verse in the original text: whole, with its lines; sentences would join them.
      if (para.verse && !provenanceRow && !unitKey) {
        return <p className="reader-paragraph canonical-verse">{renderInlineText(para.text)}</p>;
      }
      return (
        <CanonicalParagraph
          block={block as ParagraphBlock}
          isTtsActive={isTtsActive}
          activeSentenceIndex={activeSentenceIndex}
          sentenceOffset={sentenceOffset}
          onSentenceClick={onSentenceClick}
          provenanceRow={provenanceRow}
          activeRunIndex={activeRunIndex}
          hoveredRunIndex={hoveredRunIndex}
          onHoverRun={onHoverRun}
          onClickRun={onClickRun}
          onClickSingleChip={onClickSingleChip}
          isSingleChipActive={isSingleChipActive}
          unitKey={unitKey}
          highlights={highlights}
          figureFlags={figureFlags}
          glossary={glossary}
        />
      );
    }

    case 'heading': {
      const level = block.level ?? 2;
      const unit = block.text ? unitKey : undefined;
      if (level <= 2) {
        return <h2 data-ann-unit={unit}>{unitText(block.text, unit)}</h2>;
      }
      if (level === 3) {
        return <h3 data-ann-unit={unit}>{unitText(block.text, unit)}</h3>;
      }
      return <h4 data-ann-unit={unit}>{unitText(block.text, unit)}</h4>;
    }

    case 'quote': {
      // Strip inline [Source N] citation markers — backend provenance
      // bookkeeping, not reader UX. Same for [Source N][Source M] chains
      // and parenthetical (Sources N-M) variants.
      const cleaned = quoteText(block.text);
      const unit = block.text ? unitKey : undefined;
      return (
        <blockquote>
          <p data-ann-unit={unit} className={block.verse ? 'canonical-verse' : undefined}>{unitText(cleaned, unit)}</p>
        </blockquote>
      );
    }

    case 'list': {
      if (sentenceOffset !== undefined && onSentenceClick && !block.depth && !block.continues && (block.items || []).every((it) => typeof it === 'string')) {
        return (
          <LensList
            block={block as ListBlock}
            {...{ activeSentenceIndex, sentenceOffset, onSentenceClick, provenanceRow, activeRunIndex, hoveredRunIndex, onHoverRun, onClickRun, onClickSingleChip, isSingleChipActive, unitKey, highlights, figureFlags, glossary }}
          />
        );
      }
      const ListTag = block.ordered ? 'ol' : 'ul';
      const depth = Math.min(block.depth ?? 0, 4);
      return (
        <ListTag
          start={block.ordered && block.start && block.start > 1 ? block.start : undefined}
          className={[depth ? `list-depth-${depth}` : '', block.continues ? 'list-continues' : ''].filter(Boolean).join(' ') || undefined}
        >
          {(block.items || []).map((item, idx) => {
            if (typeof item === 'string') {
              const unit = unitKey ? `${unitKey}/${idx}` : undefined;
              return <li key={idx} data-ann-unit={unit}>{unitText(item, unit)}</li>;
            }
            return (
              <li key={idx}>
                <CanonicalBlock block={item} />
              </li>
            );
          })}
        </ListTag>
      );
    }

    case 'code':
      return (
        <pre className="canonical-code bg-panel border border-line rounded-lg p-4 font-mono text-sm leading-relaxed text-ink overflow-x-auto">
          <code className={block.language ? `language-${block.language}` : undefined}>
            {block.text}
          </code>
        </pre>
      );

    case 'separator':
      return <hr />;

    case 'callout':
      return (
        <aside className="canonical-callout">
          {block.title && (
            <p>
              <strong>{renderInlineText(block.title)}</strong>
            </p>
          )}
          {block.text && <p data-ann-unit={unitKey}>{unitText(block.text, unitKey)}</p>}
        </aside>
      );

    case 'table': {
      // Lens tables (aiNormalizer) carry `alignments`; Markdown imports carry `align`.
      const alignments = block.alignments ?? block.align;
      const table = (
        <table className="canonical-table">
          {block.caption && <caption>{renderInlineText(block.caption)}</caption>}
          {block.headers && block.headers.length > 0 && (
            <thead>
              <tr>
                {block.headers.map((h, idx) => (
                  <th key={idx} className={getAlignClass(alignments?.[idx] ?? undefined)}>
                    {renderInlineText(h)}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          {block.rows && block.rows.length > 0 && (
            <tbody>
              {block.rows.map((row, rowIdx) => (
                <tr key={rowIdx}>
                  {row.map((cell, colIdx) => (
                    <td key={colIdx} className={getAlignClass(alignments?.[colIdx] ?? undefined)}>
                      {renderInlineText(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          )}
        </table>
      );
      return block.detected === 'pdf' ? <DetectedTable sourceText={block.sourceText}>{table}</DetectedTable> : table;
    }

    default:
      return null;
  }
}

/**
 * A PDF block's text with the formulas DunneLens read from it typeset in place (roadmap 5c,
 * docs/MATHS_AND_TABLES.md). Each formula is derived, not the page's text, so it carries the
 * derived-text style (dotted underline) and says what the page has.
 */
/**
 * Memoised: read aloud re-renders the Reader at every sentence, and a chapter's blocks are many.
 * The Reader gives each block the active sentence only when it is one of its own and keeps its
 * handlers' identity (ReaderView, latestHandlers), so only the blocks that changed render again.
 */
export const CanonicalBlock = React.memo(CanonicalBlockView);

function FormulaLayerText({ text, overlay }: { text: string; overlay: ReturnType<typeof validOverlay> }) {
  return (
    <>
      {overlayParts(text, overlay).map((part, i) =>
        part.kind === 'text' ? (
          <React.Fragment key={i}>{renderInlineText(part.text)}</React.Fragment>
        ) : (
          <span
            key={i}
            className="research-formula"
            data-page-text={part.source}
            title={`Formula as DunneLens read it. The page has: ${part.source.trim()}`}
          >
            <span className="sr-only">Formula read by DunneLens: </span>
            <MathRenderer latex={part.latex} displayMode={part.display} />
          </span>
        )
      )}
    </>
  );
}

/**
 * A table DunneLens found in a PDF (roadmap 5b, docs/MATHS_AND_TABLES.md). The cells are the
 * page's own words, but the grid is DunneLens's reading of the page's rules, so it is marked,
 * and "Show as text" gives the lines exactly as the page has them.
 */
function DetectedTable({ sourceText, children }: { sourceText?: string; children: React.ReactNode }) {
  const [asText, setAsText] = React.useState(false);
  return (
    <figure className="canonical-detected-table">
      <figcaption className="canonical-detected-bar">
        <Badge tone="info" title="DunneLens arranged these lines from the PDF into a table. Check it against the page.">
          Detected table
        </Badge>
        {sourceText ? (
          <Button size="sm" variant="quiet" aria-pressed={asText} onClick={() => setAsText((v) => !v)}>
            {asText ? 'Show as table' : 'Show as text'}
          </Button>
        ) : null}
      </figcaption>
      {asText && sourceText ? <div className="canonical-detected-source">{sourceText}</div> : children}
    </figure>
  );
}

/**
 * The annotation units of a Lens chapter, as this file renders them (lib/annotationRanges.ts;
 * backend/services/annotations/anchor.js builds the same). Keys are block ids (`lp-i<n>` for a
 * block written before ids existed); a plain list item is `<id>/<index>`.
 */
export function annotationUnits(blocks: CanonicalBlockType[]): Map<string, UnitModel> {
  const out = new Map<string, UnitModel>();
  blocks.forEach((b, i) => {
    const key = (b as { id?: string }).id || `lp-i${i}`;
    switch (b.type) {
      case 'paragraph': {
        const sentences = extractSentencesFromBlock(b);
        if (sentences.length) out.set(key, unitModel(key, sentences));
        break;
      }
      case 'heading':
      case 'callout':
        if (b.text) out.set(key, unitModel(key, [b.text]));
        break;
      case 'quote':
        if (b.text) out.set(key, unitModel(key, [quoteText(b.text)]));
        break;
      case 'list':
        (b.items || []).forEach((it, idx) => {
          if (typeof it === 'string') out.set(`${key}/${idx}`, unitModel(`${key}/${idx}`, [it]));
        });
        break;
      default:
        break;
    }
  });
  return out;
}
