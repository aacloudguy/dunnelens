'use strict';
/**
 * Names a book only mentions (services/lens/nameMentions.js; /api/books/:id/names/collect).
 * The model is played by a function; no sidecar.
 *
 * M1 phrases: names kept whole, joined ones apart, titles off, described ones left out, found beside a note number
 * M2 answers: only for the phrase that was asked, only known kinds, the kind a name itself says
 * M3 a run: stored, listed as only mentioned, nothing asked twice
 * M4 described wins over mentioned; a first or last name joins its person
 * M5 stop, errors and unreadable answers keep what was answered; the rest can be collected
 * M6 schema v12; deleting the book deletes its names; 404
 */
const assert = require('node:assert/strict');
const http = require('node:http');

if (!process.env.DB_PATH) {
  console.error('Set DB_PATH to a test database.');
  process.exit(1);
}
const { getDatabase } = require('../db/database');
const bookRepository = require('../repositories/bookRepository');
const aiService = require('../services/ai/aiService');
const M = require('../services/lens/nameMentions');
const { mergeNames } = require('../services/lens/nameIndex');
const app = require('../server');

const phrases = async (text, described) => (await M.phrasesIn([[{ id: 'p1', textContent: text, section_heading: null }]], described)).map((p) => p.name);

async function run() {
  console.log('=== name_mentions_test.js ===');

  const has = async (text, ...names) => { const got = await phrases(text); for (const n of names) assert.ok(got.includes(n), `${n} in ${got.join(' ; ')}`); return got; };
  const china = await has('Trade with the People’s Republic of China grew, and the Kurdistan Workers’ Party was named too.', 'People’s Republic of China', 'Kurdistan Workers’ Party');
  assert.ok(!china.includes('Republic of China'));
  await has('It changed the Ryan White HIV/AIDS Program and the Individuals with Disabilities Education Act last year.', 'Ryan White HIV/AIDS Program', 'Individuals with Disabilities Education Act');
  await has('The storm reached the National Hurricane Center and National Weather Service that night.', 'National Hurricane Center', 'National Weather Service');
  await has('He led the Department of Health and Human Services for years.', 'Department of Health and Human Services');
  await has('They asked the Office of Marine Operations and NOAA Corps for ships.', 'Office of Marine Operations', 'NOAA Corps');
  await has('In time the Congress should reform the Natural Gas Act⁸ to expand exports.', 'Natural Gas Act');
  const members = await has('The members were:\n\nHarbor Leadership Institute\nIndependent Women’s Forum\n\nInstitute for the American Worker\nPacific Research Institute\n', 'Independent Women’s Forum', 'Institute for the American Worker', 'Pacific Research Institute');
  assert.ok(!members.some((n) => /Forum Institute/.test(n)));
  await has('They work at the University of Cambridge and Waltham Centre for Pet Nutrition met Anthropologist Melinda Reyes.', 'University of Cambridge', 'Waltham Centre for Pet Nutrition', 'Melinda Reyes');
  await has('They saw that Byte\u00ADDance knew it.', 'ByteDance');
  assert.deepEqual((await phrases('In that year President Omar Reyes met Senator Ruth Adler there.')), ['Omar Reyes', 'Ruth Adler']);
  assert.deepEqual((await phrases('In that year Congressman Omar Reyes met President-elect Ruth Adler there.')), ['Omar Reyes', 'Ruth Adler']);
  const described = [{ name: 'Omar Reyes', kind: 'person', also: [] }, { name: 'Office of Personnel Management (OPM)', kind: 'organization', also: [] }];
  assert.deepEqual(await phrases('In that year Reyes and the OPM wrote to the Office of Personnel Management about Lisbon again.', described), ['Lisbon']);
  const [one] = await M.phrasesIn([[{ id: 'p1', textContent: 'The ship left for Lisbon at night.', section_heading: null }]]);
  assert.deepEqual([one.chunkId, one.says], ['p1', ['The ship left for Lisbon at night.']]);
  console.log('  ✓ M1 phrases');

  const list = ['Lisbon', 'Merit Pay', 'Harbor University', 'Clean Rivers Act', 'Harbor Program Report'].map((name) => ({ key: name.toLowerCase(), name }));
  const read = M.readAnswer('1 | Lisbon | place\n2 | Merit Pay | NO\n3 | Harbor University | place\n4 | Clean Rivers Act | work\n5 | Harbor Program Report | work\n6 | Paris | place\nnonsense', list);
  assert.deepEqual([...read.values()], ['place', 'no', 'organization', 'law', 'work']);
  assert.equal(M.readAnswer('7 | Merit Pay | no', list).get('merit pay'), 'no', 'the model numbered them its own way');
  assert.equal(M.readAnswer('1 | Paris | place\n2 | Merit Pay | theory', list).size, 0, 'another phrase, an unknown kind');
  console.log('  ✓ M2 answers');

  const db = getDatabase();
  assert.ok(db.pragma('user_version', { simple: true }) >= 12);
  const now = new Date().toISOString();
  const made = [];
  const make = (tag, texts, names = []) => {
    const id = `book-mentions-${tag}-${Date.now()}`;
    made.push(id);
    bookRepository.create({ id, title: 'Mentions Test Book', author: 'Test', status: 'ready' });
    db.prepare('INSERT INTO chapters (id, book_id, number, title, content, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?)').run(`${id}-c`, id, 'C', 'Text.', now, now);
    texts.forEach((text, i) => db.prepare(`INSERT INTO semantic_chunks (id, book_id, chapter_id, sequence, content_type, text_content, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'paragraph', ?, ?, ?)`).run(`${id}-p${i}`, id, `${id}-c`, i, text, now, now));
    db.prepare(`INSERT INTO smart_chapters (id, book_id, sequence, title, status, content, planned_source_section_ids, metadata_json, created_at, updated_at)
      VALUES (?, ?, 1, 'S', 'generated', 'Text.', ?, ?, ?, ?)`).run(`${id}-s`, id, JSON.stringify(texts.map((_, i) => `${id}-p${i}`)), JSON.stringify({ names: names.map((n) => ({ ...n, quote: '', chunkId: `${id}-p0` })) }), now, now);
    return id;
  };
  const KIND = { Lisbon: 'place', Porto: 'place', 'Mei Chen': 'person', 'Harbor University': 'place' };
  const asked = [];
  let answer = (names) => names.map((n, i) => `${i + 1} | ${n} | ${KIND[n] || 'no'}`).join('\n');
  const real = aiService.generateText;
  aiService.generateText = async (prompt) => {
    const names = [...prompt.split('\nPHRASES\n')[1].matchAll(/^\d+\. (.*)$/gm)].map((m) => m[1]);
    asked.push(names);
    return { text: await answer(names) };
  };
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const call = async (path, method = 'GET') => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/books/${path}`, { method }); return [r.status, await r.json()]; };
  const until = async (id) => { for (let i = 0; i < 500; i += 1) { const [, s] = await call(`${id}/names/collect`); if (!s.running) return s; await new Promise((r) => setTimeout(r, 10)); } throw new Error('still running'); };
  try {
    const id = make('a', ['Mei Chen, director of the clinic, sailed from Lisbon to Porto with the Merit Pay papers of Harbor University.', 'Then the ship left Lisbon again.'],
      [{ name: 'Mei Chen', kind: 'person', role: 'director of the clinic' }]);
    let [, s] = await call(`${id}/names/collect`);
    assert.deepEqual([s.running, s.left, s.collected], [false, 4, false]);
    let code; [code] = await call(`${id}/names/collect`, 'POST');
    assert.equal(code, 202);
    s = await until(id);
    assert.deepEqual([s.left, s.collected, s.error], [0, true, null]);
    const [, { entries }] = await call(`${id}/names`);
    assert.deepEqual(entries.map((e) => [e.name, e.kind, e.says.length, e.mentioned]), [['Harbor University', 'organization', 0, true], ['Lisbon', 'place', 0, true], ['Mei Chen', 'person', 1, undefined], ['Porto', 'place', 0, true]]);
    assert.equal(entries[1].chunkId, `${id}-p0`);
    const calls = asked.length;
    [code] = await call(`${id}/names/collect`, 'POST');
    assert.deepEqual([code, asked.length], [200, calls], 'nothing is asked twice');
    console.log('  ✓ M3 a run');

    const merged = mergeNames([{ name: 'Mara Lin', kind: 'person', role: 'pilot', chunkId: 'p5' }, { name: 'Mara', kind: 'person', role: '', chunkId: 'p1', mentioned: true },
      { name: 'Kestrel', kind: 'organization', role: 'station of the company', chunkId: 'p6' }, { name: 'Kestrel', kind: 'place', role: '', chunkId: 'p2', mentioned: true }, { name: 'Kestrel', kind: 'place', role: '', chunkId: 'p3', mentioned: true }]);
    assert.deepEqual(merged.map((e) => [e.name, e.kind, e.chunkId, e.mentioned]), [['Kestrel', 'organization', 'p6', undefined], ['Mara Lin', 'person', 'p5', undefined]]);
    console.log('  ✓ M4 described wins');

    const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
    const town = (i) => `${letters[i % 26]}${'aeiou'[Math.floor(i / 26)]}rnholm`;
    const many = make('b', Array.from({ length: 100 }, (_, i) => `The ship then sailed to ${town(i)} at night.`));
    assert.equal((await M.status(many)).left, 100);
    let n = 0;
    answer = (names) => { n += 1; if (n === 2) throw new Error('The model is gone.'); return names.map((x, i) => `${i + 1} | ${x} | place`).join('\n'); };
    await (await M.start(bookRepository.getById(many))).finished;
    s = await M.status(many);
    assert.deepEqual([s.left, s.error], [60, 'The model is gone.']);
    answer = () => 'Sorry.';
    await (await M.start(bookRepository.getById(many))).finished;
    s = await M.status(many);
    assert.equal(s.left, 60);
    assert.match(s.error, /could not be read/);
    answer = async (names) => { M.stop(many); assert.equal((await M.status(many)).stopping, true); return names.map((x, i) => `${i + 1} | ${x} | place`).join('\n'); };
    await (await M.start(bookRepository.getById(many))).finished;
    s = await M.status(many);
    assert.deepEqual([s.left, s.error, s.running], [20, null, false], 'the call that was going counts');
    // A line that is missing is asked for once more.
    answer = (names) => names.slice(names.length > 1 ? 1 : 0).map((x) => `${names.indexOf(x) + 1} | ${x} | place`).join('\n');
    asked.length = 0;
    await (await M.start(bookRepository.getById(many))).finished;
    assert.deepEqual([asked.map((a) => a.length), (await M.status(many)).left], [[20, 1], 0]);
    // One long answer that cannot be read does not end the run; small pieces are.
    const spoilt = make('c', Array.from({ length: 50 }, (_, i) => `The ship then sailed to ${town(i)} at night.`));
    answer = (names) => (names.length === 40 ? 'Sorry.' : names.slice(0, names.length === 10 ? 9 : 10).map((x, i) => `${i + 1} | ${x} | place`).join('\n'));
    await (await M.start(bookRepository.getById(spoilt))).finished;
    s = await M.status(spoilt);
    assert.deepEqual([s.left, s.error], [0, null]);
    assert.equal(M.answered(spoilt).filter((a) => a.kind === 'no').length, 4, 'never answered: not a name');
    assert.equal((await call(`${many}/names`))[1].entries.length, 100);
    console.log('  ✓ M5 stop and errors');

    db.prepare('DELETE FROM books WHERE id = ?').run(many);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM name_mentions WHERE book_id = ?').get(many).n, 0);
    assert.equal((await call('no-such-book/names/collect'))[0], 404);
    console.log('  ✓ M6 storage');
  } finally {
    aiService.generateText = real;
    server.close();
    // The suites share a database, and the evaluation (build4_14) reads the book with the most chapters.
    for (const id of made) db.prepare('DELETE FROM books WHERE id = ?').run(id);
  }
  console.log('name_mentions_test: 6 passed');
}

run().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
