/**
 * Highlights and notes on the Lens Reading (chunk 4b, docs/LENS_EDITING_AND_ANNOTATIONS.md).
 *
 * An annotation's ranges are offsets in a unit's PLAIN TEXT (lib/inlineLeaves.ts): a Lens
 * paragraph's sentences as shown, joined by one space; a heading, quote or callout's text; one
 * plain list item. The backend (services/annotations/anchor.js) builds the same text to say
 * whether each annotation still matches; here the Reader measures selections, snaps them, and
 * cuts the rendered leaves at highlight edges.
 *
 * DOM contract (CanonicalBlock.tsx): each unit's element carries data-ann-unit="<key>"; source
 * chips, screen-reader notes and figure placeholders carry data-ann-skip; typeset mathematics
 * carries data-ann-atom with data-ann-len (its source length) and is never cut.
 * Plain TypeScript only: backend tests load the pure part in Node.
 */
import { inlineLeaves, plainOfLeaves, type Leaf } from './inlineLeaves.ts';

export const HL_COLOURS = ['yellow', 'green', 'blue', 'pink', 'purple'] as const;
export const HL_FONTS = ['reading', 'italic', 'sans', 'display', 'mono'] as const;
export type HlColour = (typeof HL_COLOURS)[number];
export type HlFont = (typeof HL_FONTS)[number];
export type SnapMode = 'exact' | 'words' | 'sentence' | 'paragraph';

export interface AnnRange {
  blockId: string;
  start: number;
  end: number;
  text: string;
}

export interface Annotation {
  id: string;
  smartChapterId: string;
  ranges: AnnRange[];
  quote: string;
  prefix: string;
  suffix: string;
  colour: HlColour;
  font: HlFont;
  note: string;
  createdAt: string;
  updatedAt: string;
  status: 'anchored' | 'moved' | 'orphaned';
}

/** One highlighted stretch of one unit. */
export interface Highlight {
  annId: string;
  start: number;
  end: number;
  colour: HlColour;
  font: HlFont;
  hasNote: boolean;
  /** Draw order: earlier annotations sit outside later ones. */
  order: number;
  /** 'edit': words the reader added to what DunneLens wrote, drawn as <ins>, not a highlight. */
  kind?: 'edit';
}

export interface UnitModel {
  key: string;
  plain: string;
  /** Plain offset where each sentence starts (one entry for a unit that is not a paragraph). */
  sentenceStarts: number[];
  /** [start, end) of each piece of mathematics: a range never cuts one. */
  atoms: Array<[number, number]>;
}

/** A unit from its sentences as the Reader renders them, joined by one space. */
export function unitModel(key: string, sentences: string[]): UnitModel {
  let plain = '';
  const sentenceStarts: number[] = [];
  const atoms: Array<[number, number]> = [];
  sentences.forEach((s, i) => {
    if (i > 0) plain += ' ';
    sentenceStarts.push(plain.length);
    for (const leaf of inlineLeaves(s)) {
      if (leaf.kind === 'math') atoms.push([plain.length, plain.length + leaf.plain.length]);
      plain += leaf.plain;
    }
  });
  return { key, plain, sentenceStarts, atoms };
}

/** Where a range's words are in the unit now: at its offsets, else the occurrence nearest them. */
export function resolveLocal(range: AnnRange, unit: UnitModel | undefined): [number, number] | null {
  if (!unit || !range.text) return null;
  if (unit.plain.slice(range.start, range.end) === range.text) return [range.start, range.end];
  let best = -1;
  for (let i = unit.plain.indexOf(range.text); i >= 0; i = unit.plain.indexOf(range.text, i + 1)) {
    if (best < 0 || Math.abs(i - range.start) < Math.abs(best - range.start)) best = i;
  }
  return best < 0 ? null : [best, best + range.text.length];
}

/** The highlights of one chapter, by unit key. Orphaned annotations and other chapters are left out. */
export function highlightsByUnit(
  annotations: Annotation[],
  units: Map<string, UnitModel>,
  smartChapterId: string
): Map<string, Highlight[]> {
  const out = new Map<string, Highlight[]>();
  annotations.forEach((a, order) => {
    if (a.status === 'orphaned' || a.smartChapterId !== smartChapterId) return;
    for (const r of a.ranges) {
      const at = resolveLocal(r, units.get(r.blockId));
      if (!at) continue;
      const list = out.get(r.blockId) ?? [];
      list.push({ annId: a.id, start: at[0], end: at[1], colour: a.colour, font: a.font, hasNote: Boolean(a.note), order });
      out.set(r.blockId, list);
    }
  });
  return out;
}

