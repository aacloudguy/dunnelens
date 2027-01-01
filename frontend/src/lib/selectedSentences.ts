/**
 * The sentences some selected text touches, for reading a selection aloud: the first and last
 * `data-sentence-index` with at least one selected character that is not a space. Null when the
 * selection holds no sentence read aloud can speak (a table, say).
 */
export function selectedSentences(range: Range, root: HTMLElement): [first: number, last: number] | null {
  let found: [number, number] | null = null;
  for (const el of root.querySelectorAll<HTMLElement>('[data-sentence-index]')) {
    if (!range.intersectsNode(el)) continue;
    const part = document.createRange();
    part.selectNodeContents(el);
    if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
    if (part.toString().trim() === '') continue;
    const index = Number(el.dataset.sentenceIndex);
    found = found ? [Math.min(found[0], index), Math.max(found[1], index)] : [index, index];
  }
  return found;
}
