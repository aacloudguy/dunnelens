/**
 * Going to a highlight from the notes panel (chunk 4b). Within the open chapter the page just
 * scrolls; for another chapter the id waits here until that chapter's Reader has drawn it.
 */
let pending: string | null = null;

export function setPendingAnnotationJump(id: string): void {
  pending = id;
}

/** Scrolls to the highlight and flashes it. False when it is not on the page (yet). */
export function scrollToAnnotation(id: string, reducedMotion = false): boolean {
  const el = document.querySelector(`mark[data-ann-id="${CSS.escape(id)}"]`);
  if (!el) return false;
  el.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' });
  const marks = Array.from(document.querySelectorAll(`mark[data-ann-id="${CSS.escape(id)}"]`));
  marks.forEach((m) => m.classList.add('ann-flash'));
  window.setTimeout(() => marks.forEach((m) => m.classList.remove('ann-flash')), 1600);
  return true;
}

/** Called by the Reader after it draws highlights: completes a jump from another chapter. */
export function completePendingAnnotationJump(reducedMotion = false): void {
  if (pending && scrollToAnnotation(pending, reducedMotion)) pending = null;
}
