import { useEffect, useMemo, useRef, useState } from 'react';
import { mathMacros } from '../../lib/mathMacros';
import { whenIdle } from '../../lib/idle';

type Katex = typeof import('katex').default;

/**
 * KaTeX is the largest library the page uses, and most screens show no formula, so it is loaded
 * on first need (or when the app is idle, preloadKatex) instead of with the app.
 */
let katexLib: Katex | null = null;
let katexLoading: Promise<Katex> | null = null;

export function loadKatex(): Promise<Katex> {
  // Its stylesheet comes in the same chunk: only this component makes KaTeX's markup.
  katexLoading ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(
    ([m]) => (katexLib = m.default),
    (err) => {
      katexLoading = null; // let the next formula try again
      throw err;
    },
  );
  return katexLoading;
}

/** Load KaTeX once the app has drawn its first screen, so formulas rarely wait for it. */
export function preloadKatex(): void {
  whenIdle(() => void loadKatex().catch(() => {}));
}

function useKatex(): { lib: Katex | null; failed: boolean } {
  const [lib, setLib] = useState<Katex | null>(katexLib);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (lib) return;
    let live = true;
    loadKatex().then(
      (k) => live && setLib(() => k),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [lib]);
  return { lib, failed };
}

interface MathRendererProps {
  latex: string;
  displayMode?: boolean;
  /**
   * Length of the mathematics' source (with delimiters). Set in the Lens Reading: the element is
   * then one unbreakable piece of an annotation unit (lib/annotationRanges.ts).
   */
  annLen?: number;
}

/**
 * A displayed formula wider than its column scrolls inside its own box (styles/canonical.css,
 * .math-display) instead of pushing the page sideways (WCAG 1.4.10 Reflow). While it overflows it
 * joins the tab order, so a keyboard can scroll it (arrow keys once focused).
 */
function useScrollsSideways(enabled: boolean) {
  const ref = useRef<HTMLSpanElement>(null);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el || typeof ResizeObserver === 'undefined') return;
    const check = () => setOverflows(el.scrollWidth > el.clientWidth + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [enabled]);
  return { ref, overflows };
}

export function MathRenderer({ latex, displayMode = false, annLen }: MathRendererProps) {
  const { ref, overflows } = useScrollsSideways(displayMode);
  const { lib: katex, failed } = useKatex();
  const atom = annLen === undefined ? {} : { 'data-ann-atom': '', 'data-ann-len': annLen };
  const html = useMemo(() => {
    if (!katex) return undefined;
    if (latex.length > 20000) return null; // shown as source text instead
    try {
      return katex.renderToString(latex, {
        displayMode,
        throwOnError: false,
        strict: 'ignore',
        trust: false,
        output: 'html',
        macros: mathMacros(),
        // Bound the cost of hostile input from imported documents.
        maxSize: 50,      // em; caps \rule and spacing sizes
        maxExpand: 500,   // caps macro expansion (stops exponential \def bombs)
      });
    } catch {
      return null;
    }
  }, [katex, latex, displayMode]);

  if (html === undefined && !failed) {
    // A moment while KaTeX loads: the source, quietly, in the formula's own place.
    return (
      <span className={`math-pending ${displayMode ? 'math-display' : 'math-inline'}`} aria-busy="true" {...atom}>
        {latex}
      </span>
    );
  }

  if (!html) {
    return (
      <code className="math-error" title="Unrenderable math" {...atom}>
        {latex}
      </code>
    );
  }

  return (
    <span
      ref={ref}
      className={displayMode ? 'math-display' : 'math-inline'}
      {...(overflows ? { tabIndex: 0, title: 'Wide formula: scroll sideways to see all of it' } : {})}
      {...atom}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

