/**
 * Inline Markdown as the Reader shows it (CanonicalBlock.tsx, renderInlineText), as a flat list of
 * leaves: runs of text with their emphasis, link, code, mathematics and figure placeholders.
 * Highlights (lib/annotationRanges.ts) are cut along these leaves, and each leaf's `plain` is its
 * share of the plain text that annotation offsets count (backend/services/annotations/anchor.js).
 *
 * Same parsing order as the Reader: mathematics is masked first, then links, then emphasis, so
 * emphasis may hold mathematics ("**$y$**") and a "*" inside mathematics never opens one.
 * Plain TypeScript only (no enums or parameter properties): backend tests load it in Node.
 */
import { findMathSpans, maskMath, unescapeDollars } from './mathSpans.ts';
import { emphasisSpans } from './emphasis.ts';
import { safeHttpUrl } from '../utils/safeUrl.ts';

export type LeafMark = 'strong' | 'em' | 'del';

export interface Leaf {
  kind: 'text' | 'math' | 'code' | 'figure';
  /** What the page shows: text (with \$ as $), code, the LaTeX body, or a figure's alt text. */
  text: string;
  /** Its share of the plain text: the text itself, the whole source of mathematics, '' for a figure. */
  plain: string;
  marks: LeafMark[];
  /** A web or mailto link target. */
  href?: string;
  /** Display mathematics. */
  display?: boolean;
}

export { maskMath } from './mathSpans.ts';

/**
 * Markdown images and links, as imported Markdown keeps them: `![alt](src)` and `[text](url)`.
 * A URL may hold one level of parentheses (Wikipedia) and a quoted title.
 */
export const MD_LINK = /(!?)\[([^\]\n]*)\]\(\s*((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"\n]*")?\s*\)/g;

const MD_LINK_STICKY = new RegExp(MD_LINK.source, 'y');

/** The link's groups, read from the original text at the masked match's position. */
export function linkGroupsAt(text: string, at: number, mm: RegExpMatchArray): string[] {
  MD_LINK_STICKY.lastIndex = at;
  const m = MD_LINK_STICKY.exec(text);
  if (m && m[0].length === mm[0].length) return [m[0], m[1], m[2], m[3]];
  // Mathematics inside the link: keep the masked match's shape, slice the original label.
  const labelStart = at + mm[1].length + 1;
  return [text.slice(at, at + mm[0].length), mm[1], text.slice(labelStart, labelStart + mm[2].length), mm[3]];
}

/** Where a link may go: the web and mailto only. */
export function linkTarget(url: string): string | undefined {
  if (/^mailto:\S+$/i.test(url)) return url;
  return /^https?:\/\//i.test(url) ? safeHttpUrl(url) : undefined;
}

function mathLeaves(text: string, marks: LeafMark[]): Leaf[] {
  const out: Leaf[] = [];
  let last = 0;
  const pushText = (s: string) => {
    if (!s) return;
    const shown = unescapeDollars(s);
    out.push({ kind: 'text', text: shown, plain: shown, marks });
  };
  for (const sp of findMathSpans(text)) {
    pushText(text.slice(last, sp.start));
    out.push({ kind: 'math', text: sp.body, plain: text.slice(sp.start, sp.end), marks, display: sp.display });
    last = sp.end;
  }
  pushText(text.slice(last));
  return out;
}

const KIND_MARKS: Record<string, LeafMark[]> = { 'strong-em': ['strong', 'em'], strong: ['strong'], em: ['em'], del: ['del'] };

function emphasisLeaves(str: string, masked: string, from: number, to: number, marks: LeafMark[]): Leaf[] {
  const spans = emphasisSpans(masked, from, to);
  if (!spans.length) return mathLeaves(str.slice(from, to), marks);
  const out: Leaf[] = [];
  let last = from;
  for (const sp of spans) {
    if (sp.start > last) out.push(...mathLeaves(str.slice(last, sp.start), marks));
    if (sp.kind === 'code') {
      const code = str.slice(sp.start + 1, sp.end - 1);
      out.push({ kind: 'code', text: code, plain: code, marks });
    } else {
      out.push(...emphasisLeaves(str, masked, sp.start + sp.open, sp.end - sp.open, [...marks, ...KIND_MARKS[sp.kind]]));
    }
    last = sp.end;
  }
  if (last < to) out.push(...mathLeaves(str.slice(last, to), marks));
  return out;
}

function emphasis(text: string): Leaf[] {
  if (!text) return [];
  if (!/[*`~]/.test(text)) return mathLeaves(text, []);
  return emphasisLeaves(text, maskMath(text), 0, text.length, []);
}

/** The leaves of one run of inline Markdown, in order. */
export function inlineLeaves(input: string | null | undefined): Leaf[] {
  const text = String(input ?? '');
  if (!text) return [];
  if (!text.includes('](')) return emphasis(text);
  const out: Leaf[] = [];
  let last = 0;
  const masked = maskMath(text);
  for (const mm of masked.matchAll(MD_LINK)) {
    const at = mm.index ?? 0;
    const m = linkGroupsAt(text, at, mm);
    if (at > last) out.push(...emphasis(text.slice(last, at)));
    const [, bang, label, url] = m;
    if (bang) {
      const alt = label.replace(/[*_`~]/g, '').trim();
      out.push({ kind: 'figure', text: alt, plain: '', marks: [] });
    } else {
      const href = linkTarget(url);
      out.push(...(href ? emphasis(label || url).map((l) => ({ ...l, href })) : emphasis(label)));
    }
    last = at + m[0].length;
  }
  if (last < text.length) out.push(...emphasis(text.slice(last)));
  return out;
}

export const plainOfLeaves = (leaves: Leaf[]): string => leaves.map((l) => l.plain).join('');

/** The plain text of one run of inline Markdown. */
export const plainOf = (text: string | null | undefined): string => plainOfLeaves(inlineLeaves(text));
