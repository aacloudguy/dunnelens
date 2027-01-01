/**
 * True while a dialog, popover, menu or list box is open on the page. The Reader's page-wide
 * keys (arrows turn chapters, Space and [ ] read aloud) step aside then, so a key pressed in or
 * behind an open dialog never changes the chapter or starts reading underneath it.
 */
export function isOverlayOpen(doc: Document = document): boolean {
  return Boolean(
    doc.querySelector('[aria-modal="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'),
  );
}
