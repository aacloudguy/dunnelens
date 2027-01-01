'use strict';

/**
 * The blocks of a Lens chapter that carry source links: its paragraphs, and the lists DunneLens
 * wrote. `paragraph_index` in paragraph_attributions counts these, in order. A list the reader
 * wrote is not counted, as it never was.
 *
 * In a list, one item is one "sentence": sentence_start and sentence_end count items.
 * frontend/src/lib/linkedBlocks.ts is the same rule. Keep them in step.
 */
function carriesLinks(block) {
  if (block?.type === 'paragraph') return true;
  return block?.type === 'list' && (!block.origin || block.origin === 'ai' || block.origin === 'edited');
}

const ITEM = /^\s*(?:[-*+•]|\d{1,3}\.)\s+(?=\S)/;

/** The items of a stored paragraph that is a list (every line has a mark), without marks; else null. */
function listItems(text) {
  const lines = String(text || '').split('\n').filter((l) => l.trim());
  return lines.length > 0 && lines.every((l) => ITEM.test(l)) ? lines.map((l) => l.replace(ITEM, '').trim()) : null;
}

module.exports = { carriesLinks, listItems };
