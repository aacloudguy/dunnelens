/**
 * The Speed setting (0.75× to 2×) as a Web Speech `rate` that gives that speed on Apple's voices.
 *
 * WebKit (every browser on iPad and iPhone, and WKWebView) maps the Web Speech rate onto
 * AVSpeechUtterance's 0..1 scale: below 1 it multiplies by the default (0.5); from 1 up it adds
 * (rate - 1) × (max - default), so 1.5 becomes 0.75 and 2 becomes 1.0, the maximum
 * (PlatformSpeechSynthesizerCocoa.mm, mapSpeechRateToPlatformRate). Apple's scale is not
 * linear: 0.75 speaks about 2.5 times as fast as normal, and 1.0 about 4 times. So the setting
 * read straight through made 2× sound like 4× and 1.5× like 2.5×.
 *
 * APPLE_SPEED lists [AVSpeechUtterance rate, measured speed], from the length of the same
 * sentence rendered with AVSpeechSynthesizer.write (en-US system voice, macOS, 2026-12-13).
 * Below 0.5 the speed moves in steps; the points kept here are the ends of each step.
 */
const APPLE_SPEED: ReadonlyArray<readonly [number, number]> = [
  [0.2, 0.71],
  [0.25, 0.77],
  [0.4, 0.91],
  [0.5, 1.0],
  [0.52, 1.08],
  [0.55, 1.29],
  [0.57, 1.43],
  [0.6, 1.59],
  [0.62, 1.71],
  [0.65, 1.83],
  [0.7, 2.11],
  [0.75, 2.49],
  [0.8, 2.8],
  [0.9, 3.51],
  [1.0, 4.02],
];

/** The AVSpeechUtterance rate that speaks at `speed` times normal, by straight lines between the points. */
export function appleRateForSpeed(speed: number): number {
  const first = APPLE_SPEED[0];
  const last = APPLE_SPEED[APPLE_SPEED.length - 1];
  if (!Number.isFinite(speed) || speed <= first[1]) return first[0];
  if (speed >= last[1]) return last[0];
  for (let i = 1; i < APPLE_SPEED.length; i += 1) {
    const [r1, s1] = APPLE_SPEED[i];
    if (speed <= s1) {
      const [r0, s0] = APPLE_SPEED[i - 1];
      return r0 + ((speed - s0) / (s1 - s0)) * (r1 - r0);
    }
  }
  return last[0];
}

/** The Web Speech rate WebKit turns into `appleRate` (the inverse of its mapping above). */
export function webkitRateForAppleRate(appleRate: number): number {
  return appleRate < 0.5 ? appleRate / 0.5 : 1 + (appleRate - 0.5) * 2;
}

/** The Web Speech `rate` for the Speed setting: corrected on Apple's WebKit, as given elsewhere. */
export function webSpeechRate(speed: number, appleWebKit: boolean): number {
  if (!appleWebKit) return speed;
  if (speed === 1) return 1;
  return webkitRateForAppleRate(appleRateForSpeed(speed));
}

/** True in WebKit on Apple devices (WKWebView and Safari report Apple as the vendor). */
export function isAppleWebKit(): boolean {
  return typeof navigator !== 'undefined' && navigator.vendor === 'Apple Computer, Inc.';
}
