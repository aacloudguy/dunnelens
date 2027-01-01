/**
 * Where the original text goes when it is shown with the Lens Reading (the Reader's Compare pane):
 * beside it or below it, and how much room it gets. Pure, so backend/tests/compare_layout_test.js
 * can load it. Lengths come in CSS pixels with the root font size, because the limits are in rem.
 */
export type CompareLayout = 'auto' | 'beside' | 'stacked';
export type CompareArrangement = 'beside' | 'stacked';

/** The original's share of the reading area. */
export const COMPARE_SHARE_DEFAULT = 0.5;
export const COMPARE_SHARE_MIN = 0.2;
export const COMPARE_SHARE_MAX = 0.8;

/** Smallest width at which two columns are still readable; below it the texts always stack. */
const BESIDE_MIN_REM = 40;
/** Automatic waits for two comfortable columns, unless the window is too short to stack. */
const BESIDE_AUTO_REM = 56;
const SHORT_REM = 34;
const MIN_PANE_REM: Record<CompareArrangement, number> = { beside: 18, stacked: 11 };

export interface ReadingArea {
  width: number;
  height: number;
  /** Root font size in pixels (it follows the text-size setting). */
  rem: number;
}

export function pickArrangement(area: ReadingArea, choice: CompareLayout): CompareArrangement {
  const w = area.width / area.rem;
  const h = area.height / area.rem;
  if (choice === 'stacked' || !(w >= BESIDE_MIN_REM)) return 'stacked';
  if (choice === 'beside' || h < SHORT_REM) return 'beside';
  return w >= BESIDE_AUTO_REM && w > h ? 'beside' : 'stacked';
}

export function clampShare(share: unknown): number {
  if (typeof share !== 'number' || !Number.isFinite(share)) return COMPARE_SHARE_DEFAULT;
  return Math.min(COMPARE_SHARE_MAX, Math.max(COMPARE_SHARE_MIN, share));
}

/** The original pane's size in pixels along the split, leaving both texts their minimum where it can. */
export function paneSize(area: ReadingArea, arrangement: CompareArrangement, share: number): number {
  const total = arrangement === 'beside' ? area.width : area.height;
  const min = MIN_PANE_REM[arrangement] * area.rem;
  if (total <= 2 * min) return Math.round(total / 2);
  return Math.round(Math.min(total - min, Math.max(min, clampShare(share) * total)));
}

/** The distilled version is a column of short lines: this wide at most, and never wider than it needs. */
const DISTILLED_SHARE = 0.28;
const DISTILLED_REM = { min: 16, max: 24 };
/** Least room for what stands beside it: the Lens Reading, with the original beside or below it. */
const LENS_MIN_REM = 30;

export interface Columns {
  /** 'column': left of the Lens Reading. 'instead': in its place, because there is no room for both. */
  distilled: 'none' | 'column' | 'instead';
  /** The distilled column's width in pixels; 0 when it is not a column. */
  distilledWidth: number;
  /** Where the original goes, when it is open. */
  arrangement: CompareArrangement;
  /** What the Lens Reading and the original share. */
  rest: ReadingArea;
}

/** The distilled version, the Lens Reading and the original, from left to right, as far as they fit. */
export function pickColumns(area: ReadingArea, choice: CompareLayout, isDistilledOpen: boolean): Columns {
  const whole = pickArrangement(area, choice);
  if (!isDistilledOpen) return { distilled: 'none', distilledWidth: 0, arrangement: whole, rest: area };
  const { min, max } = DISTILLED_REM;
  const distilledWidth = Math.round(Math.min(max * area.rem, Math.max(min * area.rem, area.width * DISTILLED_SHARE)));
  const rest = { ...area, width: area.width - distilledWidth };
  if (!(rest.width >= LENS_MIN_REM * area.rem)) return { distilled: 'instead', distilledWidth: 0, arrangement: whole, rest: area };
  // The original stays where it was while two readable columns are left.
  const isRoomBeside = whole === 'beside' && rest.width >= BESIDE_MIN_REM * area.rem;
  return { distilled: 'column', distilledWidth, arrangement: isRoomBeside ? 'beside' : pickArrangement(rest, choice), rest };
}
