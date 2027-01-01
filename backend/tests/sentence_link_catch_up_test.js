'use strict';
/**
 * Matching the sentences of older chapters in the background (services/semantic/sentenceLinkCatchUp.js).
 *
 * T1 which chapters, and in which order: linked and unmatched ones; the book read last first; no
 *    archived or deleted books
 * T2 a run matches them, shows its progress, and changes nothing but the matches
 * T3 it waits while something else runs, between chapters too, and stops when turned off
 * T4 no answer from the models: stops after two chapters, and Compare can still try them
 * T5 without models, or with nothing to do, nothing is loaded; two starts make one run
 * T6 the setting: on by default, boolean only; turning it on starts a run
 * T7 the indicator's words; a source check comes before matching
 *
 * Fake embeddings: no models, no network beyond 127.0.0.1.
 */
const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');
const assert = require('node:assert/strict');
const { getDatabase } = require('../db/database');
const embeddingService = require('../services/semantic/embeddingService');
const attributionRepository = require('../repositories/attributionRepository');
const activity = require('../services/ai/modelActivity');
const anchors = require('../services/semantic/sentenceAnchors');
const catchUp = require('../services/semantic/sentenceLinkCatchUp');
const settingsService = require('../services/settings/settingsService');

const db = getDatabase();
const run = `slcu-${Date.now()}`;
const now = new Date().toISOString();
const DIM = embeddingService.getDimension();
let failing = false;
let embeds = 0;
let onEmbed = () => {};
embeddingService.embedTexts = async (texts) => {
  embeds += 1;
  onEmbed();
  if (failing) throw new Error('the model is not there');
  return texts.map(() => Array.from({ length: DIM }, (_, i) => (i === 0 ? 1 : 0)));
};

