'use strict';
/**
 * A book's list of names (services/lens/nameIndex.js; GET /api/books/:id/names). No model, no sidecar.
 *
 * N1 one person written several ways is one entry
 * N2 two people stay two, and a last name that could be either's stays by itself
 * N3 organizations: abbreviations, "U.S.", kinds that disagree
 * N4 what is said: the clearest first, each once, no scraps; a name without any is still listed
 * N5 offices are not people
 * N6 the endpoint: chapters in book order, only passages that exist, fresh after a change, 404
 */
const assert = require('node:assert/strict');
const http = require('node:http');

if (!process.env.DB_PATH) {
  console.error('Set DB_PATH to a test database.');
  process.exit(1);
}
const { getDatabase } = require('../db/database');
const bookRepository = require('../repositories/bookRepository');
const { mergeNames } = require('../services/lens/nameIndex');
const app = require('../server');

const told = (kind, rows) => rows.map(([name, role], i) => ({ kind, name, role, chunkId: `p${i}` }));
const people = (rows, book) => mergeNames(told('person', rows), book);
const list = (entries) => entries.map((e) => e.name);
const roles = (entries, name) => entries.find((e) => e.name === name).says.map((s) => s.role);

async function run() {
  console.log('=== name_index_test.js ===');

  assert.deepEqual(list(people([['Reagan', 'President'], ['Ronald Reagan', 'President']])), ['Ronald Reagan']);
  assert.deepEqual(list(people([['Dr. Mei Chen', 'chief botanist'], ['Botanist Dr. Mei Chen', 'team leader'], ['MEI CHEN', 'chief botanist']])), ['Mei Chen']);
  assert.deepEqual(list(people([['Dustin Reyes', 'editor'], ['Dustin J. Reyes', 'editor']])), ['Dustin J. Reyes']);
  assert.deepEqual(list(people([['Harbor Research Institute Kent Lowe', 'president of the institute'], ['Kent Lowe', 'economist']])), ['Kent Lowe']);
  assert.deepEqual(list(people([['Paul van den Berg', 'psychologist'], ['van den Berg', 'psychologist'], ['Hans A. von Holt', 'editor'], ['Hans von Holt', 'editor']])),
    ['Hans A. von Holt', 'Paul van den Berg']);
  assert.deepEqual(list(people([['Elena', 'pilot'], ['Elena Rostova', 'pilot']])), ['Elena Rostova'], 'a first name in a story');
  assert.deepEqual(people([['Reagan', 'President'], ['Ronald Reagan', 'President']])[0].also, ['Reagan'], 'found by the other spelling');
  console.log('  ✓ N1 one person');

  assert.deepEqual(list(people([['George W. Bush', 'President'], ['George H.W. Bush', 'President'], ['George Bush', 'President']])),
    ['George Bush', 'George H.W. Bush', 'George W. Bush']);
  assert.deepEqual(list(people([['Jerry Smith', 'Judge'], ['Bradley Smith', 'lawyer'], ['Smith', 'wrote the report']])), ['Bradley Smith', 'Jerry Smith', 'Smith']);
  // The list knows one Friedman; the text has another.
  const other = { texts: ['Aharon Friedman was counsel. Later Milton Friedman proposed the rule.'] };
  assert.deepEqual(list(people([['Aharon Friedman', 'counsel'], ['Friedman', 'proposed the K-Percent Rule']], other)), ['Aharon Friedman', 'Friedman']);
  const same = { texts: ['Former Reyes aides said so. President Reyes and former aides met. Omar Reyes agreed.'] };
  assert.deepEqual(list(people([['Omar Reyes', 'President'], ['Reyes', 'President']], same)), ['Omar Reyes'], '"Former" is not a given name');
  assert.deepEqual(list(people([['Biden', 'President'], ['Joe Biden', 'President'], ['Hunter Biden', 'son of the President']])), ['Hunter Biden', 'Joe Biden'], 'the same post decides');
  assert.deepEqual(list(mergeNames([...told('person', [['Washington', 'President']]), ...told('place', [['Washington', 'seat of the government']])])), ['Washington', 'Washington']);
  console.log('  ✓ N2 two people');

  const org = (rows, book) => mergeNames(told('organization', rows), book);
  assert.deepEqual(list(org([['OPM', 'personnel agency'], ['Office of Personnel Management (OPM)', 'personnel agency'], ['the Office of Personnel Management', 'personnel agency']])),
    ['Office of Personnel Management (OPM)']);
  const glossary = [{ abbr: 'NEC', meanings: [{ name: 'National Economic Council' }] }, { abbr: 'NSA', meanings: [{ name: 'National Security Agency' }, { name: 'National Security Advisor' }] }];
  assert.deepEqual(list(org([['NEC', 'policy council'], ['NSA', 'intelligence agency']], { glossary })), ['National Economic Council (NEC)', 'NSA'], 'two meanings: left as it is');
  assert.deepEqual(list(org([['U.S. Air Force', 'branch of the military'], ['Air Force', 'branch of the military']])), ['Air Force']);
  assert.deepEqual(list(org([['U.S. Air Force', 'branch of the military']])), ['U.S. Air Force']);
  const mixed = mergeNames([...told('organization', [['Russia', 'authoritarian regime'], ['Russia', 'rival']]), ...told('place', [['Russia', 'Arctic nation']])]);
  assert.deepEqual(mixed.map((e) => [e.name, e.kind]), [['Russia', 'place']]);
  assert.deepEqual(list(mergeNames(told('law', [['Communications Act of', 'law on radio']]))), ['Communications Act'], 'its year was lost');
  console.log('  ✓ N3 organizations');

  const chen = people([['Mei Chen', 'found the error'], ['Mei Chen', 'specialist'], ['Mei Chen', 'narrowing her eyes at the monitor'], ['Mei Chen', 'the Commander'],
    ['Mei Chen', 'Commander'], ['Mei Chen', 'systems specialist'], ['Mei Chen', 'face Commander'], ['Mei Chen', 'Chen']]);
  assert.deepEqual(roles(chen, 'Mei Chen'), ['Commander', 'systems specialist', 'found the error']);
  assert.equal(chen[0].says[0].chunkId, 'p3', 'the first passage that says it');
  const kept = [['Ann Lee', 'Under Secretary for Technology'], ['Bo Ek', 'at Utrecht University'], ['Cy Dunn', 'Wyoming Representative'], ['Di Fox', 'acting director of the clinic'], ['Ed Gray', 'socialist Senator']];
  for (const [name, role] of kept) assert.deepEqual(roles(people([[name, role]]), name), [role]);
  const none = people([['Ann Lee', 'and colleagues'], ['Bo Ek', 'across South Australia'], ['Cy Dunn', 'Under President'], ['Di Fox', 'bureaucrats like'], ['Ed Gray', 'Fox unbuckled her harness']]);
  assert.deepEqual(none.map((e) => [e.name, e.says.length, e.chunkId]), [['Ann Lee', 0, 'p0'], ['Bo Ek', 0, 'p1'], ['Cy Dunn', 0, 'p2'], ['Di Fox', 0, 'p3'], ['Ed Gray', 0, 'p4']]);
  const office = org([['Office of Acquisitions (OA)', 'office of acquisitions'], ['Office of Acquisitions (OA)', 'eliminate its regional staff'], ['Office of Acquisitions (OA)', 'buys supplies'], ['Office of Acquisitions (OA)', 'office that buys supplies']]);
  assert.deepEqual(office[0].says.map((s) => s.role), ['office that buys supplies', 'buys supplies'], 'what it is before what it does');
  assert.equal(people(['pilot', 'author', 'poet', 'editor', 'teacher'].map((r) => ['Mei Chen', r]))[0].says.length, 4);
  console.log('  ✓ N4 what is said');

  const posts = ['Financial Officer (CFO)', 'Deputy Commissioner for Operations', 'Secretary of Energy', 'Assistant Secretaries', 'NEC Director', 'Attorney General', 'Principal DAS', 'Compliance Auditor for the Harbor Trust'];
  assert.deepEqual(people(posts.map((n) => [n, 'heads the office'])), []);
  assert.deepEqual(list(people([['Henry Roe III', 'editor'], ['S. C. Pan', 'editor'], ['NIH Director Francis Cole', 'geneticist'], ['Stewart Hall-who', 'editor'], ['Reis et al. (2010, Science)', 'editor']])),
    ['Francis Cole', 'Henry Roe III', 'Reis', 'S. C. Pan', 'Stewart Hall']);
  console.log('  ✓ N5 offices');

  const db = getDatabase();
  const now = new Date().toISOString();
  const bookId = `book-names-${Date.now()}`;
  bookRepository.create({ id: bookId, title: 'Names Test Book', author: 'Test', status: 'ready' });
  db.prepare('INSERT INTO chapters (id, book_id, number, title, content, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?)').run(`${bookId}-c`, bookId, 'C', 'Text.', now, now);
  for (const n of [1, 2]) {
    db.prepare(`INSERT INTO semantic_chunks (id, book_id, chapter_id, sequence, content_type, text_content, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'paragraph', ?, ?, ?)`).run(`${bookId}-p${n}`, bookId, `${bookId}-c`, n, 'Mei Chen, director of the clinic, spoke.', now, now);
  }
  const chapter = (n, names, at = now) => db.prepare(`INSERT INTO smart_chapters (id, book_id, sequence, title, status, content, metadata_json, created_at, updated_at)
    VALUES (?, ?, ?, 'S', 'generated', 'Text.', ?, ?, ?)`).run(`${bookId}-s${n}`, bookId, n, JSON.stringify(names ? { names } : {}), at, at);
  const at = (name, role, p) => ({ name, kind: 'person', role, quote: '', chunkId: `${bookId}-p${p}` });
  chapter(2, [at('Chen', 'director of the clinic', 2)]);
  chapter(3, null);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const get = async (id) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/books/${id}/names`); return [r.status, await r.json()]; };
    assert.deepEqual(await get(bookId), [200, { available: true, entries: [{ name: 'Chen', kind: 'person', also: [], says: [{ role: 'director of the clinic', chunkId: `${bookId}-p2` }], chunkId: `${bookId}-p2` }] }]);
    chapter(1, [at('Mei Chen', 'director of the clinic', 1), at('Omar Reyes', 'editor', 9)], new Date(Date.now() + 1000).toISOString());
    const [, { entries }] = await get(bookId);
    assert.deepEqual(entries.map((e) => [e.name, e.says[0].chunkId]), [['Mei Chen', `${bookId}-p1`]], 'the first chapter first; a passage that is gone is left out');
    assert.equal((await get('no-such-book'))[0], 404);
  } finally {
    server.close();
    // The suites share a database, and the evaluation (build4_14) reads the book with the most chapters.
    db.prepare('DELETE FROM books WHERE id = ?').run(bookId);
  }
  console.log('  ✓ N6 endpoint');
  console.log('name_index_test: 6 passed');
}

run().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
