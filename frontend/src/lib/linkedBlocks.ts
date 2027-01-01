/**
 * Whether a Lens block carries source links: paragraphs, and the lists DunneLens wrote.
 * `paragraph_index` counts these. Same rule as backend/utils/linkedBlocks.js.
 * No imports, so the backend's tests can load it.
 */
export function carriesLinks(block: { type: string; origin?: string }): boolean {
  if (block.type === 'paragraph') return true;
  return block.type === 'list' && (!block.origin || block.origin === 'ai' || block.origin === 'edited');
}
