'use strict';
/**
 * Highlights and notes on the Lens Reading (chunk 4b; schema v6 annotations;
 * GET /api/books/:id/annotations, POST/PATCH/DELETE /api/annotations).
 *
 * T1 plain text: markup, links, figures, escaped dollars, maths kept whole, source tags removed
 * T2 create, list, change colour/font/note, delete; bad bodies 400, unknown ids 404
 * T3 anchoring: anchored; moved after an edit shifts the words (and written back); moved to
 *    another chapter; orphaned after the words are gone; order is reading order, orphans last
 * T4 a selection across two paragraphs
 * T5 the bundle snapshot carries the annotations
 * T6 lifecycle operations A and B keep annotations; D (erase) deletes them
 * T7 a fresh database migrates to v6
 * T8 Change words: a highlight widened and narrowed keeps its colour, typeface and note; bad ranges
 *    400, a chapter of another book 404; a highlighted paragraph moved in the editor (PUT blocks)
 *    stays anchored, and so does one cut and pasted elsewhere
 */

const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const AdmZip = require('adm-zip');
const Database = require('better-sqlite3');
const { getDatabase } = require('../db/database');
const app = require('../server');
const { plainOf, unitsOf } = require('../services/annotations/anchor');

const stamp = Date.now();
const bookId = `test-annot-${stamp}`;
const sc1 = `${bookId}-sc1`;
const sc2 = `${bookId}-sc2`;

const P1 = 'Fog held the boats. The men waited on the steps.';
const P2 = 'At noon the city crossed the bridge toward the market.';
const P3 = 'Evening brought **lamps** and a cold wind from the sea.';

