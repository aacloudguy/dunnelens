'use strict';
/**
 * A book's own sources (services/lens/references.js; GET /api/books/:id/references). No model, no sidecar.
 *
 * R1 a list of works, and "(Name, 2005)" in the text
 * R2 a numbered list, "[2, 3]", and exponents that are no marks
 * R3 endnotes: titles in quotes, several works in a note, Ibid., "See note 1", explaining notes
 * R4 laws and court cases
 * R5 what is not certain keeps its printed text; broken addresses are mended
 * R6 one work cited twice is one entry; two works that look alike stay two
 * R7 the endpoint: only stored passages, fresh after a change, 404
 */
const assert = require('node:assert/strict');
const http = require('node:http');

if (!process.env.DB_PATH) {
  console.error('Set DB_PATH to a test database.');
  process.exit(1);
}
const { getDatabase } = require('../db/database');
const bookRepository = require('../repositories/bookRepository');
const { findReferences } = require('../services/lens/references');
const app = require('../server');

/** The first passages are text, the last one the notes. */
const book = (texts, heading, notes) => findReferences([
  ...texts.map((text, i) => ({ id: `p${i + 1}`, text, heading: 'Body', chapter: 'One' })),
  { id: 'notes', text: `[Section: ${heading}]\n\n${notes.join('\n\n')}`, heading, chapter: 'One' },
]);
const parts = (e) => [e.authors, e.year, e.title, e.published];
const cited = (e) => e.cites.map((c) => c.chunkId);
const by = (entries, word) => entries.find((e) => `${e.authors} ${e.title} ${e.text}`.includes(word));

