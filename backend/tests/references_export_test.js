'use strict';
/**
 * The References card's export (services/export/referencesExportService.js;
 * POST /api/books/:id/export/references). No model, no sidecar.
 *
 * X1 names: split only when their form leaves no doubt
 * X2 BibTeX: types, escaping, braces that pair, one key each and the same in every export
 * X3 Markdown: groups, escaping, printed text
 * X4 the endpoint: all or the picked ones, free file names, errors
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

if (!process.env.DB_PATH) {
  console.error('Set DB_PATH to a test database.');
  process.exit(1);
}
const EXPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-refs-export-'));
process.env.DUNNELENS_EXPORT_DIR = EXPORT_DIR;
const { getDatabase } = require('../db/database');
const bookRepository = require('../repositories/bookRepository');
const { renderBibtex, splitNames } = require('../services/export/referenceFiles/bibtex');
const { renderMarkdown } = require('../services/export/referenceFiles/markdown');
const app = require('../server');

const ref = (o) => ({ kind: 'work', split: true, authors: null, year: null, title: null, published: null, text: 'As printed.', doi: null, links: [], listed: true, chunkId: 'c', cites: [], ...o });
const bib = (entries, pick) => renderBibtex('Test @book', entries, pick || entries.map((_, i) => i));
const keys = (text) => [...text.matchAll(/^@\w+\{([^,]+),/gm)].map((m) => m[1]);

async function run() {
  console.log('=== references_export_test.js ===');

  for (const [printed, want] of [
    ['Lindqvist, A.', 'Lindqvist, A.'],
    ['Moreau, P. A., & Okafor, D. M.', 'Moreau, P. A. and Okafor, D. M.'],
    ['Van Neer, W., De Cupere, B., et al.', 'Van Neer, W. and De Cupere, B. and others'],
    ['Lee, S.-I.', 'Lee, S.-I.'],
    ['Ana B. Lindqvist', 'Lindqvist, Ana B.'],
    ['Per C. Van Oorschot and Ana Lindqvist', 'Van Oorschot, Per C. and Ana Lindqvist'],
    ['Per A. Moreau Jr.', 'Moreau, Jr., Per A.'],
    ['Ana Lindqvist, Dee Okafor, and Astrid Le Roy', 'Ana Lindqvist and Dee Okafor and {Astrid Le Roy}'],
    ['R. Corinne Holt and Ana Lindqvist', '{R. Corinne Holt} and Ana Lindqvist'],
    ['Ana Lindqvist', null], // so is "Payment Accuracy"
    ['Payment Accuracy', null],
    ['Port Authority and Harbor Council', null],
    ['Lindqvist and Moreau', null],
    ['Ana B. Lindqvist, Harbor Works', null],
    ['Ana B. Lindqvist, Commissioner, Port Authority', null],
    ['President Ana B. Lindqvist', null],
    ['Department of Tides and Harbors', null],
  ]) assert.equal(splitNames(printed), want, printed);
  console.log('  ✓ X1 names');

  const list = [
    ref({ authors: 'Lindqvist, A.', year: '2001a', title: 'The {slow} harbor: 5% & a_b \\ #1', published: 'Journal of Tides, 4(11), 417–423', doi: '10.1/a_b', links: [{ label: 'Site', url: 'https://example.org/a_{b}%20c' }] }),
    ref({ authors: 'Lindqvist, A.', year: '2001', title: 'Slow boats', published: 'Harbor Review, Vol. 3, No. 2 (Spring 2001), pp. 1–9' }),
    ref({ authors: 'Per Moreau', year: '2017', title: 'Algebra', published: 'Harbor Press, second edition, 2017' }),
    ref({ authors: 'Per Moreau', year: '2022', title: 'Ports', published: 'Harbor Institute, December 13, 2022' }),
    ref({ authors: 'Dee Okafor', year: '2018', title: 'Piers', published: 'Harbor Press, 2018', text: 'Dee Okafor, “Piers,” Harbor Press, 2018.' }),
    ref({ kind: 'law', year: '1988', title: 'Harbor Improvement Act of 1988', published: 'Public Law No. 100-578' }),
    ref({ split: false, text: 'Per Moreau, Clashing over Harbors} (Lund: Harbor Press, 2018), pp. 147–154.' }),
    ref({ authors: 'Ferro et al.', year: '2019', listed: false }),
    ref({ authors: 'Tanaka, Weiss, and Roy', year: 'n.d.', listed: false }),
    ref({ authors: '田中', year: '1999', title: '港', published: null }),
  ];
  const all = bib(list);
  const at = (i) => all.split('\n\n')[i + 1];
  assert.deepEqual([...all.matchAll(/^@(\w+)/gm)].map((m) => m[1]), ['article', 'article', 'book', 'misc', 'misc', 'misc', 'misc', 'misc', 'misc', 'misc']);
  assert.ok(!all.split('\n\n')[0].includes('@'), 'the opening lines start no entry');
  assert.equal(at(0), `@article{lindqvist2001slow,
  author = {Lindqvist, A.},
  title = {{The {\\textbraceleft}slow{\\textbraceright} harbor: 5\\% \\& a\\_b {\\textbackslash} \\#1}},
  year = {2001},
  journal = {Journal of Tides},
  volume = {4},
  number = {11},
  pages = {417--423},
  doi = {10.1/a_b},
  url = {https://example.org/a_%7Bb%7D%20c}
}`);
  assert.match(at(1), /volume = \{3\},\n {2}number = \{2\},\n {2}pages = \{1--9\},\n {2}note = \{Spring 2001\}/);
  assert.match(at(2), /author = \{\{Per Moreau\}\}[\s\S]*publisher = \{Harbor Press\},\n {2}edition = \{second\}/);
  assert.match(at(3), /howpublished = \{Harbor Institute, December 13, 2022\}/);
  assert.match(at(6), /^@misc\{[^,]+,\n {2}note = \{Per Moreau, Clashing over Harbors\{\\textbraceright\} \(Lund: Harbor Press, 2018\), pp\. 147–154\.\}\n\}$/);
  assert.match(at(7), /author = \{\{Ferro\} and others\}/);
  assert.match(at(8), /author = \{\{Tanaka\} and \{Weiss\} and \{Roy\}\},\n {2}note = \{n\.d\. Cited/);
  for (const e of all.split('\n\n').slice(1)) {
    let depth = 0;
    for (const c of e) { depth += c === '{' ? 1 : c === '}' ? -1 : 0; assert.ok(depth >= 0); }
    assert.equal(depth, 0, e);
  }
  assert.equal(new Set(keys(all)).size, list.length);
  assert.deepEqual(keys(all).slice(0, 2), ['lindqvist2001slow', 'lindqvist2001slow-2']);
  assert.ok(keys(all).every((k) => /^[a-z][a-z0-9-]*$/.test(k)));
  assert.deepEqual(keys(bib(list, [1, 9])), [keys(all)[1], keys(all)[9]], 'the same keys in a smaller export');
  console.log('  ✓ X2 BibTeX');

  const md = renderMarkdown('Tides *and* trade', [
    ref({ authors: 'Lindqvist, A.', year: '2001', title: 'Is it *slow*?', published: 'Journal of Tides, 4(11)', links: [{ label: 'Site', url: 'https://example.org/a_(b)' }] }),
    ref({ split: false, text: 'Port Authority, Budget, p. 1, https://example.org/b.', links: [{ label: null, url: 'https://example.org/b' }] }),
    list[5], list[7],
  ], [0, 1, 2, 3]);
  assert.equal(md, `# References: Tides \\*and\\* trade

The sources this book cites, as the book gives them, collected by DunneLens. Nothing was looked up online.

## Works

- Lindqvist, A. (2001). **Is it \\*slow\\*?** Journal of Tides, 4(11). [Site](https://example.org/a_%28b%29)
- Port Authority, Budget, p. 1 <https://example.org/b>

## Laws and court cases

- **Harbor Improvement Act of 1988**. Public Law No. 100-578.

## Cited, not in the book’s list

- Ferro et al. (2019).
`);
  console.log('  ✓ X3 Markdown');

  const db = getDatabase();
  const bookId = `book-refs-export-${Date.now()}`;
  bookRepository.create({ id: bookId, title: 'Tides: A/B', author: 'Test', status: 'ready' });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const post = async (body, id = bookId) => {
      const r = await fetch(`http://127.0.0.1:${server.address().port}/api/books/${id}/export/references`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return [r.status, await r.json()];
    };
    assert.equal((await post({ format: 'bibtex' }))[1].code, 'REFERENCES_EXPORT_EMPTY');
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO semantic_chunks (id, book_id, sequence, section_heading, content_type, text_content, created_at, updated_at)
      VALUES (?, ?, 1, 'References', 'paragraph', ?, ?, ?)`).run(`${bookId}-p1`, bookId,
      '[Section: References]\n\n• Lindqvist, A. (2001). The slow harbor. Journal of Tides, 4(11), 417–423.\n\n• Moreau, P. A. (2014). The pen and the tide. Harbor Science, 25(6), 1159.', now, now);
    const [status, saved] = await post({ format: 'bibtex' });
    assert.deepEqual([status, saved.name, saved.count], [200, 'Tides AB (References).bib', 2]);
    assert.equal(keys(fs.readFileSync(path.join(EXPORT_DIR, saved.name), 'utf8')).length, 2);
    const [, one] = await post({ format: 'bibtex', pick: [1], of: 2 });
    assert.deepEqual([one.name, one.count], ['Tides AB (References) (2).bib', 1]);
    assert.match(fs.readFileSync(path.join(EXPORT_DIR, one.name), 'utf8'), /1 of 2 references[\s\S]*Moreau/);
    assert.equal((await post({ format: 'markdown' }))[1].name, 'Tides AB (References).md');
    assert.equal((await post({ format: 'markdown', pick: [0], of: 3 }))[0], 409, 'the list has changed');
    assert.equal((await post({ format: 'markdown', pick: [], of: 2 }))[0], 409);
    for (const pick of [[2], ['0'], [-1], 'all']) assert.equal((await post({ format: 'markdown', pick, of: 2 }))[0], 400);
    for (const format of ['pdf', 'constructor', undefined]) assert.equal((await post({ format }))[0], 400);
    assert.equal((await post({ format: 'markdown' }, 'no-such-book'))[0], 404);
    assert.equal(fs.readdirSync(EXPORT_DIR).length, 3, 'no half files');
  } finally {
    server.close();
    fs.rmSync(EXPORT_DIR, { recursive: true, force: true });
  }
  console.log('  ✓ X4 endpoint');
  console.log('references_export_test: 4 passed');
}

run().then(() => process.exit(0), (err) => { console.error(err); fs.rmSync(EXPORT_DIR, { recursive: true, force: true }); process.exit(1); });
