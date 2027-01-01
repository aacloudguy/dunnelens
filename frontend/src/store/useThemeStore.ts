import { create } from 'zustand';
import type { ContrastPreference, TextSize, Theme, ThemePreference } from '../types/domain';

/**
 * Appearance settings (Phase 3). Stored on this device only (localStorage),
 * never sent to the backend. Applied as attributes on <html>, which
 * styles/tokens.css keys on:
 *   data-theme="day|night|sepia"   resolved theme ("system" follows the OS)
 *   data-contrast="more"           emir's contrast sets (AAA text)
 *   data-text-size="large|larger"  emir text-size steps x1.15 / x1.3
 *   data-reduce-motion / data-reduce-transparency="true"
 */

export interface ThemeMetadata {
  id: ThemePreference;
  name: string;
  tagline: string;
  /** Swatch colours for pickers (match tokens.css). */
  previewBg: string;
  surfaceColor: string;
  accentColor: string;
}

export const THEME_CATALOG: Record<ThemePreference, ThemeMetadata> = {
  system: {
    id: 'system',
    name: 'System',
    tagline: 'Day or Night, following your device',
    previewBg: '#F6F9FC',
    surfaceColor: '#0C182B',
    accentColor: '#1F5FA8',
  },
  day: {
    id: 'day',
    name: 'Day',
    tagline: 'Cool paper white with deep blue ink',
    previewBg: '#F6F9FC',
    surfaceColor: '#FFFFFF',
    accentColor: '#1F5FA8',
  },
  night: {
    id: 'night',
    name: 'Night',
    tagline: 'Deep navy with gold, easy on the eyes after dark',
    previewBg: '#060E1C',
    surfaceColor: '#0C182B',
    accentColor: '#E0A93B',
  },
  sepia: {
    id: 'sepia',
    name: 'Sepia',
    tagline: 'Warm paper and brown ink for long reading',
    previewBg: '#F4ECD8',
    surfaceColor: '#FBF6EA',
    accentColor: '#7A4A1F',
  },
};

/** Order shown in pickers. */
export const THEME_PREFERENCES: ThemePreference[] = ['system', 'day', 'night', 'sepia'];
/** Order for the header's cycle button (no "system": cycling should always change the look). */
export const THEMES: Theme[] = ['day', 'night', 'sepia'];

export const TEXT_SIZES: { id: TextSize; label: string; scale: number }[] = [
  { id: 'standard', label: 'Standard', scale: 1 },
  { id: 'large', label: 'Large', scale: 1.15 },
  { id: 'larger', label: 'Larger', scale: 1.3 },
];

export interface AppearanceSettings {
  preference: ThemePreference;
  contrast: ContrastPreference;
  textSize: TextSize;
  reduceMotion: boolean;
  reduceTransparency: boolean;
}

interface ThemeState extends AppearanceSettings {
  /** Resolved theme actually shown. */
  theme: Theme;
  /** Whether contrast is on after resolving "auto". */
  contrastMore: boolean;
  setTheme: (preference: ThemePreference) => void;
  cycleTheme: () => void;
  setContrast: (contrast: ContrastPreference) => void;
  setTextSize: (size: TextSize) => void;
  setReduceMotion: (on: boolean) => void;
  setReduceTransparency: (on: boolean) => void;
}

export const APPEARANCE_STORAGE_KEY = 'dl.appearance';
const LEGACY_THEME_KEY = 'sr.theme';

const DEFAULTS: AppearanceSettings = {
  preference: 'system',
  contrast: 'auto',
  textSize: 'standard',
  reduceMotion: false,
  reduceTransparency: false,
};

/** Maps theme ids from before Phase 3 (and older aliases) to the new set. */
export function migrateLegacyTheme(id: string | null | undefined): ThemePreference | null {
  switch (id) {
    case 'system':
    case 'day':
    case 'night':
    case 'sepia':
      return id;
    case 'spring':
    case 'sakura':
    case 'glass':
    case 'default':
      return 'day';
    case 'lens':
    case 'cyberpunk':
    case 'dark':
    case 'neon':
      return 'night';
    case 'coffee':
    case 'warm':
      return 'sepia';
    default:
      return null;
  }
}

function isOneOf<T extends string>(value: unknown, options: readonly T[]): value is T {
  return typeof value === 'string' && (options as readonly string[]).includes(value);
}

