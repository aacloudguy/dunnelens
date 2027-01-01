/**
 * Research view, "Show typeset formulas" (roadmap 5c, docs/MATHS_AND_TABLES.md): each formula
 * DunneLens read from a PDF is drawn as `.research-formula`, which carries the page's own text in
 * `data-page-text`. Text taken from the page (Add to Lens Reading, Copy) must be the original,
 * so every formula a selection touches is taken whole, as that page text, never as KaTeX's
 * text or the screen-reader label.
 */

const FORMULA = '.research-formula';

/** True when the range starts in, ends in or crosses a typeset formula. */
function touchesFormula(range: Range): boolean {
  const formulaOf = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest(FORMULA) ?? null;
  if (formulaOf(range.startContainer) || formulaOf(range.endContainer)) return true;
  const common = range.commonAncestorContainer;
  if (!(common instanceof Element)) return false;
  return Array.from(common.querySelectorAll(FORMULA)).some((f) => range.intersectsNode(f));
}

/**
 * The selected words as the page has them, or null when the selection touches no formula
 * (then the browser's own text is right). Blocks (`.research-block`) are separated by a blank
 * line, as a plain copy of several paragraphs would be.
 */
export function formulaPageText(range: Range): string | null {
  if (!touchesFormula(range)) return null;
  const formulaOf = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest<HTMLElement>(FORMULA) ?? null;
  const startF = formulaOf(range.startContainer);
  const endF = formulaOf(range.endContainer);
  const r = range.cloneRange();
  if (startF) r.setStartBefore(startF);
  if (endF) r.setEndAfter(endF);
  const frag = r.cloneContents();
  frag.querySelectorAll<HTMLElement>(FORMULA).forEach((f) => f.replaceWith(f.dataset.pageText ?? ''));
  frag.querySelectorAll('.research-block').forEach((b) => b.append('\n\n'));
  return (frag.textContent ?? '').replace(/[ \t]*\n[ \t]*\n\s*/g, '\n\n').trim();
}

/** Copy handler for the Research article: puts the page text on the clipboard. */
export function copyFormulaPageText(e: ClipboardEvent): void {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !e.clipboardData) return;
  const text = formulaPageText(sel.getRangeAt(0));
  if (text === null) return;
  e.clipboardData.setData('text/plain', text);
  e.preventDefault();
}
