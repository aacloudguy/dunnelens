'use strict';
/**
 * A book's glossary (services/lens/glossary.js; GET /api/books/:id/glossary). No model, no sidecar.
 *
 * G1 full names: first letters, joining words, offices, lower case, capitals, either order
 * G2 what is not an abbreviation of the words beside it
 * G3 only those used more than four times, counted over the whole book, plurals included
 * G4 two meanings are both kept; one meaning written two ways is one
 * G5 the endpoint: book order decides the link, later passages are counted, 404 for no book;
 *    the names given to the model are those the chapter uses
 */
const assert = require('node:assert/strict');
const http = require('node:http');

if (!process.env.DB_PATH) {
  console.error('Set DB_PATH to a test database.');
  process.exit(1);
}
const { getDatabase } = require('../db/database');
const bookRepository = require('../repositories/bookRepository');
const { findAbbreviations, longForm, forPrompt } = require('../services/lens/glossary');
const app = require('../server');

const find = (texts, opts) => findAbbreviations([].concat(texts).map((text, i) => ({ id: `p${i}`, text })), opts);
const names = (text) => Object.fromEntries(find(text, { over: 0 }).map((e) => [e.abbr, e.meanings.map((m) => m.name)]));

async function run() {
  console.log('=== glossary_test.js ===');

  assert.equal(longForm('christened the Visual Word Form Area ', 'VWFA'), 'Visual Word Form Area');
  assert.equal(longForm('led by the Office of Personnel Management ', 'OPM'), 'Office of Personnel Management');
  assert.equal(longForm('work with the Office of Nuclear Energy ', 'NE'), 'Office of Nuclear Energy');
  assert.equal(longForm('The temporomandibular joint ', 'TMJ'), 'temporomandibular joint');
  assert.equal(longForm('during Rapid Eye Movement Sleep ', 'REM'), 'Rapid Eye Movement Sleep');
  assert.equal(longForm('sold free on board ', 'FOB'), 'free on board');
  assert.equal(longForm('OFFICE OF AIR AND RADIATION ', 'OAR'), 'Office of Air and Radiation');
  assert.deepEqual(names('Areas like the VWFA (Visual Word Form Area) and **Mean Squared Error (MSE)**.'), {
    MSE: ['Mean Squared Error'], VWFA: ['Visual Word Form Area'],
  });
  console.log('  ✓ G1 full names');

  assert.deepEqual(names('A clade (IV-C) and the Heritage group (Foundation), in Greece (Chinese), a cat (*Felis catus*).'), {});
  assert.deepEqual(names('Students who then reread the same long passage four times (SSSS) did worse.'), {});
  assert.deepEqual(names('It ended. Visual (VWFA) things.'), {});
  console.log('  ✓ G2 not abbreviations');

  const defined = 'The Object Identifier (OID) is used.';
  assert.deepEqual(find([defined, 'An OID, the OID and an OID.']), [], 'four uses are not enough');
  const five = find([defined, 'An OID, the OID.', '[Section: OID]\n\nMany OIDs, one OID.']);
  assert.deepEqual(five, [{ abbr: 'OID', uses: 5, meanings: [{ name: 'Object Identifier', chunkId: 'p0' }] }]);
  console.log('  ✓ G3 more than four times');

  assert.deepEqual(names('The National Security Advisor (NSA) and the National Security Agency (NSA).').NSA,
    ['National Security Advisor', 'National Security Agency']);
  assert.deepEqual(names('A grapheme-to-phoneme correspondence (GPC), or grapheme-phoneme correspondence (GPC).').GPC,
    ['grapheme-to-phoneme correspondence']);
  assert.deepEqual(names('Nuclear Energy (NE), then the Office of Nuclear Energy (NE).').NE, ['Office of Nuclear Energy']);
  console.log('  ✓ G4 meanings');

  const db = getDatabase();
  const now = new Date().toISOString();
  const bookId = `book-gloss-${Date.now()}`;
  bookRepository.create({ id: bookId, title: 'Glossary Test Book', author: 'Test', status: 'ready' });
  const chapter = (n) => db.prepare('INSERT INTO chapters (id, book_id, number, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(`${bookId}-c${n}`, bookId, n, `C${n}`, 'Text.', now, now);
  const passage = (n, text, at = now) => db.prepare(`INSERT INTO semantic_chunks (id, book_id, chapter_id, sequence, content_type, text_content, created_at, updated_at)
    VALUES (?, ?, ?, 0, 'paragraph', ?, ?, ?)`).run(`${bookId}-p${n}`, bookId, `${bookId}-c${n}`, text, at, at);
  [1, 2, 3].forEach(chapter);
  passage(2, 'The visual word form area (VWFA) again: VWFA.');
  passage(1, 'The Visual Word Form Area (VWFA) comes first.');
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const get = (id) => fetch(`http://127.0.0.1:${server.address().port}/api/books/${id}/glossary`);
    assert.deepEqual(await (await get(bookId)).json(), { available: true, entries: [] }, 'three uses');
    passage(3, 'VWFA and VWFA.', new Date(Date.now() + 1000).toISOString());
    assert.deepEqual((await (await get(bookId)).json()).entries,
      [{ abbr: 'VWFA', uses: 5, meanings: [{ name: 'Visual Word Form Area', chunkId: `${bookId}-p1` }] }]);
    // For the writing prompt: named when the chapter uses it, wherever the book explains it.
    const inPrompt = (text) => forPrompt(bookId, [{ id: 'x', textContent: text }]);
    assert.match(inPrompt('Damage to the VWFA stops reading.'), /^ABBREVIATIONS[^\n]*\n- VWFA: Visual Word Form Area$/);
    assert.equal(inPrompt('Damage to the cortex.'), '');
    assert.equal(forPrompt(null, [{ id: 'x', textContent: 'VWFA' }]), '');
    assert.equal((await get('no-such-book')).status, 404);
  } finally {
    server.close();
  }
  console.log('  ✓ G5 endpoint');
  console.log('glossary_test: 5 passed');
}

run().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