export function parseAppearance(raw: string | null, legacyTheme: string | null): AppearanceSettings {
  const out: AppearanceSettings = { ...DEFAULTS };
  const legacy = migrateLegacyTheme(legacyTheme);
  if (legacy) out.preference = legacy;
  if (!raw) return out;
  try {
    const v = JSON.parse(raw) as Partial<Record<keyof AppearanceSettings, unknown>>;
    const pref = migrateLegacyTheme(typeof v.preference === 'string' ? v.preference : null);
    if (pref) out.preference = pref;
    if (isOneOf(v.contrast, ['auto', 'more', 'standard'] as const)) out.contrast = v.contrast;
    if (isOneOf(v.textSize, ['standard', 'large', 'larger'] as const)) out.textSize = v.textSize;
    if (typeof v.reduceMotion === 'boolean') out.reduceMotion = v.reduceMotion;
    if (typeof v.reduceTransparency === 'boolean') out.reduceTransparency = v.reduceTransparency;
  } catch {
    // Corrupt value: keep defaults.
  }
  return out;
}

function mediaMatches(query: string): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(query).matches
    : false;
}

export function resolveTheme(preference: ThemePreference, systemDark: boolean): Theme {
  if (preference === 'system') return systemDark ? 'night' : 'day';
  return preference;
}

export function resolveContrast(contrast: ContrastPreference, systemMore: boolean): boolean {
  if (contrast === 'auto') return systemMore;
  return contrast === 'more';
}

function loadSettings(): AppearanceSettings {
  try {
    if (typeof window === 'undefined') return { ...DEFAULTS };
    return parseAppearance(
      localStorage.getItem(APPEARANCE_STORAGE_KEY),
      localStorage.getItem(LEGACY_THEME_KEY),
    );
  } catch {
    return { ...DEFAULTS };
  }
}

function saveSettings(s: AppearanceSettings): void {
  try {
    localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(s));
    localStorage.removeItem(LEGACY_THEME_KEY);
  } catch {
    // Storage unavailable (private mode, quota): settings last for this session.
  }
}

function applyToDocument(theme: Theme, contrastMore: boolean, s: AppearanceSettings): void {
  if (typeof document === 'undefined') return;
  const el = document.documentElement;
  el.setAttribute('data-theme', theme);
  if (contrastMore) el.setAttribute('data-contrast', 'more');
  else el.removeAttribute('data-contrast');
  if (s.textSize === 'standard') el.removeAttribute('data-text-size');
  else el.setAttribute('data-text-size', s.textSize);
  el.setAttribute('data-reduce-motion', String(s.reduceMotion));
  el.setAttribute('data-reduce-transparency', String(s.reduceTransparency));
}

function pickSettings(s: ThemeState | AppearanceSettings): AppearanceSettings {
  const { preference, contrast, textSize, reduceMotion, reduceTransparency } = s;
  return { preference, contrast, textSize, reduceMotion, reduceTransparency };
}

export const useThemeStore = create<ThemeState>((set, get) => {
  const initial = loadSettings();

  const derive = (s: AppearanceSettings) => {
    const theme = resolveTheme(s.preference, mediaMatches('(prefers-color-scheme: dark)'));
    const contrastMore = resolveContrast(s.contrast, mediaMatches('(prefers-contrast: more)'));
    applyToDocument(theme, contrastMore, s);
    return { theme, contrastMore };
  };

  const update = (patch: Partial<AppearanceSettings>) => {
    const next = { ...pickSettings(get()), ...patch };
    saveSettings(next);
    set({ ...next, ...derive(next) });
  };

  // Follow the OS while "system" / "auto" are selected.
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const refresh = () => set(derive(pickSettings(get())));
    for (const q of ['(prefers-color-scheme: dark)', '(prefers-contrast: more)']) {
      window.matchMedia(q).addEventListener?.('change', refresh);
    }
  }

  return {
    ...initial,
    ...derive(initial),
    setTheme: (preference) => update({ preference }),
    cycleTheme: () => {
      const idx = THEMES.indexOf(get().theme);
      update({ preference: THEMES[(idx + 1) % THEMES.length] });
    },
    setContrast: (contrast) => update({ contrast }),
    setTextSize: (textSize) => update({ textSize }),
    setReduceMotion: (reduceMotion) => update({ reduceMotion }),
    setReduceTransparency: (reduceTransparency) => update({ reduceTransparency }),
  };
});
