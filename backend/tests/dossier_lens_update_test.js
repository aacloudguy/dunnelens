'use strict';

// A dossier's later sources and its Lens Reading (services/lens/dossierLensService.js):
// - GET  /api/books/:id/dossier-sources/pending lists the sources the reading was not planned from;
// - POST /api/books/:id/dossier-sources/apply { mode: 'new' } adds chapters for them after the
//   chapters already written, which stay as they were; { mode: 'whole' } writes it all again in
//   place (409 has_edits unless confirmed);
// - adding a source indexes only its own chapters, so the chapters already written keep their
//   source chunks (before, the whole dossier was re-chunked with new ids).
// Needs the sidecar (embeddings). The language model is a stub provider, registered like the
// real ones so the cost ledger records its calls.
//
// Run: DB_PATH=storage/test-data.db node backend/tests/dossier_lens_update_test.js

const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');

if (!process.env.DB_PATH) {
  // Never run against the dev library.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-dossier-lens-'));
  process.env.DB_PATH = path.join(dir, 'dossier-lens.db');
}

const { getDatabase } = require('../db/database');
const aiService = require('../services/ai/aiService');
const bookService = require('../services/bookService');
const editorialService = require('../services/synthesis/editorialService');
const dossierLensService = require('../services/lens/dossierLensService');
const importQueueRepository = require('../repositories/importQueueRepository');
const smartChapterRepository = require('../repositories/smartChapterRepository');
const chapterRepository = require('../repositories/chapterRepository');
const outlineRepository = require('../repositories/outlineRepository');
const app = require('../server');

console.log('=== dossier_lens_update_test.js ===');

// A stub model: answers with sentences taken from the text it was given, so the result is short
// and grounded.
const STUB = 'stub-dossier-lens';
aiService.registerProvider({
  providerType: 'local',
  timeoutMs: 5000,
  model: `${STUB}-model`,
  getName: () => STUB,
  isAvailable: () => true,
  async summarize({ text }) {
    const sentences = String(text || '').match(/[A-Z][^.!?]{30,200}[.!?]/g) || ['The sources describe the subject.'];
    return {
      summary: sentences.slice(-4).join(' '),
      provider: STUB,
      model: `${STUB}-model`,
      durationMs: 5,
      finish_reason: 'stop',
      usage: { prompt_tokens: 50, completion_tokens: 20 },
    };
  },
});
const previousProvider = aiService.activeProviderName;
aiService.activeProviderName = STUB;

function paragraphOn(topic, n) {
  const lines = [];
  for (let i = 0; i < n; i++) {
    lines.push(`${topic} matters for reason number ${i + 1}, which the researchers measured carefully over several seasons. `
      + `Their notes on ${topic.toLowerCase()} describe the method, the instruments and the doubts that remained afterwards.`);
  }
  return lines.join('\n\n');
}

