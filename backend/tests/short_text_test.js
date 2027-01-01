'use strict';
/**
 * Texts too short to compress (under the chunker's 75 words).
 * - Compress says so, instead of "Wait for the import to finish".
 * - A source added to a dossier is indexed as a whole: its short sections share chunks. One by
 *   one, a source made only of short sections was in no chunk, however long it was.
 * - A source too short on its own is not offered chapters of its own; "Re-make the whole
 *   reading" takes it in, and it is not offered again afterwards.
 * No models: embeddings and chapter writing are stubbed, and the outline is the fast, deterministic one.
 */
const assert = require('node:assert');
const http = require('node:http');

if (!process.env.DB_PATH) {
  console.error('Set DB_PATH to a test database.');
  process.exit(1);
}

const embeddingService = require('../services/semantic/embeddings/embeddingService');
embeddingService.embedChunks = async (chunks) => chunks.map((c) => ({ ...c, embedding: [1, 0, 0] }));

const synthesisService = require('../services/synthesis/synthesisService');
synthesisService.synthesizeChapter = async () => ({ skipped: true }); // planning is tested here, not writing

const bookRepository = require('../repositories/bookRepository');
const chapterRepository = require('../repositories/chapterRepository');
const semanticChunkRepository = require('../repositories/semanticChunkRepository');
const bookService = require('../services/bookService');
const editorialService = require('../services/synthesis/editorialService');
const dossierLensService = require('../services/lens/dossierLensService');
const semanticLifecycle = require('../services/semantic/semanticLifecycle');
const { getDatabase } = require('../db/database');
const app = require('../server');

const prose = (topic, sentences) => Array.from({ length: sentences }, (_, i) =>
  `${topic} was measured in season ${i + 1} and the careful notes describe what the observers saw there.`).join(' ');

const created = [];
function book(title, content, chunkRole) {
  const id = `book-short-${Date.now()}-${created.length}`;
  created.push(id);
  bookRepository.create({ id, title, author: 'Test', status: 'ready' });
  const chapter = chapterRepository.create({ id: `${id}-1`, book_id: id, number: 1, title: 'One', content, word_count: content.split(/\s+/).length });
  if (chunkRole) {
    semanticChunkRepository.insertBatch([{
      id: `${id}-chunk`, bookId: id, chapterId: chapter.id, sequence: 0, sectionHeading: 'One', contentType: 'paragraph',
      textContent: content, canonicalBlock: null, sourceReference: 'One', structuralRole: chunkRole, tokenCount: 10,
      contentHash: `${id}-hash`, metadata: {}, embedding: [1, 0, 0],
    }]);
  }
  return id;
}

(async () => {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const post = async (url, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  try {
    const short = book('A note', 'Only a few words here.');
    await semanticLifecycle.indexBook(short, { skipJob: true });
    for (const [route, body] of [['synthesize-next', { count: 3 }], ['synthesize-all', {}]]) {
      const res = await post(`/api/books/${short}/editorial/${route}`, body);
      assert.strictEqual(res.status, 422, JSON.stringify(res.body));
      assert.strictEqual(res.body.code, 'too_short');
      assert.match(res.body.error, /too short to compress: it has 5 words.*at least 75/);
    }
    console.log('  ✓ Compress on a short text says it is too short');

    const unindexed = await post(`/api/books/${book('Long', prose('Rain', 20))}/editorial/synthesize-next`, { count: 1 });
    assert.strictEqual(unindexed.body.code, 'not_indexed');
    assert.match(unindexed.body.error, /Wait for the import/);
    const front = await post(`/api/books/${book('Front', prose('Rain', 20), 'front_matter')}/editorial/synthesize-next`, { count: 1 });
    assert.strictEqual(front.body.code, 'nothing_to_compress');
    console.log('  ✓ a text not indexed yet, and one with only front matter, each get their own reason');

    const dossier = bookService.createDossier({ title: 'Short sources', author: 'Test' });
    created.push(dossier.id);
    const sections = ['Alpha', 'Bravo', 'Delta', 'Gamma'].map((t) => `# ${t}\n\n${prose(t, 3)}`).join('\n\n');
    await bookService.addContentToDossier(dossier.id, { title: 'Sections', fileBuffer: Buffer.from(sections), originalFilename: 'sections.md' });
    const indexed = semanticChunkRepository.getByBookId(dossier.id).map((c) => c.textContent).join('\n');
    for (const t of ['Alpha', 'Bravo', 'Delta', 'Gamma']) assert.ok(indexed.includes(`${t} was measured in season 3`), `${t} is indexed`);
    console.log('  ✓ a source of short sections is indexed whole');

    await bookService.addContentToDossier(dossier.id, { title: 'Tides', text: prose('Tide', 20) });
    await editorialService.generateSingleBookOutline(dossier.id, { fast: true });
    assert.strictEqual(dossierLensService.getPending(dossier.id).newChapterCount, 0);

    await bookService.addContentToDossier(dossier.id, { title: 'Note', text: prose('Moon', 2) });
    let pending = dossierLensService.getPending(dossier.id);
    assert.deepStrictEqual(pending.sources.map((s) => s.title), ['Note']);
    assert.strictEqual(pending.tooShort, true);
    const refused = await post(`/api/books/${dossier.id}/dossier-sources/apply`, { mode: 'new' });
    assert.strictEqual(refused.status, 409);
    assert.strictEqual(refused.body.code, 'too_short');
    console.log('  ✓ a short source alone is marked too short, and gets no chapters of its own');

    // What 'whole' does: mark everything covered, index the book again, plan it again.
    dossierLensService.setCoverage(dossier.id, Math.max(...chapterRepository.getByBookId(dossier.id).map((c) => c.number)));
    await semanticLifecycle.indexBook(dossier.id, { skipJob: true });
    await editorialService.generateSingleBookOutline(dossier.id, { fast: true });
    assert.ok(semanticChunkRepository.getByBookId(dossier.id).some((c) => c.textContent.includes('Moon was measured')));
    assert.strictEqual(dossierLensService.getPending(dossier.id).newChapterCount, 0);
    console.log('  ✓ the whole reading made again takes it in, and it is not offered again');

    await bookService.addContentToDossier(dossier.id, { title: 'Second note', text: prose('Comet', 2) });
    await bookService.addContentToDossier(dossier.id, { title: 'Currents', text: prose('Current', 20) });
    pending = dossierLensService.getPending(dossier.id);
    assert.strictEqual(pending.tooShort, false);
    await dossierLensService.addNewSourcesToLens(dossier.id);
    const smart = getDatabase().prepare('SELECT planned_source_section_ids AS ids FROM smart_chapters WHERE book_id = ?').all(dossier.id);
    const plannedIds = new Set(smart.flatMap((r) => JSON.parse(r.ids)));
    const withNote = semanticChunkRepository.getByBookId(dossier.id).find((c) => c.textContent.includes('Comet was measured'));
    assert.ok(withNote && plannedIds.has(withNote.id), 'the note is in a chunk a new chapter is planned from');
    const alive = new Set(semanticChunkRepository.getByBookId(dossier.id).map((c) => c.id));
    for (const id of plannedIds) assert.ok(alive.has(id), 'chapters already planned keep their chunks');
    assert.strictEqual(dossierLensService.getPending(dossier.id).newChapterCount, 0);
    console.log('  ✓ a short source added with a longer one goes into the new chapters');
  } finally {
    for (const id of created) { try { bookService.deleteBook(id); } catch { /* best effort */ } }
    await new Promise((r) => server.close(r));
  }
  process.exit(0);
})().catch((err) => { console.error('✗ FAILED:', err); process.exit(1); });
