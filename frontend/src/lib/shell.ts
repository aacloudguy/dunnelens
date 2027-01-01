/**
 * Facts about the window the app runs in (Phase 3, Mac-native shell).
 *
 * The Tauri shell publishes `platform` and `vibrancy` in window.__DUNNELENS__
 * alongside the ports (src-tauri/src/lib.rs, build_bootstrap_script). In a
 * plain browser (`npm --prefix frontend run dev`) the platform comes from the
 * user agent and there is no window material.
 *
 * applyShellClasses() puts these on <html> so CSS can key on them:
 *   platform-macos | platform-windows | platform-linux | platform-ios | platform-android | platform-other
 *   is-tauri      the desktop shell (overlay title bar on macOS)
 *   has-vibrancy  the window has a native material behind a transparent webview
 */

export type ShellPlatform = 'macos' | 'windows' | 'linux' | 'ios' | 'android' | 'other';

export interface ShellInfo {
  isTauri: boolean;
  platform: ShellPlatform;
  /** True when the sidebar can show the native material (macOS vibrancy, Windows Mica). */
  vibrancy: boolean;
  /**
   * The tablet/phone reader companion (iOS Phase 5.2, Android Phase 6): no import pipeline,
   * language model or queue; books arrive as .dunnelens bundles and the API is the app's own
   * dlapi scheme.
   */
  readerOnly: boolean;
}

interface BootGlobal {
  platform?: unknown;
  vibrancy?: unknown;
  readerOnly?: unknown;
}

interface TauriInternals {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

function bootGlobal(): BootGlobal | undefined {
  return (window as unknown as { __DUNNELENS__?: BootGlobal }).__DUNNELENS__;
}

function tauriInternals(): TauriInternals | undefined {
  return (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
}

export function platformFromUserAgent(ua: string): ShellPlatform {
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macos';
  if (/Windows/i.test(ua)) return 'windows';
  if (/Linux|X11/i.test(ua)) return 'linux';
  return 'other';
}

function normalisePlatform(value: unknown): ShellPlatform | null {
  return value === 'macos' || value === 'windows' || value === 'linux' || value === 'ios' || value === 'android'
    ? value
    : null;
}

export function getShellInfo(): ShellInfo {
  if (typeof window === 'undefined') return { isTauri: false, platform: 'other', vibrancy: false, readerOnly: false };
  const isTauri = tauriInternals() !== undefined;
  const boot = bootGlobal();
  const platform = normalisePlatform(boot?.platform) ?? platformFromUserAgent(navigator.userAgent);
  return { isTauri, platform, vibrancy: isTauri && boot?.vibrancy === true, readerOnly: boot?.readerOnly === true };
}

/** True in the tablet/phone reader companion (iOS, Android), where only reading features exist. */
export function isReaderOnly(): boolean {
  return getShellInfo().readerOnly;
}

/**
 * Calls `callback` once the desktop shell has put this window on screen, at once if it already
 * has; returns a cleanup function. The page loads at launch in a hidden window, behind the splash
 * screen, where the first Windows launch unpacks for minutes: time limits the user would see
 * must start here, not at page load. Sent by MAIN_SHOWN_SCRIPT in src-tauri/src/desktop.rs.
 */
export function whenWindowShown(callback: () => void): () => void {
  if ((window as unknown as { __DUNNELENS_SHOWN__?: unknown }).__DUNNELENS_SHOWN__ === true) {
    callback();
    return () => {};
  }
  window.addEventListener('dunnelens:shown', callback, { once: true });
  return () => window.removeEventListener('dunnelens:shown', callback);
}

/** Sets the platform classes on <html>. Safe to call again once the shell has published its info. */
export function applyShellClasses(info: ShellInfo = getShellInfo()): void {
  if (typeof document === 'undefined') return;
  const cl = document.documentElement.classList;
  for (const p of ['macos', 'windows', 'linux', 'ios', 'android', 'other']) cl.toggle(`platform-${p}`, p === info.platform);
  cl.toggle('is-tauri', info.isTauri);
  cl.toggle('is-reader-only', info.readerOnly);
  cl.toggle('has-vibrancy', info.vibrancy);
}

/**
 * Matches the native window appearance to the app theme, so the sidebar
 * material is dark under Night and light under Day and Sepia even when the
 * OS is set the other way. Needs `core:window:allow-set-theme`
 * (src-tauri/capabilities/main-window.json). Does nothing outside Tauri.
 */
export function setWindowAppearance(appearance: 'light' | 'dark'): void {
  const invoke = tauriInternals()?.invoke;
  if (typeof invoke !== 'function') return;
  invoke('plugin:window|set_theme', { label: 'main', value: appearance }).catch(() => {
    // Older shells without the permission: the material follows the OS instead.
  });
}