function request(method, url, data) {
  return new Promise((resolve, reject) => {
    const body = data === undefined ? null : JSON.stringify(data);
    const u = new URL(url);
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname,
      method,
      headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {},
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function waitForTask(taskId, maxWaitMs = 180000) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const task = importQueueRepository.getById(taskId);
    if (task && ['completed', 'failed', 'cancelled', 'interrupted'].includes(task.status)) return task;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Task ${taskId} timed out`);
}

let passed = 0;
async function step(name, fn) {
  await fn();
  console.log(`  ✓ ${name}`);
  passed++;
}

function chunkIdsResolve(db, ids) {
  if (ids.length === 0) return true;
  const rows = db.prepare(`SELECT id FROM semantic_chunks WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  return rows.length === new Set(ids).size;
}

async function main() {
  const db = getDatabase();
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const created = [];

  try {
    // ── Separate Lens book: a dossier, then "Make the Lens Reading" ────────────────
    const dossier = bookService.createDossier({ title: 'Lens Update Dossier', author: 'Test' });
    created.push(dossier.id);
    await bookService.addContentToDossier(dossier.id, { title: 'Source on Tides', text: paragraphOn('Tidal flow', 12) });

    const made = await request('POST', `${base}/api/resynthesis/${dossier.id}`, {});
    assert.strictEqual(made.status, 202, `Make the Lens Reading: ${JSON.stringify(made.body)}`);
    const lensId = made.body.bookId;
    created.push(lensId);
    const madeTask = await waitForTask(made.body.taskId);
    assert.strictEqual(madeTask.status, 'completed', madeTask.error || '');

    await step('a fresh Lens Reading has nothing pending, asked from either book', async () => {
      for (const id of [dossier.id, lensId]) {
        const res = await request('GET', `${base}/api/books/${id}/dossier-sources/pending`);
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.lensBookId, lensId);
        assert.strictEqual(res.body.newChapterCount, 0);
      }
    });

    await step('apply with nothing new is 409 nothing_new', async () => {
      const res = await request('POST', `${base}/api/books/${lensId}/dossier-sources/apply`, { mode: 'new' });
      assert.strictEqual(res.status, 409);
      assert.strictEqual(res.body.code, 'nothing_new');
    });

    await bookService.addContentToDossier(dossier.id, { title: 'Source on Currents', text: paragraphOn('Ocean current', 12) });

    await step('a source added later is listed as pending', async () => {
      const res = await request('GET', `${base}/api/books/${dossier.id}/dossier-sources/pending`);
      assert.ok(res.body.newChapterCount >= 1, JSON.stringify(res.body));
      assert.deepStrictEqual(res.body.sources.map((s) => s.title), ['Source on Currents']);
    });

    const before = smartChapterRepository.getByBookId(lensId);
    const attributionsBefore = db.prepare(`
      SELECT pa.id FROM paragraph_attributions pa JOIN smart_chapters sc ON sc.id = pa.smart_chapter_id
      WHERE sc.book_id = ?`).all(lensId).length;
    const usageBefore = db.prepare("SELECT COUNT(*) AS n FROM llm_usage WHERE book_id = ?").get(lensId).n;

    let applyTask;
    await step("apply mode 'new' queues a task; a second apply while it runs is 409 busy", async () => {
      const res = await request('POST', `${base}/api/books/${lensId}/dossier-sources/apply`, { mode: 'new' });
      assert.strictEqual(res.status, 202, JSON.stringify(res.body));
      assert.strictEqual(res.body.lensBookId, lensId);
      const again = await request('POST', `${base}/api/books/${dossier.id}/dossier-sources/apply`, { mode: 'new' });
      assert.strictEqual(again.status, 409);
      assert.strictEqual(again.body.code, 'busy');
      // The stub model is quick: check busy only if the task was still running after the answer.
      const whileBusy = await request('GET', `${base}/api/books/${lensId}/dossier-sources/pending`);
      const stillRunning = !['completed', 'failed'].includes(importQueueRepository.getById(res.body.taskId).status);
      if (stillRunning) assert.strictEqual(whileBusy.body.busy, true, 'pending says busy while the task runs');
      applyTask = await waitForTask(res.body.taskId);
      assert.strictEqual(applyTask.status, 'completed', applyTask.error || '');
    });

    await step('new chapters come after the old ones, which are unchanged', async () => {
      const after = smartChapterRepository.getByBookId(lensId);
      assert.ok(after.length > before.length, `expected new Lens chapters (${before.length} -> ${after.length})`);
      for (const old of before) {
        const now = after.find((r) => r.id === old.id);
        assert.ok(now, `chapter ${old.id} still there`);
        assert.strictEqual(now.content, old.content, `chapter ${old.id} content unchanged`);
        assert.strictEqual(now.sequence, old.sequence);
      }
      const lastOld = Math.max(...before.map((r) => r.sequence));
      const added = after.filter((r) => !before.some((o) => o.id === r.id));
      assert.ok(added.every((r) => r.sequence > lastOld), 'new chapters are numbered after the old ones');
      const attributionsKept = db.prepare(`
        SELECT COUNT(*) AS n FROM paragraph_attributions WHERE smart_chapter_id IN (${before.map(() => '?').join(',')})
      `).get(...before.map((r) => r.id)).n;
      assert.strictEqual(attributionsKept, attributionsBefore, 'old chapters keep their source links');

      // Planned only from the new source's chunks, in the Lens book's copy of it.
      const copy = chapterRepository.getByBookId(lensId).find((c) => c.title === 'Source on Currents');
      assert.ok(copy, 'the new source was copied into the Lens book');
      const copyChunks = new Set(db.prepare('SELECT id FROM semantic_chunks WHERE chapter_id = ?').all(copy.id).map((r) => r.id));
      assert.ok(copyChunks.size > 0, 'the copy is indexed');
      for (const r of added) {
        for (const id of r.planned_source_section_ids) assert.ok(copyChunks.has(id), `${r.id} planned from the new source only`);
      }
      const outline = outlineRepository.getByBookId(lensId);
      for (const r of added) assert.ok(outline.chapters.some((c) => c.chapterId === r.id), `${r.id} in the outline`);
      assert.ok(added.some((r) => r.status !== 'pending'), 'the first new chapters were written');
    });

    await step('nothing pending afterwards; the model calls are charged to the Lens book', async () => {
      assert.strictEqual(dossierLensService.getPending(lensId).newChapterCount, 0);
      const usageAfter = db.prepare("SELECT COUNT(*) AS n FROM llm_usage WHERE book_id = ?").get(lensId).n;
      assert.ok(usageAfter > usageBefore, `llm_usage rows for the Lens book (${usageBefore} -> ${usageAfter})`);
    });

    // ── The model does not answer: the task must not say the chapters were written ──
    const synthesisService = require('../services/synthesis/synthesisService');
    const realSynthesize = synthesisService.synthesizeChapter;
    let downCalls = 0;
    const modelDown = async () => {
      downCalls++;
      const err = new Error('The language model did not answer (test).');
      err.code = 'model_unavailable';
      throw err;
    };
    const stageOf = (task, name) => (task.stages || []).find((s) => s.stage === name)?.status;
    const downDossier = bookService.createDossier({ title: 'Model Down Dossier', author: 'Test' });
    created.push(downDossier.id);
    await bookService.addContentToDossier(downDossier.id, { title: 'Source on Dunes', text: paragraphOn('Dune migration', 12) });
    let downLensId;
    try {
      synthesisService.synthesizeChapter = modelDown;
      await step('Make the Lens Reading with the model down: synthesis failed, chapters left to write', async () => {
        const res = await request('POST', `${base}/api/resynthesis/${downDossier.id}`, {});
        assert.strictEqual(res.status, 202, JSON.stringify(res.body));
        downLensId = res.body.bookId;
        created.push(downLensId);
        const task = await waitForTask(res.body.taskId);
        assert.strictEqual(stageOf(task, 'synthesis'), 'failed', JSON.stringify(task.stages));
        assert.ok(downCalls >= 1 && downCalls <= aiService.synthesisConcurrency(), `no chapter tried after the failure (${downCalls})`);
        assert.ok(smartChapterRepository.getByBookId(downLensId).every((r) => r.status !== 'generated'), 'nothing written');
      });

      synthesisService.synthesizeChapter = realSynthesize;
      // Write the reading, so "apply new" has a reading to add to.
      await editorialService.synthesizeNextChapters(downLensId, 10);
      await bookService.addContentToDossier(downDossier.id, { title: 'Source on Ripples', text: paragraphOn('Sand ripple', 12) });
      downCalls = 0;
      synthesisService.synthesizeChapter = modelDown;
      await step("apply mode 'new' with the model down: synthesis failed, other new chapters not tried", async () => {
        const res = await request('POST', `${base}/api/books/${downLensId}/dossier-sources/apply`, { mode: 'new' });
        assert.strictEqual(res.status, 202, JSON.stringify(res.body));
        const task = await waitForTask(res.body.taskId);
        assert.strictEqual(task.status, 'completed', task.error || '');
        assert.strictEqual(stageOf(task, 'synthesis'), 'failed', JSON.stringify(task.stages));
        assert.ok(downCalls >= 1 && downCalls <= aiService.synthesisConcurrency(), `no chapter tried after the failure (${downCalls})`);
      });
    } finally {
      synthesisService.synthesizeChapter = realSynthesize;
    }

    // ── Cancel in the import queue stops it writing ────────────────────────────────
    await step("cancelled 'new': stops at the next step, adds no chapters, writes none", async () => {
      const dossierLensService = require('../services/lens/dossierLensService');
      await bookService.addContentToDossier(downDossier.id, { title: 'Source on Dune Grass', text: paragraphOn('Marram grass', 12) });
      const before = smartChapterRepository.getByBookId(downLensId).length;
      let writes = 0;
      synthesisService.synthesizeChapter = async () => { writes++; return { skipped: true }; };
      try {
        // Cancelled at once: nothing happens.
        const stages = [];
        await assert.rejects(dossierLensService.addNewSourcesToLens(downLensId, {
          onStage: (st) => stages.push(st), shouldStop: () => true,
        }), /cancelled/);
        assert.deepStrictEqual(stages, []);
        // Cancelled while it plans: the plan is dropped, no chapter is added or written.
        let cancelled = false;
        await assert.rejects(dossierLensService.addNewSourcesToLens(downLensId, {
          onStage: (st) => { if (st === 'plan') cancelled = true; }, shouldStop: () => cancelled,
        }), /cancelled/);
      } finally {
        synthesisService.synthesizeChapter = realSynthesize;
      }
      assert.strictEqual(smartChapterRepository.getByBookId(downLensId).length, before, 'no chapters added');
      assert.strictEqual(writes, 0, 'no chapter written');
    });

    // ── Whole reading again, with an edited chapter ───────────────────────────────
    await bookService.addContentToDossier(dossier.id, { title: 'Source on Waves', text: paragraphOn('Wave height', 10) });
    const edited = smartChapterRepository.getByBookId(lensId)[0];
    const meta = { ...(edited.metadata || {}), canonicalBlocks: [{ id: 'b-test', type: 'paragraph', text: 'My own words.', origin: 'yours' }] };
    db.prepare('UPDATE smart_chapters SET metadata_json = ? WHERE id = ?').run(JSON.stringify(meta), edited.id);

    await step("apply mode 'whole' with edits is 409 has_edits until confirmed", async () => {
      const res = await request('POST', `${base}/api/books/${lensId}/dossier-sources/apply`, { mode: 'whole' });
      assert.strictEqual(res.status, 409);
      assert.strictEqual(res.body.code, 'has_edits');
      assert.strictEqual(dossierLensService.getPending(lensId).newChapterCount > 0, true, 'nothing changed on 409');
    });

    await step("apply mode 'whole' confirmed writes it again in place, from every source", async () => {
      const res = await request('POST', `${base}/api/books/${lensId}/dossier-sources/apply`, { mode: 'whole', confirmReplaceEdits: true });
      assert.strictEqual(res.status, 202, JSON.stringify(res.body));
      assert.strictEqual(res.body.lensBookId, lensId, 'same book, no new Lens book');
      const task = await waitForTask(res.body.taskId);
      assert.strictEqual(task.status, 'completed', task.error || '');
      assert.strictEqual(dossierLensService.getPending(lensId).newChapterCount, 0);
      const versions = db.prepare('SELECT COUNT(*) AS n FROM smart_chapter_versions WHERE smart_chapter_id = ?').get(edited.id).n;
      assert.ok(versions >= 1, 'the edited version is kept in history');
      const titles = chapterRepository.getByBookId(lensId).map((c) => c.title);
      assert.ok(titles.includes('Source on Waves'), 'the new source was copied before writing');
    });

    // ── In place: the dossier holds its own Lens chapters ───────────────────────────
    const inPlace = bookService.createDossier({ title: 'In Place Dossier', author: 'Test' });
    created.push(inPlace.id);
    await bookService.addContentToDossier(inPlace.id, { title: 'Source on Glaciers', text: paragraphOn('Glacier retreat', 12) });
    await editorialService.generateSingleBookOutline(inPlace.id, { fast: true });
    const planned = smartChapterRepository.getByBookId(inPlace.id);
    assert.ok(planned.length > 0);
    const plannedIds = planned.flatMap((r) => r.planned_source_section_ids);

    await bookService.addContentToDossier(inPlace.id, { title: 'Source on Ice Cores', text: paragraphOn('Ice core', 12) });

    await step('adding a source keeps the chunks the written chapters were planned from', async () => {
      assert.ok(chunkIdsResolve(db, plannedIds), 'planned chunk ids still exist after the append');
    });

    await step('in place: the dossier is its own Lens book and the new source is pending', async () => {
      const link = dossierLensService.findLensBook(inPlace.id);
      assert.deepStrictEqual(link, { dossierId: inPlace.id, lensBookId: inPlace.id, inPlace: true });
      const pending = dossierLensService.getPending(inPlace.id);
      assert.deepStrictEqual(pending.sources.map((s) => s.title), ['Source on Ice Cores']);
    });

    await step("in place: apply mode 'new' adds chapters from the new source", async () => {
      const res = await request('POST', `${base}/api/books/${inPlace.id}/dossier-sources/apply`, { mode: 'new' });
      assert.strictEqual(res.status, 202, JSON.stringify(res.body));
      const task = await waitForTask(res.body.taskId);
      assert.strictEqual(task.status, 'completed', task.error || '');
      const after = smartChapterRepository.getByBookId(inPlace.id);
      assert.ok(after.length > planned.length);
      assert.ok(chunkIdsResolve(db, plannedIds), 'old chapters still resolve');
      assert.strictEqual(dossierLensService.getPending(inPlace.id).newChapterCount, 0);
    });

    // Two sources added one at a time: each chapter is indexed on its own (sequence from 0).
    await bookService.addContentToDossier(inPlace.id, { title: 'Source on Tides', text: paragraphOn('Tidal range', 12) });
    await bookService.addContentToDossier(inPlace.id, { title: 'Source on Currents', text: paragraphOn('Ocean current', 12) });

    await step('chunks read back in book order: by chapter, never interleaved', async () => {
      const semanticChunkRepository = require('../repositories/semanticChunkRepository');
      const numberOf = new Map(chapterRepository.getByBookId(inPlace.id).map((c) => [c.id, c.number]));
      const order = semanticChunkRepository.getByBookId(inPlace.id).map((c) => numberOf.get(c.chapterId || c.chapter_id));
      assert.ok(order.length > 2);
      assert.deepStrictEqual(order, [...order].sort((a, b) => a - b), `chapter order ${order.join(',')}`);
    });

    await step('a whole-book plan made elsewhere (Compress, editorial/generate) covers the new sources', async () => {
      assert.strictEqual(dossierLensService.getPending(inPlace.id).sources.length, 2);
      await editorialService.generateSingleBookOutline(inPlace.id, { fast: true });
      assert.strictEqual(dossierLensService.getPending(inPlace.id).newChapterCount, 0,
        'nothing offered again as new after a plan from every source');
    });

    await step('a topic plan does not move the coverage marker', async () => {
      await bookService.addContentToDossier(inPlace.id, { title: 'Source on Waves 2', text: paragraphOn('Wave height', 12) });
      await editorialService.generateOutline({ bookIds: [inPlace.id], collectionId: inPlace.id, topic: 'glaciers', outlineId: `book-editorial-${inPlace.id}`, fast: true });
      assert.strictEqual(dossierLensService.getPending(inPlace.id).newChapterCount > 0, true);
    });

    await step('a book that is not a dossier has nothing pending, and apply is 404', async () => {
      const now = new Date().toISOString();
      const plainId = `plain-${Date.now()}`;
      db.prepare('INSERT INTO books (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)').run(plainId, 'Plain', now, now);
      created.push(plainId);
      const res = await request('GET', `${base}/api/books/${plainId}/dossier-sources/pending`);
      assert.strictEqual(res.body.newChapterCount, 0);
      assert.strictEqual(res.body.lensBookId, null);
      const applied = await request('POST', `${base}/api/books/${plainId}/dossier-sources/apply`, { mode: 'new' });
      assert.strictEqual(applied.status, 404);
    });
  } finally {
    aiService.activeProviderName = previousProvider;
    for (const id of created) {
      try { bookService.deleteBook(id); } catch (_) { /* best effort */ }
    }
    await new Promise((r) => server.close(r));
  }

  console.log(`\n${passed} passed`);
}

main().then(() => process.exit(0)).catch((err) => {
  console.error('✗ FAILED:', err);
  aiService.activeProviderName = previousProvider;
  process.exit(1);
});
