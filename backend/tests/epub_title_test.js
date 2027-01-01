'use strict';
/**
 * An imported e-book is called by the title it states, not by its file's name: Project Gutenberg's
 * files are named "pg43-images-3.epub". A title given with the import still wins, and so do the
 * fixed titles of the sample books.
 *
 * Indexing and the model steps are stubbed: no sidecar, model or network is needed.
 */
const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const AdmZip = require('adm-zip');
const { getDatabase } = require('../db/database');
require('../server');
const bookService = require('../services/bookService');
const bookRepository = require('../repositories/bookRepository');
const importQueueService = require('../services/ingestion/importQueueService');
const importQueueRepository = require('../repositories/importQueueRepository');

require('../services/semantic/semanticLifecycle').indexBook = async (id) => {
  getDatabase().prepare("UPDATE books SET semantic_status = 'indexed' WHERE id = ?").run(id);
  return {};
};
require('../services/semantic/semanticLifecycle').indexChapters = async () => ({});
require('../services/ai/bookClassifier').classifyBook = async () => ({});
require('../services/ai/intelligentSummarizer').generateSynopsis = async () => ({});
require('../services/semantic/provenanceResolver').triggerVerificationForBook = async () => ({ verifiedCount: 0 });
require('../services/synthesis/editorialService').generateSingleBookOutline = async () => ({ chapters: [] });

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const books = [];
const tasks = [];
let n = 0;

/** A small e-book; `title` null leaves the title out. Every one has other words, so none is a duplicate. */
function epub(title) {
  const zip = new AdmZip();
  const add = (name, text) => zip.addFile(name, Buffer.from(text, 'utf8'));
  add('META-INF/container.xml', '<container><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>');
  add('c.opf', `<package><metadata>${title === null ? '' : `<dc:title>${title}</dc:title>`}<dc:creator>A. Writer</dc:creator></metadata>
    <manifest><item id="p" href="p.xhtml"/></manifest><spine><itemref idref="p"/></spine></package>`);
  add('p.xhtml', `<html><body><h2>One</h2><p>${`The harbour master of ${stamp} ${n += 1} wrote down every ship. `.repeat(20)}</p></body></html>`);
  return zip.toBuffer();
}

async function imported(originalname, buffer, metadata = {}) {
  const { id } = await importQueueService.enqueueFile({ file: { buffer, originalname }, metadata });
  tasks.push(id);
  const t0 = Date.now();
  for (;;) {
    const task = importQueueRepository.getById(id);
    if (task.book_id && !books.includes(task.book_id)) books.push(task.book_id);
    if (['completed', 'failed', 'cancelled'].includes(task.status) && importQueueService.isProcessingCount === 0) {
      assert.equal(task.status, 'completed', task.error || '');
      return { task, book: bookRepository.getById(task.book_id) };
    }
    if (Date.now() - t0 > 20000) throw new Error(`import still ${task.status}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function run() {
  console.log('=== epub_title_test.js ===');
  try {
    console.log('T1: the title in the e-book, for the book and in the queue');
    let r = await imported('pg43-images-3.epub', epub(`The strange case of ${stamp} &amp; Mr. Hyde`));
    assert.equal(r.book.title, `The strange case of ${stamp} & Mr. Hyde`);
    assert.equal(r.task.source_title, r.book.title);

    console.log('T2: a title given with the import wins');
    r = await imported('pg44.epub', epub('Stated'), { title: `Mine ${stamp}` });
    assert.equal(r.book.title, `Mine ${stamp}`);

    console.log('T3: no usable title in the e-book: the name of the file');
    for (const none of [null, ' ', 'Untitled', 'Unknown']) {
      r = await imported(`My_book ${stamp}.epub`, epub(none));
      assert.equal(r.book.title, `My book ${stamp}`.replace(/-/g, ' '), `stated: ${none}`);
    }

    console.log('T4: a sample book keeps its fixed title');
    r = await imported('The Asterion Expedition.epub', epub('asterion draft 7'));
    assert.equal(r.book.title, 'The Asterion Expedition');

    console.log('T5: the same without the queue');
    const direct = await bookService.importBook({ fileBuffer: epub(`Direct ${stamp}`), originalFilename: 'pg45.epub' });
    books.push(direct.book.id);
    assert.equal(direct.book.title, `Direct ${stamp}`);

    console.log('T6: other files keep the name of the file');
    r = await imported(`Notes ${stamp}.txt`, Buffer.from(`Heading of ${stamp}\n\n${'Some plain words here. '.repeat(30)}`));
    assert.equal(r.book.title, `Notes ${stamp}`.replace(/-/g, ' '));

    console.log('T7: a source added to a dossier follows the same rule');
    const dossier = bookService.createDossier({ title: `Dossier ${stamp}` });
    books.push(dossier.id);
    const added = async (name, buffer, metadata = {}) => {
      const { task } = await imported(name, buffer, { ...metadata, dossierId: dossier.id });
      const meta = bookRepository.getById(dossier.id).metadata_json;
      return { task, source: (typeof meta === 'string' ? JSON.parse(meta) : meta).sources.at(-1).title };
    };
    let a = await added('pg46-images.epub', epub(`Inside ${stamp}`));
    assert.equal(a.source, `Inside ${stamp}`);
    assert.equal(a.task.source_title, `Inside ${stamp}`, 'the queue says the same');
    a = await added('pg47.epub', epub('Stated'), { title: `Given ${stamp}` });
    assert.equal(a.source, `Given ${stamp}`);
    a = await added('Plain_name.epub', epub(null));
    assert.equal(a.source, 'Plain name');

    console.log('T8: renaming');
    const server = require('../server').listen(0, '127.0.0.1');
    await new Promise((done) => server.once('listening', done));
    const rename = (id, body) => fetch(`http://127.0.0.1:${server.address().port}/api/books/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    try {
      const before = bookRepository.getById(direct.book.id);
      let res = await rename(direct.book.id, { title: `  A better\n title ${stamp} ` });
      assert.equal(res.status, 200);
      assert.equal((await res.json()).book.title, `A better title ${stamp}`);
      const after = bookRepository.getById(direct.book.id);
      assert.deepEqual({ ...after, updated_at: 0 }, { ...before, title: `A better title ${stamp}`, updated_at: 0 }, 'nothing else changed');
      for (const bad of ['', '   ', null, 7, 'x'.repeat(301)]) {
        res = await rename(direct.book.id, { title: bad });
        assert.equal(res.status, 400, `title: ${bad}`);
      }
      assert.equal((await rename('no-such-book', { title: 'X' })).status, 404);
      assert.equal(bookRepository.getById(direct.book.id).title, `A better title ${stamp}`);
    } finally {
      server.close();
    }
    console.log('PASS epub_title_test');
  } finally {
    const db = getDatabase();
    for (const id of books) db.prepare('DELETE FROM books WHERE id = ?').run(id);
    for (const id of tasks) db.prepare('DELETE FROM import_queue WHERE id = ?').run(id);
  }
}

run().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
