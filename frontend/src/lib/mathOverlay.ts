/**
 * A PDF block's maths layer (roadmap 5c, docs/MATHS_AND_TABLES.md): formulas DunneLens read
 * from the PDF, kept beside the page's own text. Offsets are into `block.text`, ascending and
 * apart; `latex` has no delimiters. Copy of backend/utils/mathOverlay.js: keep them in step.
 */

export interface MathOverlaySpan {
  start: number;
  end: number;
  latex: string;
  display: boolean;
}

/** The overlay, when it fits `text`; else none of it (the layer is not this text's). */
export function validOverlay(text: string | undefined | null, overlay: unknown): MathOverlaySpan[] {
  if (typeof text !== 'string' || !Array.isArray(overlay) || overlay.length === 0) return [];
  let last = 0;
  for (const o of overlay as Partial<MathOverlaySpan>[]) {
    if (
      !o || !Number.isInteger(o.start) || !Number.isInteger(o.end) ||
      (o.start as number) < last || (o.end as number) <= (o.start as number) || (o.end as number) > text.length ||
      typeof o.latex !== 'string' || !o.latex.trim()
    ) {
      return [];
    }
    last = o.end as number;
  }
  return overlay as MathOverlaySpan[];
}

export type OverlayPart =
  | { kind: 'text'; text: string }
  | { kind: 'formula'; source: string; latex: string; display: boolean };

/** The text cut into the page's words and the formulas read over them, in order. */
export function overlayParts(text: string, overlay: MathOverlaySpan[]): OverlayPart[] {
  const parts: OverlayPart[] = [];
  let at = 0;
  for (const o of overlay) {
    if (o.start > at) parts.push({ kind: 'text', text: text.slice(at, o.start) });
    parts.push({ kind: 'formula', source: text.slice(o.start, o.end), latex: o.latex, display: o.display });
    at = o.end;
  }
  if (at < text.length) parts.push({ kind: 'text', text: text.slice(at) });
  return parts;
}