const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);

/**
 * A selection snapped to whole words, sentences or the whole unit, never cutting mathematics,
 * with surrounding white space trimmed. Returns null when nothing is left.
 */
export function snapRange(unit: UnitModel, start: number, end: number, mode: SnapMode): [number, number] | null {
  const text = unit.plain;
  let s = Math.max(0, Math.min(start, text.length));
  let e = Math.max(s, Math.min(end, text.length));
  if (mode === 'paragraph') {
    s = 0;
    e = text.length;
  } else if (mode === 'sentence') {
    const starts = unit.sentenceStarts.length ? unit.sentenceStarts : [0];
    s = [...starts].reverse().find((x) => x <= s) ?? 0;
    const next = starts.find((x) => x >= e && x > s);
    e = next === undefined ? text.length : next;
  } else if (mode === 'words') {
    while (s > 0 && !isSpace(text[s - 1]) && !isSpace(text[s])) s--;
    while (e < text.length && e > 0 && !isSpace(text[e - 1]) && !isSpace(text[e])) e++;
  }
  for (const [a, b] of unit.atoms) {
    if (s > a && s < b) s = a;
    if (e > a && e < b) e = b;
  }
  while (s < e && isSpace(text[s])) s++;
  while (e > s && isSpace(text[e - 1])) e--;
  return e > s ? [s, e] : null;
}

/** A piece of a leaf and the highlights that cover it (outermost first). */
export interface Piece {
  leaf: Leaf;
  /** The shown text of this piece (all of it for mathematics and figures). */
  text: string;
  hls: Highlight[];
}

/**
 * Cuts the leaves of one sentence (starting at plain offset `base` in its unit) at the edges of
 * the highlights. Text and code are cut; mathematics is highlighted whole when any part of it
 * is; figures never are. Returns the pieces and the offset after the sentence.
 */
export function splitLeaves(leaves: Leaf[], base: number, hls: Highlight[]): { pieces: Piece[]; end: number } {
  const pieces: Piece[] = [];
  let cursor = base;
  const sorted = [...hls].sort((a, b) => a.order - b.order);
  for (const leaf of leaves) {
    const len = leaf.plain.length;
    const from = cursor;
    const to = cursor + len;
    cursor = to;
    if (leaf.kind === 'figure' || len === 0) {
      pieces.push({ leaf, text: leaf.text, hls: [] });
      continue;
    }
    if (leaf.kind === 'math') {
      pieces.push({ leaf, text: leaf.text, hls: sorted.filter((h) => h.start < to && h.end > from) });
      continue;
    }
    const cuts = new Set<number>([from, to]);
    for (const h of sorted) {
      if (h.start > from && h.start < to) cuts.add(h.start);
      if (h.end > from && h.end < to) cuts.add(h.end);
    }
    const points = [...cuts].sort((a, b) => a - b);
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i];
      const b = points[i + 1];
      pieces.push({ leaf, text: leaf.text.slice(a - from, b - from), hls: sorted.filter((h) => h.start <= a && h.end >= b) });
    }
  }
  return { pieces, end: cursor };
}

/** Plain length of one sentence. */
export const sentencePlainLength = (sentence: string): number => plainOfLeaves(inlineLeaves(sentence)).length;

// ── DOM ──────────────────────────────────────────────────────────────────────

type DomPiece = { node: Node; len: number; atom: boolean };

function domPieces(el: Element, out: DomPiece[] = []): DomPiece[] {
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === 3) {
      out.push({ node: child, len: (child as Text).data.length, atom: false });
    } else if (child.nodeType === 1) {
      const e = child as Element;
      if (e.hasAttribute('data-ann-skip') || e.hasAttribute('data-ann-unit')) continue;
      if (e.hasAttribute('data-ann-atom')) out.push({ node: e, len: Number(e.getAttribute('data-ann-len')) || 0, atom: true });
      else domPieces(e, out);
    }
  }
  return out;
}

