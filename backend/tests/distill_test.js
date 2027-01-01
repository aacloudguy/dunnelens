'use strict';
/**
 * The distilled version (services/lens/distill.js; /api/smart-chapters/:id/distilled, /api/books/:id/distilled).
 * The model is played by a function; no sidecar.
 *
 * D1 numbering: sentences, items and tables; the reader's own text left out
 * D2 answers: facts with their sentences; without a valid number not kept; formulas whole
 * D3 one chapter: stored, the Lens Reading untouched, a changed text makes it stale, made again
 * D4 too long: code takes out what the model names; a story keeps its end; a wrong figure is asked for again or left out
 * D5 a book: progress, stop and go on, errors and unreadable answers keep what was made
 * D6 schema v13 from v12; deleting the chapter deletes it; 404 and 409
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

if (!process.env.DB_PATH) {
  console.error('Set DB_PATH to a test database.');
  process.exit(1);
}
const { getDatabase } = require('../db/database');
const bookRepository = require('../repositories/bookRepository');
const aiService = require('../services/ai/aiService');
const D = require('../services/lens/distill');
const app = require('../server');

const WORDS = 'the river carries grain and salt past the old harbor to every town along the coast before winter comes again';
const sentence = (i) => `Claim ${String.fromCharCode(65 + i)} says ${WORDS}.`;
const TEXT = Array.from({ length: 10 }, (_, i) => sentence(i)).join(' ');

async function run() {
  console.log('=== distill_test.js ===');
  const db = getDatabase();
  const now = new Date().toISOString();
  let n = 0;
  const made = [];
  const make = (chapters, contentType = 'textbook', source = 'Text.') => {
    n += 1;
    const id = `book-distill-${n}-${Date.now()}`;
    made.push(id);
    bookRepository.create({ id, title: 'Distill Test Book', author: 'Test', status: 'ready' });
    db.prepare('UPDATE books SET content_type = ? WHERE id = ?').run(contentType, id);
    db.prepare('INSERT INTO chapters (id, book_id, number, title, content, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?)').run(`${id}-c`, id, 'C', source, now, now);
    db.prepare(`INSERT INTO semantic_chunks (id, book_id, chapter_id, sequence, content_type, text_content, created_at, updated_at)
      VALUES (?, ?, ?, 0, 'paragraph', ?, ?, ?)`).run(`${id}-p`, id, `${id}-c`, source, now, now);
    chapters.forEach((blocks, i) => db.prepare(`INSERT INTO smart_chapters (id, book_id, sequence, title, status, content, metadata_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'Text.', ?, ?, ?)`).run(`${id}-s${i}`, id, i + 1, `S${i}`, blocks ? 'generated' : 'pending', JSON.stringify({ canonicalBlocks: blocks || [] }), now, now));
    return id;
  };
  const paragraph = (text = TEXT, id = 'b1') => [{ type: 'paragraph', id, text }];

  const smart = { status: 'generated', metadata: { canonicalBlocks: [
    { type: 'heading', id: 'h', level: 2, text: 'Rivers' },
    { type: 'paragraph', id: 'p', text: 'One is $a.b = 1$ here. Two follows.' },
    { type: 'paragraph', id: 'y', origin: 'yours', text: 'My own secret thought.' },
    { type: 'list', id: 'l', items: ['first item', { text: 'second item' }] },
    { type: 'table', id: 't', headers: ['A', 'B'], rows: [['1', '2']] },
  ] } };
  const num = D.numbered(smart);
  assert.deepEqual(num.list.map((s) => [s.block, s.k]), [['p', 0], ['p', 1], ['l', 0], ['l', 1], ['t', null]]);
  assert.ok(!num.text.includes('secret') && num.text.includes('- [S4] second item') && num.text.startsWith('## Rivers'));
  smart.metadata.canonicalBlocks[2].text = 'Changed.';
  assert.equal(D.numbered(smart).hash, num.hash, 'the reader’s own text does not make it stale');
  console.log('  ✓ D1 numbering');

  const facts = D.readFacts('Here it is:\n## Rivers [S1]\n- Rivers carry grain [S1, S3].\n- No source.\n- Beyond the end [S9]\n* The sum is $\\{b_7\\} = [1, 2]$ [S2-S4].\nKey terms:\n## Towns\n- Towns trade. [S5]', 5);
  assert.deepEqual(facts, [
    { topic: 'Rivers', text: 'Rivers carry grain.', from: [1, 3] },
    { topic: 'Rivers', text: 'The sum is $\\{b_7\\} = [1, 2]$.', from: [2, 3, 4] },
    { topic: 'Towns', text: 'Towns trade.', from: [5] },
  ]);
  console.log('  ✓ D2 answers');

  const GOOD = '## Rivers\n- The river carries grain. [S1]\n- Towns trade salt. [S2, S3]';
  let answer = () => GOOD;
  const prompts = [];
  const real = aiService.generateText;
  aiService.generateText = async (prompt) => { prompts.push(prompt); return { text: await answer(prompt), model: 'fake' }; };
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const call = async (p, method = 'GET') => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/${p}`, { method }); return [r.status, await r.json()]; };
  const until = async (p) => { for (let i = 0; i < 500; i += 1) { const [, s] = await call(p); if (!s.running) return s; await new Promise((r) => setTimeout(r, 10)); } throw new Error('still running'); };
  const setText = (id, text) => db.prepare('UPDATE smart_chapters SET metadata_json = ? WHERE id = ?').run(JSON.stringify({ canonicalBlocks: paragraph(text) }), id);
  try {
    const one = make([paragraph(), null, paragraph('Short.')]);
    const at = `smart-chapters/${one}-s0/distilled`;
    assert.deepEqual((await call(at))[1].state, 'none');
    const before = db.prepare('SELECT * FROM smart_chapters WHERE id = ?').get(`${one}-s0`);
    assert.equal((await call(at, 'POST'))[0], 202);
    let d = await until(at);
    assert.deepEqual([d.state, d.error, d.distilled.words, d.distilled.model], ['ready', null, 7, 'fake']);
    assert.deepEqual(d.distilled.items[1], { topic: 'Rivers', text: 'Towns trade salt.', from: [{ block: 'b1', k: 1 }, { block: 'b1', k: 2 }] });
    assert.deepEqual(db.prepare('SELECT * FROM smart_chapters WHERE id = ?').get(`${one}-s0`), before, 'the Lens Reading is untouched');
    setText(`${one}-s0`, `${TEXT} More.`);
    d = (await call(at))[1];
    assert.deepEqual([d.state, d.distilled.items.length], ['stale', 2], 'the old one stays readable');
    assert.deepEqual((({ ready, stale, left, short }) => ({ ready, stale, left, short }))((await call(`books/${one}/distilled`))[1]), { ready: 0, stale: 1, left: 1, short: 1 });
    await call(at, 'POST');
    assert.equal((await until(at)).state, 'ready');
    console.log('  ✓ D3 one chapter');

    // Every sentence retold: ten facts of 20 words. The model names 10 first, which ends the story.
    const all = Array.from({ length: 10 }, (_, i) => `- ${sentence(i)} [S${i + 1}]`).join('\n');
    answer = (p) => (/It is too long/.test(p) ? '10, 3, 3, 99, 4, 5, 6, 7, 8, 9' : all);
    const talk = '“We must leave the harbor tonight,” she said. “Then the river is our road,” he said. “Nobody will follow us there,” she said.';
    for (const [type, source, last] of [['textbook', 'Text.', false], ['novel', talk, true], ['novel', 'Text.', false]]) {
      const id = make([paragraph()], type, source);
      prompts.length = 0;
      await D.start(bookRepository.getById(id)).finished;
      const { distilled } = D.getDistilled(`${id}-s0`);
      assert.ok(distilled.words <= distilled.lens_words / 2, `${distilled.words} of ${distilled.lens_words}`);
      const kept = distilled.items.map((f) => f.from[0].k);
      assert.ok(kept.includes(0) && kept.includes(1) && !kept.includes(2));
      assert.equal(kept.includes(9), last);
      assert.equal(prompts[0].includes('How the chapter ends'), last);
    }
    answer = (p) => (/^Each fact below/.test(p) ? '1. The river carries grain.\n2. There are 9 towns.' : '- The river carries 40 tons. [S1]\n- There are 12 towns. [S2]\n- Salt matters. [S3]');
    const figures = make([paragraph()]);
    await D.start(bookRepository.getById(figures)).finished;
    assert.deepEqual(D.getDistilled(`${figures}-s0`).distilled.items.map((f) => f.text), ['The river carries grain.', 'Salt matters.']);
    console.log('  ✓ D4 too long, wrong figures');

    const many = make(Array.from({ length: 6 }, () => paragraph()));
    const book = bookRepository.getById(many);
    let calls = 0;
    answer = () => { calls += 1; if (calls === 2) throw new Error('The model is gone.'); return GOOD; };
    assert.equal((await call(`books/${many}/distilled`, 'POST'))[0], 202);
    let s = await until(`books/${many}/distilled`);
    assert.deepEqual([s.ready, s.left, s.error], [1, 5, 'The model is gone.']);
    assert.equal(D.getDistilled(`${many}-s1`).error, 'The model is gone.');
    answer = () => { D.stop(many); assert.equal(D.status(many).stopping, true); return GOOD; };
    await D.start(book).finished;
    s = D.status(many);
    assert.deepEqual([s.ready, s.left, s.error, s.running], [2, 4, null, false], 'the chapter that was going counts');
    // A chapter asked for during a run comes next, once.
    const order = [];
    answer = (p) => {
      order.push(/"(S\d)"/.exec(p)[1]);
      if (order.length === 1) { D.start(book, `${many}-s5`); D.start(book, `${many}-s5`); assert.equal(D.getDistilled(`${many}-s5`).running, true); assert.deepEqual([D.status(many).done, D.status(many).total], [0, 4]); }
      return order.at(-1) === 'S3' ? 'Sorry.' : GOOD;
    };
    await D.start(book).finished;
    s = D.status(many);
    assert.deepEqual([order, s.left, s.failed, s.error], [['S2', 'S5', 'S3', 'S3', 'S4'], 1, 1, null], 'an unreadable answer is asked for once more, then the run goes on');
    assert.match(D.getDistilled(`${many}-s3`).error, /could not be read/);
    answer = () => GOOD;
    await D.start(book).finished;
    assert.equal(D.start(book), null, 'nothing left');
    assert.equal((await call(`books/${many}/distilled`, 'POST'))[0], 200);
    assert.equal(D.status(many).ready, 6);
    const bad = make([paragraph(), paragraph(), paragraph()]);
    answer = () => 'Sorry.';
    await D.start(bookRepository.getById(bad)).finished;
    assert.deepEqual([D.status(bad).left, D.status(bad).failed], [3, 2]);
    assert.match(D.status(bad).error, /could not be read/);
    console.log('  ✓ D5 a book');

    db.prepare('DELETE FROM smart_chapters WHERE id = ?').run(`${many}-s0`);
    db.prepare('DELETE FROM books WHERE id = ?').run(one);
    assert.deepEqual(db.prepare('SELECT book_id, COUNT(*) AS n FROM distillations WHERE book_id IN (?, ?) GROUP BY book_id').all(many, one), [{ book_id: many, n: 5 }]);
    assert.equal((await call('books/no-such/distilled'))[0], 404);
    assert.equal((await call('smart-chapters/no-such/distilled'))[0], 404);
    const none = make([null, paragraph('Short.')]);
    assert.deepEqual([(await call(`smart-chapters/${none}-s0/distilled`, 'POST'))[0], (await call(`smart-chapters/${none}-s1/distilled`, 'POST'))[0]], [409, 409]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-distill-'));
    try {
      const file = path.join(dir, 'old.db');
      const open = (sql) => execFileSync(process.execPath, ['-e', `const db=require(${JSON.stringify(require.resolve('../db/database'))}).getDatabase();${sql}`], { env: { ...process.env, DB_PATH: file }, encoding: 'utf8' });
      open("db.exec('DROP TABLE distillations');db.pragma('user_version = 12')");
      const out = open("console.log('RESULT '+db.pragma('user_version',{simple:true})+' '+db.prepare('SELECT COUNT(*) AS n FROM distillations').get().n)");
      assert.match(out, /RESULT 1[3-9] 0/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    console.log('  ✓ D6 storage');
  } finally {
    aiService.generateText = real;
    server.close();
    // The suites share a database, and the evaluation (build4_14) reads the book with the most chapters.
    for (const id of made) db.prepare('DELETE FROM books WHERE id = ?').run(id);
  }
  console.log('distill_test: 6 passed');
}

run().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