async function run() {
  console.log('=== references_test.js ===');

  const list = [
    '• **Lindqvist, A. (2001).** The slow harbor: A new model? *Journal of Tides*, 4(11), 417–423. [PubMed](https://example.org/11058819/)',
    '• **Moreau, P. A., & Okafor, D. M. (2014).** The pen and the tide. *Harbor Science*, 25(6), 1159. [Site](https://example.org/a_(b)) | [PDF](https://doi.org/10.1234/hs.25)',
  ];
  const works = book([
    'A model (Lindqvist, 2001) was tested by Moreau and Okafor (2014). See [the second study](https://example.org/a_(b)).',
    'Later work (Ferro et al., 2019; Adeyemi & Holt, 1987; built in March 2014) agreed. Similarly, Tanaka, Weiss, and Roy (1999) and the Harbor Theory (HT, 1998) did.',
    'It was printed in the Proceedings of the Academy of Sciences, 2014) and grew by 20 (2014).',
  ], 'References and Source Notes', list);
  assert.deepEqual(works.filter((e) => e.listed).map(parts), [
    ['Lindqvist, A.', '2001', 'The slow harbor: A new model?', 'Journal of Tides, 4(11), 417–423'],
    ['Moreau, P. A., & Okafor, D. M.', '2014', 'The pen and the tide', 'Harbor Science, 25(6), 1159'],
  ]);
  assert.deepEqual(cited(by(works, 'Lindqvist')), ['p1']);
  assert.deepEqual(cited(by(works, 'Moreau')), ['p1'], 'once for a passage');
  assert.equal(by(works, 'Moreau').doi, '10.1234/hs.25');
  assert.deepEqual(by(works, 'Moreau').links, [{ label: 'Site', url: 'https://example.org/a_(b)' }, { label: 'PDF', url: 'https://doi.org/10.1234/hs.25' }]);
  assert.deepEqual(works.filter((e) => !e.listed).map((e) => `${e.authors} ${e.year}`), ['Adeyemi & Holt 1987', 'Ferro et al. 2019', 'Tanaka, Weiss, and Roy 1999']);
  assert.deepEqual(findReferences([{ id: 'a', text: 'He was born in Lund (Sweden, 1950) and wrote (1999).', heading: 'Body' }]), [], 'no list and few names: nothing');
  console.log('  ✓ R1 list of works');

  const numbered = book(['Shown in [1] and [2, 3]. The field has 2⁸ elements, and x² is small.', 'See [1, Sec. 4], and M[2] is a matrix (Ferro et al., 2019).'], 'References', [
    '[1] Ana Lindqvist and Per A. Moreau. Report on the Tide Standard. Journal of Harbors, May 2001. https: //doi.org/10.6028/jres. 106.023.',
    '[2] Per Moreau. Algebra. Harbor Press, second edition, 2017.',
    '[3] National Institute of Tides. Tide Development, 2022. Available at https://example.org/projects/tides.',
  ]);
  assert.deepEqual(numbered.map(parts), [
    ['Ana Lindqvist and Per A. Moreau', '2001', 'Report on the Tide Standard', 'Journal of Harbors, May 2001'],
    ['National Institute of Tides', '2022', 'Tide Development', null],
    ['Per Moreau', '2017', 'Algebra', 'Harbor Press, second edition, 2017'],
  ]);
  assert.equal(numbered[0].doi, '10.6028/jres.106.023');
  assert.deepEqual(cited(numbered[0]), ['p1', 'p2']);
  assert.deepEqual(cited(numbered[1]), ['p1']);
  console.log('  ✓ R2 numbered list');

  const notes = book(['One.¹ Two.² Three.³', 'Four.⁴ Five.⁵ It cost $300⁶ in all.', 'Seven.⁷ Eight.⁸'], 'ENDNOTES', [
    '1. Ana Lindqvist, “The Harbor Is Silting Up,” Coast Daily, March 5, 2020, https://example.org/silt (accessed March 14, 2023).',
    '2. Ibid., p. 4.',
    '3. See, for example, Per Moreau, “Tides and Trade,” Harbor Paper No. 3, May 1, 2019; Dee Okafor, “Ports,” Coast Daily, 2018, https://example.org/ports, and Bo Ek, “Piers,” Coast Daily, 2017.',
    '4. See note 1, supra.',
    '5. The harbor board should meet more often because its work has grown. 6. Port Authority, “Annual Figures,” 2021, https://example.org/figures.',
    '7. The index tracks prices at a constant level. See Cy Dunn, “Price Index,” https://example.org/index.',
    '8. See Chapter 2, “The Board,” infra.',
  ]);
  assert.deepEqual(notes.map((e) => [e.authors, e.year, e.title, cited(e)]), [
    ['Ana Lindqvist', '2020', 'The Harbor Is Silting Up', ['p1', 'p2']],
    ['Bo Ek', '2017', 'Piers', ['p1']],
    ['Cy Dunn', null, 'Price Index', ['p3']],
    ['Dee Okafor', '2018', 'Ports', ['p1']],
    ['Per Moreau', '2019', 'Tides and Trade', ['p1']],
    ['Port Authority', '2021', 'Annual Figures', ['p2']],
  ]);
  assert.equal(notes[0].published, 'Coast Daily, March 5, 2020');
  console.log('  ✓ R3 endnotes');

  const laws = book(['A.¹ B.² C.³ D.⁴ E.⁵ F.⁶ G.⁷'], 'Notes', [
    '1. H.R. 5471, Harbor Improvement Act of 1988, Public Law No. 100-578, 100th Congress, October 31, 1988, https://example.org/pl/100/578.pdf (accessed March 17, 2023).',
    '2. Harbor Improvement Act of 1988, Public Law 100–578, § 4.',
    '3. Lindqvist v. Port Board, 141 S. Ct. 1761 (2021).',
    '4. 7 U.S. Code § 2015(o)(4); § 2016.',
    '5. U.S. Constitution, art. II, § 1.',
    '6. U.S. Constitution, art. IV, § 3.',
    '7. President Ana Lindqvist, Executive Order 12835, “Establishment of the Tide Council,” January 25, 1993, in Federal Register, Vol. 58, No. 16 (January 27, 1993), pp. 6189–6190.',
  ]);
  assert.ok(laws.every((e) => e.kind === 'law' && e.split));
  assert.deepEqual(laws.map((e) => [e.authors, e.year, e.title]), [
    [null, '1988', 'H.R. 5471, Harbor Improvement Act of 1988'],
    [null, '2021', 'Lindqvist v. Port Board'],
    ['President Ana Lindqvist', '1993', 'Executive Order 12835, “Establishment of the Tide Council”'],
    [null, null, 'U.S. Constitution'],
    [null, null, '7 U.S. Code § 2015(o)(4)'],
    [null, null, '7 U.S. Code § 2016'],
  ]);
  console.log('  ✓ R4 laws');

  const unsure = book(['A.¹ B.²  C.³'], 'Notes', [
    '1. Port Authority, Budget Estimates Fiscal Year 2023, p. 1, https://www. example.org/files/FY2023. pdf (accessed March 3, 2023).',
    '2. Per Moreau, Clashing over Harbors: Trade Is Not War (Lund: Harbor Press, 2018), pp. 147–154.',
    '3. Ana Lindqvist, Attorney General',
  ]);
  assert.deepEqual(unsure.map((e) => [e.split, e.authors, e.title, e.text]), [
    [false, null, null, 'Per Moreau, Clashing over Harbors: Trade Is Not War (Lund: Harbor Press, 2018), pp. 147–154.'],
    [false, null, null, 'Port Authority, Budget Estimates Fiscal Year 2023, p. 1, https://www.example.org/files/FY2023.pdf.'],
  ]);
  assert.equal(unsure[1].links[0].url, 'https://www.example.org/files/FY2023.pdf');
  console.log('  ✓ R5 printed text');

  const chapter = (n, mark, note) => [
    { id: `t${n}`, text: `[Section: C${n}]\n\nText.${mark}`, heading: `C${n}`, chapter: `C${n}` },
    { id: `n${n}`, text: `[Section: ENDNOTES]\n\n1. ${note}`, heading: 'ENDNOTES', chapter: `C${n}` }];
  const twice = findReferences([
    ...chapter(1, '¹', 'Ana Lindqvist, “The Harbor Is Silting Up Again,” Coast Daily, 2020, http://example.org/silt/ (accessed May 1, 2022).'),
    ...chapter(2, '¹', 'Lindqvist, “The Harbor Is Silting Up Again.”'),
    ...chapter(3, '¹', 'Port Authority, “Organization Chart,” 2004, https://example.org/chart/2004.'),
    ...chapter(4, '¹', 'Port Authority, “Organization Chart,” 2016, https://example.org/chart/2016.'),
    ...chapter(5, '¹', 'Federal Register, Vol. 88, No. 18 (January 27, 2023), pp. 1–2.'),
    ...chapter(6, '¹', 'Federal Register, Vol. 88, No. 20 (January 29, 2023), pp. 7–9.'),
  ]);
  assert.deepEqual(twice.map((e) => [e.title, cited(e)]), [
    ['The Harbor Is Silting Up Again', ['t1', 't2']],
    ['Federal Register, Vol. 88, No. 18 (January 27, 2023), pp. 1–2', ['t5']],
    ['Federal Register, Vol. 88, No. 20 (January 29, 2023), pp. 7–9', ['t6']],
    ['Organization Chart', ['t3']],
    ['Organization Chart', ['t4']],
  ]);
  console.log('  ✓ R6 one entry each');

  const db = getDatabase();
  const bookId = `book-refs-${Date.now()}`;
  bookRepository.create({ id: bookId, title: 'References Test Book', author: 'Test', status: 'ready' });
  const add = (n, heading, text, at = new Date().toISOString()) => db.prepare(`INSERT INTO semantic_chunks (id, book_id, sequence, section_heading, content_type, text_content, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'paragraph', ?, ?, ?)`).run(`${bookId}-p${n}`, bookId, n, heading, text, at, at);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const get = async (id) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/books/${id}/references`); return [r.status, await r.json()]; };
    assert.deepEqual(await get(bookId), [200, { available: true, entries: [] }]);
    add(1, 'Body', 'A model (Lindqvist, 2001) was tested.');
    add(2, 'References', `[Section: References]\n\n${list[0]}`, new Date(Date.now() + 1000).toISOString());
    const [, { entries }] = await get(bookId);
    assert.deepEqual(entries.map((e) => [e.chunkId, cited(e)]), [[`${bookId}-p2`, [`${bookId}-p1`]]]);
    assert.equal((await get('no-such-book'))[0], 404);
  } finally {
    server.close();
  }
  console.log('  ✓ R7 endpoint');
  console.log('references_test: 7 passed');
}

run().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
