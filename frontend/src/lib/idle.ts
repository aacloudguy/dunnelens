/**
 * Run `fn` once the page is idle (or after `fallbackMs` where requestIdleCallback is missing, as
 * in older WebKit). For work that can wait until the first screen is drawn, such as loading the
 * code of screens not yet open.
 */
export function whenIdle(fn: () => void, fallbackMs = 1500): void {
  const idle = (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
    .requestIdleCallback;
  if (idle) idle(fn, { timeout: fallbackMs * 2 });
  else setTimeout(fn, fallbackMs);
}
