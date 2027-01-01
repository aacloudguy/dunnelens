'use strict';
/**
 * Lens Reading as a PDF, laid out by the sidecar (docs/LENS_EXPORT.md). Needs the sidecar (no
 * models): scripts/run-all-tests.js starts one. lens_export_test.js covers the rest without it.
 *
 * P1 through the route: a PDF in the export folder with one page per chapter and part, an outline
 *    of parts and chapters, the title and author, † on the page, a CJK line that survives
 *    (Source links in the PDF: sidecars/python/tests/test_export_pdf.py)
 * P2 without the original: no Original text part and no internal links
 */

const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');

const EXPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-lens-pdf-'));
process.env.DUNNELENS_EXPORT_DIR = EXPORT_DIR;

const { getDatabase } = require('../db/database');
const app = require('../server');

async function readPdf(file) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), verbosity: 0 });
  const doc = await task.promise;
  const pages = [];
  let internalLinks = 0;
  for (let i = 1; i <= doc.numPages; i += 1) {
    const page = await doc.getPage(i);
    pages.push((await page.getTextContent()).items.map((it) => it.str).join(' '));
    internalLinks += (await page.getAnnotations()).filter((a) => a.subtype === 'Link' && a.dest).length;
  }
  const outline = ((await doc.getOutline()) || []).map((o) => [o.title, (o.items || []).map((c) => c.title)]);
  const { info } = await doc.getMetadata();
  await task.destroy();
  return { pages, outline, internalLinks, info };
}

async function run() {
  console.log('=== lens_export_pdf_test.js ===');
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body) => fetch(`${base}/api/books/${bookId}/export/lens`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const db = getDatabase();
  const bookId = `test-lens-pdf-${Date.now()}`;
  try {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO books (id, title, author, description, content_type, status, created_at, updated_at, original_filename)
       VALUES (?, 'PDF Test Book', 'A. Writer', '', 'novel', 'active', ?, ?, 'x.epub')`,
    ).run(bookId, now, now);
    db.prepare(
      `INSERT INTO chapters (id, book_id, number, title, content, word_count, created_at, updated_at)
       VALUES (?, ?, 1, 'Source One', ?, 9, ?, ?)`,
    ).run(`${bookId}-ch`, bookId, 'The fog lay thick upon the street.\n\n東京の雨は静かに降っていた。', now, now);
    db.prepare(
      `INSERT INTO smart_chapters (id, book_id, sequence, title, status, planned_source_section_ids, content, created_at, updated_at)
       VALUES (?, ?, 1, 'Lens One', 'completed', '[]', 'Fog covered the street. He ran.', ?, ?)`,
    ).run(`${bookId}-sc`, bookId, now, now);

    console.log('P1: through the route, with the original');
    const r1 = await post({ format: 'pdf', includeOriginal: true });
    const b1 = await r1.json();
    assert.equal(r1.status, 200, JSON.stringify(b1));
    assert.equal(b1.name, 'PDF Test Book (Lens Reading).pdf');
    const p1 = await readPdf(path.join(EXPORT_DIR, b1.name));
    // Title page, then each part starts a page: Lens part + its chapter, Original part + its chapter.
    assert.equal(p1.pages.length, 3, p1.pages.join('\n---\n'));
    assert.deepEqual(p1.outline, [['PDF Test Book', []], ['Lens Reading', ['Lens One']], ['Original text', ['Source One']]]);
    assert.equal(p1.info.Title, 'PDF Test Book (Lens Reading)');
    assert.equal(p1.info.Author, 'A. Writer');
    const all = p1.pages.join('\n');
    assert.ok(all.includes('Lens Reading: written by DunneLens'));
    assert.ok(all.includes('†'), 'unsourced sentences are marked');
    assert.ok(all.replace(/\s/g, '').includes('東京の雨は静かに降っていた。'), 'CJK text survives');

    console.log('P2: without the original');
    const b2 = await (await post({ format: 'pdf', includeOriginal: false })).json();
    assert.equal(b2.name, 'PDF Test Book (Lens Reading) (2).pdf');
    const p2 = await readPdf(path.join(EXPORT_DIR, b2.name));
    assert.deepEqual(p2.outline, [['PDF Test Book', []], ['Lens Reading', ['Lens One']]]);
    assert.equal(p2.internalLinks, 0);
    assert.ok(!p2.pages.join('\n').includes('東京'));
  } finally {
    server.close();
    for (const t of ['smart_chapters', 'chapters']) db.prepare(`DELETE FROM ${t} WHERE book_id = ?`).run(bookId);
    db.prepare('DELETE FROM books WHERE id = ?').run(bookId);
    fs.rmSync(EXPORT_DIR, { recursive: true, force: true });
  }
  console.log('✅ lens_export_pdf_test.js passed');
}

run().catch((err) => {
  console.error('❌ lens_export_pdf_test.js failed:', err);
  fs.rmSync(EXPORT_DIR, { recursive: true, force: true });
  process.exit(1);
});
