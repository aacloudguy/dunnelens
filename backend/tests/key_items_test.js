'use strict';
/**
 * "Key terms and figures" under a Lens chapter (services/lens/keyItemList.js;
 * GET /api/smart-chapters/:id/key-items). No model, no sidecar.
 *
 * K1 terms and figures in the original's sentence; found or not by words and numbers
 * K2 not listed: row names of a table, stressed words, headings that come back, one figure twice
 * K3 the quote is a whole sentence: links, "et al.", a line the PDF broke, list marks
 * K4 the endpoint: book order, the chapter as edited, an unwritten chapter, 404
 */
const assert = require('node:assert/strict');
const http = require('node:http');

if (!process.env.DB_PATH) {
  console.error('Set DB_PATH to a test database.');
  process.exit(1);
}
const { getDatabase } = require('../db/database');
const { listKeyItems } = require('../services/lens/keyItemList');
const app = require('../server');

const list = (texts, written = '') => listKeyItems([].concat(texts).map((text, i) => ({ id: `p${i}`, text })), written);
const names = (items) => items.map((i) => i.text);

async function run() {
  console.log('=== key_items_test.js ===');

  const one = list('The **fovea** covers **2 degrees** of the visual field. The **parafovea** lies around it.', 'The fovea is small.');
  assert.deepEqual(one.terms.map((t) => [t.text, t.found]), [['fovea', true], ['parafovea', false]]);
  assert.deepEqual(one.figures, [{ text: '2 degrees', chunkId: 'p0', quote: 'The **fovea** covers **2 degrees** of the visual field.', found: false }]);
  console.log('  PASS K1 found and not found');

  const table = '| Measure | Adults | Children |\n|---|---|---|\n| **Regression Rate** | low | high |\n| **Return Sweep** | long | short |';
  assert.deepEqual(names(list([table, 'A **return sweep** moves the eyes to the next line.']).terms).map((t) => t.toLowerCase()), ['return sweep']);
  assert.equal(list([table, 'A return sweep moves the eyes to the next line.']).terms[0].quote, 'A return sweep moves the eyes to the next line.');
  assert.deepEqual(names(list('| Term | Meaning |\n|---|---|\n| **Fovea** | the centre of the retina |').terms), ['Fovea']);
  assert.deepEqual(names(list('It does **not** move. The **saccade** does.').terms), ['saccade']);
  assert.deepEqual(names(list(['**Worked Solution:** Take the mean.', '**Worked Solution:** Take the sum.']).terms), []);
  assert.deepEqual(names(list(['A fixation lasts **225 to 250 milliseconds**.', 'Fixations of 225–250 ms are usual.']).figures), ['225 to 250 milliseconds']);
  console.log('  PASS K2 what is left out of the list');

  const quote = (texts) => list(texts).terms[0].quote;
  assert.equal(quote('It rained. [Hu et al. (2014)](https://example.org/a_(b)) reported **millet** in bones. It was dry.'),
    'Hu et al. (2014) reported **millet** in bones.');
  assert.equal(quote('It ended. The office that keeps the records\nof every **docket** is small.'), 'The office that keeps the records of every **docket** is small.');
  assert.equal(quote('of every **docket** is small.'), '… of every **docket** is small.');
  assert.equal(quote('• The **docket** is small.'), 'The **docket** is small.');
  assert.equal(quote('l The **docket** is small.'), 'The **docket** is small.');
  console.log('  PASS K3 whole sentences');

  const db = getDatabase();
  const now = new Date().toISOString();
  const run = `key-${Date.now()}`;
  const id = (name) => `${run}-${name}`;
  const insert = (table, row) => db.prepare(
    `INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map((k) => `@${k}`).join(', ')})`,
  ).run(row);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const get = (chapter) => fetch(`http://127.0.0.1:${server.address().port}/api/smart-chapters/${id(chapter)}/key-items`);
  try {
    insert('books', { id: id('book'), title: 'Key items', author: 'Tester', description: '', content_type: 'novel', status: 'ready', created_at: now, updated_at: now });
    for (const [name, number, text] of [['one', 1, 'The **fovea** is small.'], ['two', 2, 'The **parafovea** is wide.']]) {
      insert('chapters', { id: id(name), book_id: id('book'), number, title: name, content: text, created_at: now, updated_at: now });
      insert('semantic_chunks', { id: id(`k-${name}`), book_id: id('book'), chapter_id: id(name), sequence: number, content_type: 'paragraph', text_content: text, canonical_json: '{}', created_at: now, updated_at: now });
    }
    const lens = (name, sequence, content) => insert('smart_chapters', {
      id: id(name), book_id: id('book'), sequence, title: name, status: content ? 'generated' : 'pending', content,
      planned_source_section_ids: JSON.stringify([id('k-two'), id('k-one'), id('gone')]), metadata_json: '{}', created_at: now, updated_at: now,
    });
    lens('lens', 1, 'About the fovea.');
    lens('empty', 2, '');
    const terms = async () => (await (await get('lens')).json()).terms.map((t) => [t.text, t.chunkId, t.found]);
    assert.deepEqual(await terms(), [['fovea', id('k-one'), true], ['parafovea', id('k-two'), false]]);
    db.prepare('UPDATE smart_chapters SET content = ? WHERE id = ?').run('About the fovea and the parafovea.', id('lens'));
    assert.equal((await terms())[1][2], true);
    assert.deepEqual(await (await get('empty')).json(), { available: true, terms: [], figures: [] });
    assert.equal((await get('nothing')).status, 404);
  } finally {
    server.close();
    db.prepare('DELETE FROM books WHERE id = ?').run(id('book'));
  }
  console.log('  PASS K4 endpoint');
  console.log('key_items_test: 4 passed');
}

run().then(() => process.exit(0), (err) => {
  console.error(err);
  process.exit(1);
});
