import { create } from 'zustand';
import { COMPARE_SHARE_DEFAULT, clampShare, type CompareArrangement, type CompareLayout } from '../lib/compareLayout.ts';

/**
 * Window layout (Phase 3 shell): sidebar width and visibility, Reader focus
 * mode, and the books opened most recently. Device-only, like appearance:
 * stored in localStorage `dl.layout`, never sent to the backend.
 */

export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 340;
export const SIDEBAR_DEFAULT = 240;
export const RECENT_LIMIT = 5;
export const LAYOUT_STORAGE_KEY = 'dl.layout';

export interface LayoutSettings {
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  /** Names beside the sidebar's icons; off leaves a strip of icons (UI standard section 8). */
  sidebarNames: boolean;
  /** The same choice for the high-contrast look, kept apart from it. */
  sidebarNamesContrast: boolean;
  /** Reader focus mode: the sidebar is hidden on Reader pages while this is on. */
  readerFocus: boolean;
  /** Book ids, most recent first. */
  recentBookIds: string[];
  /** Library view (DunneFlow design rule 2: both are good, so it is a setting). */
  libraryView: LibraryView;
  /** Research: typeset the formulas read from a PDF over the page's text (roadmap 5c). */
  researchTypeset: boolean;
  /** Lens Reading: text copied from the original below its paragraph, or beside it in the margin. */
  copiedTextLayout: CopiedTextLayout;
  /** Reader, Compare: the original beside the Lens Reading, below it, or whichever fits the window. */
  compareLayout: CompareLayout;
  /** The original's share of the reading area, kept apart for each arrangement. */
  compareShareBeside: number;
  compareShareStacked: number;
  /** The original goes to what is being read as the Lens Reading scrolls. */
  compareFollow: boolean;
  /** Mark the passages the Lens chapter does not link to. */
  compareMarks: boolean;
  /** Reader: a click on a sentence reads aloud from there. Off: it only marks where Play starts. */
  readOnClick: boolean;
}

export type CopiedTextLayout = 'below' | 'beside';

export type LibraryView = 'covers' | 'list';

interface LayoutState extends LayoutSettings {
  setSidebarWidth: (width: number) => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebar: () => void;
  setSidebarNames: (on: boolean) => void;
  setSidebarNamesContrast: (on: boolean) => void;
  setReaderFocus: (on: boolean) => void;
  toggleReaderFocus: () => void;
  noteBookOpened: (bookId: string) => void;
  forgetBooks: (keep: (bookId: string) => boolean) => void;
  setLibraryView: (view: LibraryView) => void;
  setResearchTypeset: (on: boolean) => void;
  setCopiedTextLayout: (layout: CopiedTextLayout) => void;
  setCompareLayout: (layout: CompareLayout) => void;
  setCompareShare: (arrangement: CompareArrangement, share: number) => void;
  setCompareFollow: (on: boolean) => void;
  setCompareMarks: (on: boolean) => void;
  setReadOnClick: (on: boolean) => void;
}

const DEFAULTS: LayoutSettings = {
  sidebarWidth: SIDEBAR_DEFAULT,
  sidebarCollapsed: false,
  sidebarNames: true,
  sidebarNamesContrast: true,
  readerFocus: false,
  recentBookIds: [],
  libraryView: 'covers',
  researchTypeset: false,
  copiedTextLayout: 'below',
  compareLayout: 'auto',
  compareShareBeside: COMPARE_SHARE_DEFAULT,
  compareShareStacked: COMPARE_SHARE_DEFAULT,
  compareFollow: true,
  compareMarks: true,
  readOnClick: true,
};

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_DEFAULT;
  return Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width)));
}

/** Whether the sidebar shows names in the look on screen now. Touch has no hover, so the reader app always does. */
export function sidebarNamesShown(
  s: Pick<LayoutSettings, 'sidebarNames' | 'sidebarNamesContrast'>,
  contrastMore: boolean,
  readerOnly: boolean,
): boolean {
  return readerOnly || (contrastMore ? s.sidebarNamesContrast : s.sidebarNames);
}

export function pushRecent(list: readonly string[], id: string, limit = RECENT_LIMIT): string[] {
  return [id, ...list.filter((x) => x !== id)].slice(0, limit);
}