/** The plain offset in a unit element of a boundary point (container, offset). */
export function unitOffset(unitEl: Element, container: Node, offset: number, isEnd: boolean): number {
  const doc = unitEl.ownerDocument;
  const at = doc.createRange();
  at.setStart(container, offset);
  let acc = 0;
  for (const p of domPieces(unitEl)) {
    if (!p.atom && p.node === container) return acc + Math.min(offset, p.len);
    if (p.atom && p.node.contains(container)) return acc + (isEnd ? p.len : 0);
    const endsBefore = at.comparePoint(p.node, p.atom ? p.node.childNodes.length : p.len) <= 0;
    if (!endsBefore) return acc;
    acc += p.len;
  }
  return acc;
}

export interface SelectedUnit {
  key: string;
  start: number;
  end: number;
}

/** The units a DOM range covers inside root, with plain offsets (unsnapped). */
export function rangeToUnits(range: Range, root: Element): SelectedUnit[] {
  const out: SelectedUnit[] = [];
  for (const el of Array.from(root.querySelectorAll('[data-ann-unit]'))) {
    if (!range.intersectsNode(el)) continue;
    const key = el.getAttribute('data-ann-unit') || '';
    const total = domPieces(el).reduce((n, p) => n + p.len, 0);
    const start = el.contains(range.startContainer) ? unitOffset(el, range.startContainer, range.startOffset, false) : 0;
    const end = el.contains(range.endContainer) ? unitOffset(el, range.endContainer, range.endOffset, true) : total;
    if (end > start) out.push({ key, start, end });
  }
  return out;
}

// ── Sentences of the original (Compare) ──────────────────────────────────────

/** Characters of a text that are not white space. */
const inkOf = (text: string): number => text.replace(/\s+/g, '').length;

/** The same up to an offset of a unit's plain text; mathematics counts whole, as in the DOM. */
function inkBefore(unit: UnitModel, offset: number): number {
  let ink = 0;
  let at = 0;
  for (const [a, b] of unit.atoms) {
    if (a >= offset) break;
    ink += inkOf(unit.plain.slice(at, a)) + (b - a);
    at = b;
  }
  return at >= offset ? ink : ink + inkOf(unit.plain.slice(at, offset));
}

/** Text nodes, mathematics, and formulas shown over the page's text (data-page-text). */
function inkPieces(el: Element, out: Array<{ node: Node; ink: number; whole: boolean }> = []) {
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === 3) {
      out.push({ node: child, ink: inkOf((child as Text).data), whole: false });
    } else if (child.nodeType === 1) {
      const e = child as Element;
      const page = e.getAttribute('data-page-text');
      if (e.hasAttribute('data-ann-skip')) continue;
      if (page !== null) out.push({ node: e, ink: inkOf(page), whole: true });
      else if (e.hasAttribute('data-ann-atom')) out.push({ node: e, ink: Number(e.getAttribute('data-ann-len')) || 0, whole: true });
      else inkPieces(e, out);
    }
  }
  return out;
}

/** The offset in a text of its nth character that is not white space (from 0). */
function offsetOfInk(text: string, n: number): number {
  let left = n;
  for (let i = 0; i < text.length; i += 1) {
    if (/\s/.test(text[i])) continue;
    if (left === 0) return i;
    left -= 1;
  }
  return text.length;
}

/**
 * Where [start, end) of a unit's plain text is on the page, in the element that shows the unit.
 * White space is not counted: verse keeps its lines on the page, and plain text joins them.
 */
export function rangeInUnit(el: Element, unit: UnitModel, start: number, end: number): Range | null {
  const from = inkBefore(unit, start);
  const to = inkBefore(unit, end);
  if (to <= from) return null;
  const range = el.ownerDocument.createRange();
  let begun = false;
  let ink = 0;
  for (const p of inkPieces(el)) {
    const after = ink + p.ink;
    if (!begun && after > from) {
      begun = true;
      if (p.whole) range.setStartBefore(p.node);
      else range.setStart(p.node, offsetOfInk((p.node as Text).data, from - ink));
    }
    if (begun && after >= to) {
      if (p.whole) range.setEndAfter(p.node);
      else range.setEnd(p.node, offsetOfInk((p.node as Text).data, to - ink - 1) + 1);
      return range;
    }
    ink = after;
  }
  return null;
}