function insert(table, row) {
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map((k) => `@${k}`).join(',')})`).run(row);
}
/** A book of `n` chapters, each linked to one passage. */
function makeBook(name, n, { readAt = null, state = 'active', deletedAt = null } = {}) {
  const bookId = `book-${run}-${name}`;
  insert('books', { id: bookId, title: name, author: 'Test', content_type: 'research', status: 'ready', created_at: now, updated_at: now });
  db.prepare('DELETE FROM book_lifecycle WHERE book_id = ?').run(bookId);
  insert('book_lifecycle', { id: `bl-${bookId}`, book_id: bookId, lifecycle_state: state, deleted_at: deletedAt, last_read_at: readAt, created_at: now, updated_at: now });
  const block = { id: 'blk', type: 'paragraph', text: 'The heron stood still by the water.' };
  insert('chapters', { id: `ch-${bookId}`, book_id: bookId, number: 1, title: 'One', content: block.text, canonical_content: JSON.stringify([block]), created_at: now, updated_at: now });
  insert('semantic_chunks', {
    id: `chunk-${bookId}`, book_id: bookId, chapter_id: `ch-${bookId}`, sequence: 0, text_content: block.text,
    canonical_json: JSON.stringify(block), content_hash: bookId, created_at: now, updated_at: now,
  });
  return Array.from({ length: n }, (_, i) => {
    const id = `sc-${bookId}-${i + 1}`;
    insert('smart_chapters', {
      id, book_id: bookId, title: id, sequence: i + 1, status: 'generated', content: 'A heron waited by the water.',
      planned_source_section_ids: JSON.stringify([`chunk-${bookId}`]), created_at: now, updated_at: now,
      metadata_json: JSON.stringify({ canonicalBlocks: [{ id: 'lb', type: 'paragraph', text: 'A heron waited by the water.' }] }),
    });
    attributionRepository.createBatch([{
      id: `attr-${id}`, smart_chapter_id: id, paragraph_index: 0, method: 'c_primary', confidence: 'high', grounded: true,
      segments: [{ sentence_start: 0, sentence_end: 0, chunk_id: `chunk-${bookId}`, chunk_ids: [`chunk-${bookId}`], confidence: 0.9 }],
      source_chunk_ids: [`chunk-${bookId}`], weights_json: {},
    }]);
    return id;
  });
}
const clear = () => {
  db.prepare('DELETE FROM paragraph_attributions WHERE smart_chapter_id LIKE ?').run(`sc-book-${run}%`);
  for (const t of ['smart_chapters', 'semantic_chunks', 'chapters', 'book_lifecycle']) db.prepare(`DELETE FROM ${t} WHERE book_id LIKE ?`).run(`book-${run}%`);
  db.prepare('DELETE FROM books WHERE id LIKE ?').run(`book-${run}%`);
};
const mine = () => catchUp.chaptersToMatch().map((c) => c.id).filter((id) => id.includes(run));
const free = { isBusy: () => false, ready: async () => true, enabled: () => true, pollMs: 5 };
const rest = () => ({
  chapters: db.prepare('SELECT * FROM smart_chapters WHERE book_id LIKE ? ORDER BY id').all(`book-${run}%`),
  links: db.prepare('SELECT * FROM paragraph_attributions WHERE smart_chapter_id LIKE ? ORDER BY id').all(`sc-book-${run}%`).map(({ anchors_json, ...row }) => row),
});

async function main() {
  // The test database may hold other suites' chapters: they count as matched here.
  db.prepare("UPDATE paragraph_attributions SET anchors_json = ? WHERE COALESCE(json_extract(anchors_json, '$.version'), 0) <> ?")
    .run(JSON.stringify({ version: anchors.ANCHOR_VERSION, items: [] }), anchors.ANCHOR_VERSION);

  // T1
  const old = makeBook('old', 2, { readAt: '2026-01-01T00:00:00Z' });
  const recent = makeBook('recent', 2, { readAt: '2026-12-01T00:00:00Z' });
  const unread = makeBook('unread', 1);
  makeBook('archived', 1, { state: 'archived' });
  makeBook('deleted', 1, { deletedAt: now });
  attributionRepository.updateAnchors(`attr-${old[0]}`, { version: anchors.ANCHOR_VERSION, items: [] });
  attributionRepository.updateAnchors(`attr-${old[1]}`, { version: 0, items: [] }); // an older version is made again
  db.prepare("UPDATE paragraph_attributions SET segments_json = '[]' WHERE id = ?").run(`attr-${unread[0]}`);
  assert.deepEqual(mine(), [...recent, old[1]]);

  // T2
  const before = rest();
  const seen = [];
  onEmbed = () => seen.push(activity.snapshot().checks.map((c) => [c.kind, c.bookTitle, c.done, c.total])[0]);
  assert.deepEqual(await catchUp.runMatching(free), { matched: [...recent, old[1]], failed: [] });
  assert.deepEqual(seen, [['sentences', 'recent', 0, 2], ['sentences', 'recent', 1, 2], ['sentences', 'old', 0, 1]]);
  assert.deepEqual(activity.snapshot().checks, []);
  assert.deepEqual(rest(), before, 'only the matches changed');
  assert.equal(attributionRepository.getBySmartChapterId(recent[0])[0].anchors.items[0].block_id, 'blk');
  assert.deepEqual(mine(), []);

  // T3
  const waits = makeBook('waits', 3);
  let busy = false;
  let on = true;
  let polls = 0;
  onEmbed = () => { busy = true; };
  const order = [];
  const result = await catchUp.runMatching({
    ...free,
    enabled: () => on,
    isBusy: () => {
      if (!busy) return false;
      order.push(anchors.anchorState(waits[0]), activity.snapshot().checks.length);
      polls += 1;
      if (polls % 2 === 0) busy = false;
      if (polls === 4) on = false; // turned off while it waits after the second chapter
      return true;
    },
  });
  assert.deepEqual(result.matched, waits.slice(0, 2));
  assert.equal(order[0], 'ready', 'the chapter in hand is finished first');
  assert.equal(order[3], 0, 'nothing is shown while it waits');
  assert.deepEqual(mine(), [waits[2]]);

  // T4
  onEmbed = () => {};
  const fails = makeBook('fails', 3, { readAt: now });
  failing = true;
  assert.deepEqual(await catchUp.runMatching(free), { matched: [], failed: fails.slice(0, 2) });
  failing = false;
  assert.equal(anchors.requestAnchors(fails[0]), 'running', 'Compare does not say it failed');
  await anchors.whenSettled(fails[0]);
  assert.equal(anchors.anchorState(fails[0]), 'ready');

  // T5
  embeds = 0;
  assert.deepEqual(await catchUp.runMatching({ ...free, ready: async () => false }), { matched: [], failed: [] });
  assert.equal(embeds, 0);
  const one = catchUp.startMatching(free);
  assert.equal(catchUp.startMatching(free), one);
  assert.deepEqual((await one).matched.sort(), [fails[1], fails[2], waits[2]].sort());
  let asked = 0;
  await catchUp.runMatching({ ...free, ready: async () => { asked += 1; return true; } });
  assert.equal(asked, 0, 'nothing to do: the models are not asked for');

  // T6
  const saved = settingsService.get().matchSentencesInBackground;
  assert.equal(saved, true);
  assert.throws(() => settingsService.update({ matchSentencesInBackground: 'no' }), /must be a boolean/);
  const server = require('../server').listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const realStart = catchUp.startMatching;
  let starts = 0;
  catchUp.startMatching = async () => { starts += 1; };
  try {
    const put = async (body) => (await fetch(`http://127.0.0.1:${server.address().port}/api/settings`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })).json();
    assert.equal((await put({ matchSentencesInBackground: false })).matchSentencesInBackground, false);
    assert.equal(starts, 0);
    makeBook('off', 1);
    const { enabled, ...usual } = free;
    assert.deepEqual((await catchUp.runMatching(usual)).matched, [], 'off: nothing is matched');
    assert.equal((await put({ matchSentencesInBackground: true })).matchSentencesInBackground, true);
    assert.equal(starts, 1);
  } finally {
    catchUp.startMatching = realStart;
    settingsService.update({ matchSentencesInBackground: true });
    server.close();
  }

  // T7
  const { describeModelActivity } = await import(path.join(__dirname, '..', '..', 'frontend', 'src', 'lib', 'modelActivity.ts'));
  const item = (kind) => ({ kind, bookId: 'b', bookTitle: 'Cats', done: 1, total: 9, since: null });
  const say = (checks) => describeModelActivity({ call: null, sent: 0, queued: 0, recent: null, waiting: null, checks }, 0);
  assert.deepEqual([say([item('sentences')]).title, say([item('sentences')]).task], ['Matching sentences', '1 of 9 chapters done: Cats']);
  assert.equal(say([item('sentences'), item('sources')]).title, 'Checking sources');
  console.log('sentence_link_catch_up_test: all passed');
}

main().then(() => { clear(); process.exit(0); }, (err) => { console.error(err); clear(); process.exit(1); });