function seed() {
  const db = getDatabase();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO books (id, title, author, description, cover_path, content_type, status, created_at, updated_at, original_filename)
     VALUES (?, 'Annotation Test', 'A. Writer', '', NULL, 'novel', 'active', ?, ?, 'x.md')`,
  ).run(bookId, now, now);
  const insert = db.prepare(
    `INSERT INTO smart_chapters (id, book_id, sequence, title, status, planned_source_section_ids, content, metadata_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'generated', '[]', ?, ?, ?, ?)`,
  );
  const blocks1 = [
    { id: 'lp-h', type: 'heading', level: 3, text: 'Morning' },
    { id: 'lp-a', type: 'paragraph', text: P1 },
    { id: 'lp-b', type: 'paragraph', text: P2 },
    { id: 'lp-l', type: 'list', ordered: false, items: ['first point', 'second point'] },
  ];
  insert.run(sc1, bookId, 1, 'One', `${P1}\n\n${P2}`, JSON.stringify({ canonicalBlocks: blocks1 }), now, now);
  insert.run(sc2, bookId, 2, 'Two', P3, JSON.stringify({ canonicalBlocks: [{ id: 'lp-c', type: 'paragraph', text: P3 }] }), now, now);
}

function setBlocks(id, blocks) {
  getDatabase().prepare('UPDATE smart_chapters SET metadata_json = ? WHERE id = ?')
    .run(JSON.stringify({ canonicalBlocks: blocks }), id);
}

async function run() {
  console.log('=== annotations_test.js ===');
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body) => {
    const res = await fetch(`${base}${url}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
    return { status: res.status, json };
  };
  const list = async () => (await call('GET', `/api/books/${bookId}/annotations`)).json.annotations;
  const range = (blockId, text, at) => {
    const start = at.indexOf(text);
    assert.ok(start >= 0, `${text} in ${at}`);
    return { blockId, start, end: start + text.length, text };
  };

  try {
    console.log('T1: plain text');
    assert.equal(plainOf('A **bold** and *em* `code` ~~gone~~ word.'), 'A bold and em code gone word.');
    assert.equal(plainOf('See [the site](https://example.com) and ![a cat](cat.png) here.'), 'See the site and  here.');
    assert.equal(plainOf('It costs \\$5 and $x^2$ is **$y$** maths.'), 'It costs $5 and $x^2$ is $y$ maths.');
    const units = unitsOf([
      { type: 'paragraph', text: 'One fact [Source 3]. Two facts [Sources 4, 5].', sentences: [{ text: 'One fact [Source 3].' }, { text: 'Two facts [Sources 4, 5].' }] },
      { id: 'q', type: 'quote', text: 'Said so (Source 2)' },
      { id: 't', type: 'table', headers: ['a'], rows: [['b']] },
    ]);
    assert.deepEqual(units, [{ key: 'lp-i0', text: 'One fact. Two facts.' }, { key: 'q', text: 'Said so' }]);
    console.log('  PASS');

    seed();

    console.log('T2: CRUD and validation');
    let r = await call('POST', '/api/annotations', {
      bookId, smartChapterId: sc1, ranges: [range('lp-a', 'The men waited', P1)],
      prefix: 'Fog held the boats. ', suffix: ' on the steps.', colour: 'green', font: 'italic', note: '  Who were they?  ',
    });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const a1 = r.json.annotation;
    assert.match(a1.id, /^ann-/);
    assert.equal(a1.status, 'anchored');
    assert.equal(a1.note, 'Who were they?');
    assert.equal(a1.quote, 'The men waited');
    assert.equal(a1.font, 'italic');

    r = await call('PATCH', `/api/annotations/${a1.id}`, { colour: 'pink', note: 'Boatmen.' });
    assert.equal(r.status, 200);
    assert.equal(r.json.annotation.colour, 'pink');
    assert.equal(r.json.annotation.font, 'italic');
    assert.equal(r.json.annotation.note, 'Boatmen.');

    const bad = [
      { bookId, smartChapterId: sc1, ranges: [] },
      { bookId, smartChapterId: sc1, ranges: [{ blockId: 'lp-a', start: 3, end: 2, text: '' }] },
      { bookId, smartChapterId: sc1, ranges: [{ blockId: 'lp-a', start: 0, end: 3, text: 'Fo' }] },
      { bookId, smartChapterId: sc1, ranges: [range('lp-a', 'Fog', P1)], colour: 'orange' },
      { bookId, smartChapterId: sc1, ranges: [range('lp-a', 'Fog', P1)], font: 'comic' },
    ];
    for (const body of bad) assert.equal((await call('POST', '/api/annotations', body)).status, 400, JSON.stringify(body));
    assert.equal((await call('POST', '/api/annotations', { bookId: 'nope', smartChapterId: sc1, ranges: [range('lp-a', 'Fog', P1)] })).status, 404);
    assert.equal((await call('POST', '/api/annotations', { bookId, smartChapterId: 'nope', ranges: [range('lp-a', 'Fog', P1)] })).status, 404);
    assert.equal((await call('PATCH', '/api/annotations/ann-nope', { colour: 'blue' })).status, 404);
    assert.equal((await call('PATCH', `/api/annotations/${a1.id}`, { colour: 'blue', note: 5 })).status, 400);
    assert.equal((await call('GET', '/api/books/nope/annotations')).status, 404);

    const temp = (await call('POST', '/api/annotations', { bookId, smartChapterId: sc1, ranges: [range('lp-l/1', 'second', 'second point')] })).json.annotation;
    assert.equal(temp.status, 'anchored');
    assert.equal(temp.colour, 'yellow');
    assert.equal(temp.font, 'reading');
    assert.equal((await call('DELETE', `/api/annotations/${temp.id}`)).status, 200);
    assert.equal((await call('DELETE', `/api/annotations/${temp.id}`)).status, 404);
    console.log('  PASS');

    console.log('T3: anchoring');
    const a2 = (await call('POST', '/api/annotations', { bookId, smartChapterId: sc1, ranges: [range('lp-b', 'the bridge', P2)] })).json.annotation;
    const a3 = (await call('POST', '/api/annotations', { bookId, smartChapterId: sc2, ranges: [range('lp-c', 'lamps', plainOf(P3))], note: 'gaslight' })).json.annotation;
    const a4 = (await call('POST', '/api/annotations', { bookId, smartChapterId: sc1, ranges: [range('lp-h', 'Morning', 'Morning')] })).json.annotation;
    let all = await list();
    assert.deepEqual(all.map((a) => a.id), [a4.id, a1.id, a2.id, a3.id], 'reading order');
    assert.ok(all.every((a) => a.status === 'anchored'));

    // The reader adds words before the highlight: it moves within its paragraph.
    setBlocks(sc1, [
      { id: 'lp-h', type: 'heading', level: 3, text: 'Morning' },
      { id: 'lp-a', type: 'paragraph', text: `Grey and still, fog held the boats. The men waited on the steps.` },
      { id: 'lp-b', type: 'paragraph', text: P2 },
    ]);
    all = await list();
    const moved = all.find((a) => a.id === a1.id);
    assert.equal(moved.status, 'moved');
    assert.equal(moved.ranges[0].start, 'Grey and still, fog held the boats. '.length);
    // Written back: the next read finds it anchored.
    assert.equal((await list()).find((a) => a.id === a1.id).status, 'anchored');

    // The paragraph moves to the other chapter.
    setBlocks(sc1, [{ id: 'lp-h', type: 'heading', level: 3, text: 'Morning' }]);
    setBlocks(sc2, [{ id: 'lp-c', type: 'paragraph', text: P3 }, { id: 'lp-z', type: 'paragraph', text: P2 }]);
    all = await list();
    const a2now = all.find((a) => a.id === a2.id);
    assert.equal(a2now.status, 'moved');
    assert.equal(a2now.smartChapterId, sc2);
    assert.equal(a2now.ranges[0].blockId, 'lp-z');

    // Re-synthesis replaces the words: orphaned, kept, listed last.
    setBlocks(sc2, [{ id: 'lp-new', type: 'paragraph', text: 'Night fell over the harbour.' }]);
    all = await list();
    const orphans = all.filter((a) => a.status === 'orphaned').map((a) => a.id).sort();
    assert.deepEqual(orphans, [a1.id, a2.id, a3.id].sort());
    assert.equal(all[0].id, a4.id);
    assert.equal(all.find((a) => a.id === a3.id).note, 'gaslight');
    console.log('  PASS');

    console.log('T4: a selection across two paragraphs');
    setBlocks(sc1, [{ id: 'lp-a', type: 'paragraph', text: P1 }, { id: 'lp-b', type: 'paragraph', text: P2 }]);
    r = await call('POST', '/api/annotations', {
      bookId, smartChapterId: sc1, ranges: [range('lp-a', 'on the steps.', P1), range('lp-b', 'At noon', P2)],
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.annotation.quote, 'on the steps.\nAt noon');
    assert.equal(r.json.annotation.status, 'anchored');
    // One half is gone: the whole annotation is orphaned (never half a highlight).
    setBlocks(sc1, [{ id: 'lp-a', type: 'paragraph', text: P1 }, { id: 'lp-b', type: 'paragraph', text: 'Later the city slept.' }]);
    assert.equal((await list()).find((a) => a.id === r.json.annotation.id).status, 'orphaned');
    console.log('  PASS');

    console.log('T8: change words; a moved paragraph keeps its highlights');
    setBlocks(sc1, [
      { id: 'lp-h', type: 'heading', level: 3, text: 'Morning' },
      { id: 'lp-a', type: 'paragraph', text: P1 },
      { id: 'lp-b', type: 'paragraph', text: P2 },
    ]);
    const hw = (await call('POST', '/api/annotations', {
      bookId, smartChapterId: sc1, ranges: [range('lp-b', 'the city', P2)], colour: 'blue', font: 'sans', note: 'crowd',
    })).json.annotation;
    // Widen to the end of the paragraph, then narrow to one word.
    r = await call('PATCH', `/api/annotations/${hw.id}`, { ranges: [range('lp-b', 'the city crossed the bridge toward the market.', P2)], prefix: 'At noon ', suffix: '' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.annotation.quote, 'the city crossed the bridge toward the market.');
    assert.equal(r.json.annotation.status, 'anchored');
    assert.deepEqual([r.json.annotation.colour, r.json.annotation.font, r.json.annotation.note], ['blue', 'sans', 'crowd']);
    r = await call('PATCH', `/api/annotations/${hw.id}`, { ranges: [range('lp-b', 'city', P2)], prefix: 'At noon the ', suffix: ' crossed' });
    assert.equal(r.json.annotation.quote, 'city');
    assert.equal(r.json.annotation.ranges[0].start, P2.indexOf('city'));
    // Across two paragraphs.
    r = await call('PATCH', `/api/annotations/${hw.id}`, { ranges: [range('lp-a', 'on the steps.', P1), range('lp-b', 'At noon', P2)] });
    assert.equal(r.json.annotation.quote, 'on the steps.\nAt noon');
    assert.equal(r.json.annotation.ranges.length, 2);
    assert.equal((await call('PATCH', `/api/annotations/${hw.id}`, { ranges: [] })).status, 400);
    assert.equal((await call('PATCH', `/api/annotations/${hw.id}`, { ranges: [{ blockId: 'lp-b', start: 0, end: 4, text: 'At' }] })).status, 400);
    assert.equal((await call('PATCH', `/api/annotations/${hw.id}`, { ranges: [range('lp-b', 'At', P2)], smartChapterId: 'nope' })).status, 404);
    r = await call('PATCH', `/api/annotations/${hw.id}`, { ranges: [range('lp-b', 'the bridge', P2)], prefix: 'crossed ', suffix: ' toward' });
    assert.equal(r.json.annotation.note, 'crowd', 'the note survives every change of words');

    // The editor moves the highlighted paragraph above the other one: same block id, same words.
    let sc = (await call('GET', `/api/smart-chapters/${sc1}`)).json.smartChapter;
    let [h, pa, pb] = sc.metadata.canonicalBlocks;
    r = await call('PUT', `/api/smart-chapters/${sc1}/blocks`, { baseVersion: sc.updated_at, blocks: [h, pb, pa] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    let moved8 = (await list()).find((a) => a.id === hw.id);
    assert.equal(moved8.status, 'anchored');
    assert.deepEqual(moved8.ranges, [{ blockId: 'lp-b', start: P2.indexOf('the bridge'), end: P2.indexOf('the bridge') + 10, text: 'the bridge' }]);
    // Cut and pasted at the end (what the editor sends is the same block, elsewhere).
    sc = r.json.smartChapter;
    [h, pb, pa] = sc.metadata.canonicalBlocks;
    r = await call('PUT', `/api/smart-chapters/${sc1}/blocks`, { baseVersion: sc.updated_at, blocks: [h, pa, pb] });
    assert.equal(r.status, 200);
    moved8 = (await list()).find((a) => a.id === hw.id);
    assert.equal(moved8.status, 'anchored');
    assert.equal(moved8.ranges[0].blockId, 'lp-b');
    assert.equal((await call('DELETE', `/api/annotations/${hw.id}`)).status, 200);
    console.log('  PASS');

    console.log('T5: bundle snapshot');
    const zipRes = await fetch(`${base}/api/books/${bookId}/export`, { method: 'POST' });
    assert.equal(zipRes.status, 200);
    const zip = new AdmZip(Buffer.from(await zipRes.arrayBuffer()));
    const manifest = JSON.parse(zip.getEntry('manifest.json').getData().toString('utf8'));
    const file = manifest.paths[`/api/books/${bookId}/annotations`];
    assert.ok(file, 'bundle has the annotations path');
    const snap = JSON.parse(zip.getEntry(file).getData().toString('utf8'));
    assert.equal(snap.annotations.length, 5);
    console.log('  PASS');

    console.log('T6: lifecycle');
    const lifecycle = require('../services/lifecycle/bookLifecycleService');
    lifecycle.ensureLifecycle(bookId);
    lifecycle.executeOperationA(bookId);
    lifecycle.executeOperationB(bookId);
    const count = () => getDatabase().prepare('SELECT COUNT(*) AS n FROM annotations WHERE book_id = ?').get(bookId).n;
    assert.equal(count(), 5, 'A and B keep annotations');
    lifecycle.purgeLifecycle(bookId);
    assert.equal(count(), 0, 'D erases them');
    console.log('  PASS');

    console.log('T7: fresh database migrates to v6');
    const tmp = path.join(os.tmpdir(), `dl-annot-${stamp}.db`);
    require('node:child_process').execFileSync(process.execPath, ['-e', "require('./backend/db/database').getDatabase()"], {
      cwd: path.join(__dirname, '..', '..'),
      env: { ...process.env, DB_PATH: tmp },
      stdio: 'ignore',
    });
    const fresh = new Database(tmp, { readonly: true });
    try {
      assert.ok(fresh.pragma('user_version', { simple: true }) >= 6);
      assert.ok(fresh.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='annotations'").get());
    } finally {
      fresh.close();
      for (const f of [tmp, `${tmp}-wal`, `${tmp}-shm`]) fs.rmSync(f, { force: true });
    }
    console.log('  PASS');
    console.log('All annotation tests passed.');
  } finally {
    const db = getDatabase();
    db.prepare('DELETE FROM annotations WHERE book_id = ?').run(bookId);
    db.prepare('DELETE FROM smart_chapters WHERE book_id = ?').run(bookId);
    db.prepare('DELETE FROM book_lifecycle WHERE book_id = ?').run(bookId);
    db.prepare('DELETE FROM books WHERE id = ?').run(bookId);
    server.close();
  }
}

run().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
