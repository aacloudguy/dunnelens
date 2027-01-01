import { applyShellClasses, setWindowAppearance } from './shell';
import { useThemeStore } from '../store/useThemeStore';
import type { Theme } from '../types/domain';

export function appearanceForTheme(theme: Theme): 'light' | 'dark' {
  return theme === 'night' ? 'dark' : 'light';
}

let started = false;

/**
 * Runs once before the first render: puts the platform classes on <html>
 * (again when the Tauri shell publishes its window look) and keeps the native
 * window appearance in step with the app theme.
 */
export function initShell(): void {
  if (started || typeof window === 'undefined') return;
  started = true;

  applyShellClasses();
  window.addEventListener('dunnelens:ready', () => applyShellClasses());

  let last: Theme | null = null;
  const sync = (theme: Theme) => {
    if (theme === last) return;
    last = theme;
    setWindowAppearance(appearanceForTheme(theme));
  };
  sync(useThemeStore.getState().theme);
  useThemeStore.subscribe((s) => sync(s.theme));
}
