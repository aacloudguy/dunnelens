#!/usr/bin/env node
'use strict';
// Writes src-tauri/tests/fixtures/sample.dunnelens with the desktop's own bundle writer
// (backend/services/export/bundleService.js) and made-up data, so the Rust bundle_store test
// proves the iOS side reads what the desktop writes. Rerun after changing the bundle format.
const fs = require('node:fs');
const path = require('node:path');
const { buildBundle, verifyBundle } = require('../../backend/services/export/bundleService');

const ID = 'sample-book-0001';
const API = {
  [`/api/books/${ID}`]: { book: { id: ID, title: 'A Short History of Rivers', author: 'Jane Example', content_type: 'nonfiction', word_count: 1200, lens_word_count: 170 } },
  [`/api/books/${ID}/chapters`]: { chapters: [{ id: 'ch-1', number: 1, title: 'Springs', word_count: 1200 }] },
  '/api/chapters/ch-1': { chapter: { id: 'ch-1', title: 'Springs', content: 'Every river begins somewhere small.' } },
  [`/api/smart-chapters/book/${ID}`]: { chapters: [{ id: 'sc-1', title: 'Springs', status: 'completed' }] },
  '/api/smart-chapters/sc-1': { smartChapter: { id: 'sc-1', title: 'Springs', content: 'Rivers start small.' } },
  '/api/smart-chapters/sc-1/provenance?expand=chunks': { sentences: [{ index: 0, chunkIds: ['chunk-1'] }], paragraphs: [
    // The sentence of the original it is closest to, which Compare follows (docs/SENTENCE_LINKS.md).
    { paragraph_index: 0, anchors: [{ sentence_start: 0, sentence_end: 0, chapter_id: 'ch-1', block_id: 'b-1', unit: 'b-1', start: 0, end: 36, score: 0.8 }] },
  ] },
  // Compare's unlinked passages: chunk-2 is one.
  '/api/smart-chapters/sc-1/source-coverage': { available: true, smart_chapter_id: 'sc-1', checked: true, passages: [
    { id: 'chunk-1', planned: true, linked: true, chapters: [{ id: 'ch-1', blockIds: ['b-1'] }] },
    { id: 'chunk-2', planned: true, linked: false, chapters: [{ id: 'ch-1', blockIds: ['b-2'] }] },
  ] },
  // The distilled version: read-only on the companion.
  '/api/smart-chapters/sc-1/distilled': { available: true, smart_chapter_id: 'sc-1', state: 'ready', running: false, error: null, distilled: {
    items: [{ topic: 'Springs', text: 'Rivers start small.', from: [{ block: 'lp-i0', k: 0 }] }], words: 3, lens_words: 170, model: 'sample', created_at: '2026-12-29T00:00:00.000Z',
  } },
  // Key terms and figures under the chapter: chunk-2 is carried because this names it.
  '/api/smart-chapters/sc-1/key-items': { available: true, figures: [], terms: [
    { text: 'tributary', chunkId: 'chunk-2', quote: 'A **tributary** joins a larger river.', found: false },
  ] },
  '/api/chunks/chunk-2': { chunk: { id: 'chunk-2', text: 'A **tributary** joins a larger river.' } },
  '/api/chunks/chunk-1': { chunk: { id: 'chunk-1', text: 'Every river begins somewhere small.' } },
  // Highlights and notes (chunk 4b): read-only on the companion.
  [`/api/books/${ID}/annotations`]: { annotations: [{
    id: 'ann-sample-1', smartChapterId: 'sc-1', status: 'anchored', colour: 'yellow', font: 'italic',
    note: 'Where the Thames starts.', quote: 'start small', prefix: 'Rivers ', suffix: '.',
    ranges: [{ blockId: 'lp-i0', start: 7, end: 18, text: 'start small' }],
    createdAt: '2026-12-05T00:00:00.000Z', updatedAt: '2026-12-05T00:00:00.000Z',
  }] },
};

async function main() {
  const get = async (p) => (p in API ? { status: 200, body: API[p] } : { status: 404, body: { error: 'not found' } });
  const { buffer } = await buildBundle({ bookId: ID, get });
  verifyBundle(buffer);
  const out = path.join(__dirname, '..', '..', 'src-tauri', 'tests', 'fixtures', 'sample.dunnelens');
  fs.writeFileSync(out, buffer);
  console.log(`wrote ${out} (${buffer.length} bytes)`);
}
main().catch((e) => { console.error(e); process.exit(1); });