export function parseLayout(raw: string | null): LayoutSettings {
  const out: LayoutSettings = { ...DEFAULTS, recentBookIds: [] };
  if (!raw) return out;
  try {
    const v = JSON.parse(raw) as Partial<Record<keyof LayoutSettings, unknown>>;
    if (typeof v.sidebarWidth === 'number') out.sidebarWidth = clampSidebarWidth(v.sidebarWidth);
    if (typeof v.sidebarCollapsed === 'boolean') out.sidebarCollapsed = v.sidebarCollapsed;
    if (typeof v.sidebarNames === 'boolean') out.sidebarNames = v.sidebarNames;
    if (typeof v.sidebarNamesContrast === 'boolean') out.sidebarNamesContrast = v.sidebarNamesContrast;
    if (typeof v.readerFocus === 'boolean') out.readerFocus = v.readerFocus;
    if (v.libraryView === 'covers' || v.libraryView === 'list') out.libraryView = v.libraryView;
    if (typeof v.researchTypeset === 'boolean') out.researchTypeset = v.researchTypeset;
    if (v.copiedTextLayout === 'below' || v.copiedTextLayout === 'beside') out.copiedTextLayout = v.copiedTextLayout;
    if (v.compareLayout === 'auto' || v.compareLayout === 'beside' || v.compareLayout === 'stacked') out.compareLayout = v.compareLayout;
    out.compareShareBeside = clampShare(v.compareShareBeside);
    out.compareShareStacked = clampShare(v.compareShareStacked);
    if (typeof v.compareFollow === 'boolean') out.compareFollow = v.compareFollow;
    if (typeof v.compareMarks === 'boolean') out.compareMarks = v.compareMarks;
    if (typeof v.readOnClick === 'boolean') out.readOnClick = v.readOnClick;
    if (Array.isArray(v.recentBookIds)) {
      out.recentBookIds = v.recentBookIds
        .filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 200)
        .slice(0, RECENT_LIMIT);
    }
  } catch {
    // Corrupt value: keep defaults.
  }
  return out;
}

function load(): LayoutSettings {
  try {
    return parseLayout(typeof window === 'undefined' ? null : localStorage.getItem(LAYOUT_STORAGE_KEY));
  } catch {
    return { ...DEFAULTS, recentBookIds: [] };
  }
}

function save(s: LayoutSettings): void {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(s));
  } catch {
    // Storage unavailable: the layout lasts for this session.
  }
}

function pick(s: LayoutState): LayoutSettings {
  return Object.fromEntries((Object.keys(DEFAULTS) as (keyof LayoutSettings)[]).map((k) => [k, s[k]])) as unknown as LayoutSettings;
}

export const useLayoutStore = create<LayoutState>((set, get) => {
  const update = (patch: Partial<LayoutSettings>) => {
    const next = { ...pick(get()), ...patch };
    save(next);
    set(patch);
  };

  return {
    ...load(),
    setSidebarWidth: (width) => update({ sidebarWidth: clampSidebarWidth(width) }),
    setSidebarCollapsed: (sidebarCollapsed) => update({ sidebarCollapsed }),
    toggleSidebar: () => update({ sidebarCollapsed: !get().sidebarCollapsed }),
    setSidebarNames: (sidebarNames) => update({ sidebarNames }),
    setSidebarNamesContrast: (sidebarNamesContrast) => update({ sidebarNamesContrast }),
    setReaderFocus: (readerFocus) => update({ readerFocus }),
    toggleReaderFocus: () => update({ readerFocus: !get().readerFocus }),
    noteBookOpened: (bookId) => {
      const cur = get().recentBookIds;
      if (cur[0] === bookId) return;
      update({ recentBookIds: pushRecent(cur, bookId) });
    },
    setLibraryView: (libraryView) => update({ libraryView }),
    setResearchTypeset: (researchTypeset) => update({ researchTypeset }),
    setCopiedTextLayout: (copiedTextLayout) => update({ copiedTextLayout }),
    setCompareLayout: (compareLayout) => update({ compareLayout }),
    setCompareFollow: (compareFollow) => update({ compareFollow }),
    setCompareMarks: (compareMarks) => update({ compareMarks }),
    setReadOnClick: (readOnClick) => update({ readOnClick }),
    setCompareShare: (arrangement, share) =>
      update(arrangement === 'beside' ? { compareShareBeside: clampShare(share) } : { compareShareStacked: clampShare(share) }),
    forgetBooks: (keep) => {
      const cur = get().recentBookIds;
      const next = cur.filter(keep);
      if (next.length !== cur.length) update({ recentBookIds: next });
    },
  };
});
