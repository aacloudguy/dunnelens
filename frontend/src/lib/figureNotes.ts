/**
 * Figures DunneLens could not confirm when it wrote a chapter (backend synthesis/figureCheck.js).
 * They are kept by sentence, so a sentence the reader edits or replaces loses its mark.
 */
export interface FigureFlag {
  sentence: string;
  /** absent: no passage has the number. mismatch: the original gives it for something else. */
  reason: 'absent' | 'mismatch';
  /** The original's own words, looked up in the text. */
  quote: string | null;
  /** The cell of the original's table the figure differs from. */
  table?: { row: string; column: string; value: string };
}

export function figureFlags(meta: unknown): FigureFlag[] {
  const flagged = (meta as { figure_check?: { flagged?: unknown } } | null | undefined)?.figure_check?.flagged;
  return Array.isArray(flagged) ? flagged.filter((f): f is FigureFlag => typeof f?.sentence === 'string') : [];
}

const key = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();

export function figureFlagFor(sentence: string, flags: readonly FigureFlag[]): FigureFlag | null {
  if (flags.length === 0) return null;
  const k = key(sentence);
  return flags.find((f) => key(f.sentence) === k) ?? null;
}
