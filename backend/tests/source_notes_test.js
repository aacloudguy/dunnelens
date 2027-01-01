'use strict';
/**
 * Notes that only cite are not content (services/synthesis/sourceNotes.js). No model, no sidecar.
 *
 * S1 citations go, explanations stay, also when a note does both; other text is unchanged
 * S2 notes inside a passage that also has text; a note the PDF broke over two paragraphs
 * S3 lists of works go whole; headings that only sound like notes are left alone
 * S4 the plan leaves passages of citations out, and a book of nothing else says so
 * S5 a chapter planned from citations only is not written, and keeps the reading it had
 * S6 a planned citation is not counted as "not linked", nor listed under key terms and figures
 */
const assert = require('node:assert/strict');

if (!process.env.DB_PATH) {
  console.error('Set DB_PATH to a test database.');
  process.exit(1);
}
const { contentText, withoutCitations } = require('../services/synthesis/sourceNotes');
const { getDatabase } = require('../db/database');

const CITE = '1. H.R. 5, Regulatory Act of 2017, 115th Congress, January 3, 2017, https://www.\ncongress.gov/bill/5 (accessed January 31, 2023).';
const PLAIN = '2. Ibid., p. 66795.\n\n3. Ann Lee, “Why Rivers Are Not Clean and What It Would Take,” Daily Post, May 2, 2019, p. 4.';
const EXPLAINS = 'The office is an independent body that hears appeals and supervises the judges of the agency.';
const text = (textContent, sectionHeading = 'ENDNOTES') => contentText({ textContent, sectionHeading });

async function run() {
  console.log('=== source_notes_test.js ===');

  assert.equal(text(`[Section: ENDNOTES]\n\n${CITE}\n\n${PLAIN}`), '');
  assert.equal(text(`${CITE}\n\n4. ${EXPLAINS}\n\n${PLAIN}`), EXPLAINS);
  assert.equal(text(`5. Ann Lee, “Rivers,” Daily Post, May 2, 2019, https://post.example/a (accessed May 3, 2019). ${EXPLAINS} See also Lee, Rivers, p. 9.`), EXPLAINS);
  assert.equal(text(`6. Ann Lee, “Rivers,” May 2, 2019, https://post.example/a. The House version does not appear to cover the farms of the northern river states.`), '', 'leans on what is not there');
  const thanks = 'AUTHOR’S NOTE: The preparation of this chapter was a collective enterprise. All contributors to this chapter are listed at the front, but Ann Lee deserves special mention.';
  assert.equal(text(`The end is near.\n\n${thanks}`, 'CONCLUSION'), 'The end is near.');
  assert.equal(text(`[Section: Budget]\n\n${thanks}`, 'Budget'), '');
  assert.equal(text(`${thanks}\n\n[Section: ENDNOTES]\n\n${CITE}`), '');
  for (const kept of [`Author’s note: ${EXPLAINS}`, 'Special thanks are due to the river, says the poem.']) assert.equal(text(kept, 'Offices'), kept);
  const body = `1. ${EXPLAINS}\n\nSee https://example.org (accessed May 3, 2019).`;
  assert.equal(text(body, 'Offices'), body);
  const chunks = [{ id: 'a', textContent: body, sectionHeading: 'Offices' }, { id: 'b', textContent: CITE, sectionHeading: 'Endnotes' }];
  assert.deepEqual(withoutCitations(chunks), [chunks[0]]);
  console.log('  PASS S1 citations and explanations');

  assert.equal(text(`The end is near for this office.\n\n[Section: ENDNOTES]\n\n${CITE}\n\n[Section: Next Part]\n\nA new part begins.`, 'Next Part'),
    'The end is near for this office.\n\n[Section: Next Part]\n\nA new part begins.');
  assert.equal(text('6. News release, “Statement by the Secretary on the Decision\n\nRegarding the Rule,” Department, March 24, 2021, https://example.gov/x (accessed May 1, 2022).'), '');
  console.log('  PASS S2 mixed passages');

  const works = '• **Lee, A., & Roe, B. (2014).** The pen is mightier than the keyboard: Advantages of longhand over laptop notes. *Science*, 25(6).';
  assert.equal(text(works, 'References and Source Notes'), '');
  for (const heading of ['7.B Field Troubleshooting Notes: Pitfalls', 'A.2 Reference Pipeline', 'Sensory Reference', 'Sources of Power']) assert.equal(text(works, heading), works, heading);
  console.log('  PASS S3 lists of works');

  const db = getDatabase();
  const books = require('../repositories/bookRepository');
  const chunkRepo = require('../repositories/semanticChunkRepository');
  const smartRepo = require('../repositories/smartChapterRepository');
  const editorial = require('../services/synthesis/editorialService');
  const synthesis = require('../services/synthesis/synthesisService');
  const long = `${EXPLAINS} `.repeat(12).trim();
  const cites = Array.from({ length: 12 }, (_, i) => CITE.replace(/^1/, String(i + 1))).join('\n\n');
  const add = (book, parts) => {
    books.create({ id: book, title: book, author: 'A', status: 'READY' });
    require('../repositories/chapterRepository').create({ id: `${book}-c`, book_id: book, number: 1, title: 'One', content: parts.map((p) => p[1]).join('\n\n') });
    chunkRepo.insertBatch(parts.map(([heading, content], i) => ({ id: `${book}-${i}`, book_id: book, chapter_id: `${book}-c`, sequence: i + 1, section_heading: heading, text_content: content, content_type: 'paragraph', word_count: content.split(/\s+/).length })));
  };
  try {
    add('sn-mixed', [['Offices', long], ['ENDNOTES', cites]]);
    add('sn-notes', [['ENDNOTES', cites]]);
    const plan = await editorial.planChapters([books.getById('sn-mixed')], { fast: true });
    assert.deepEqual(plan.chapters.flatMap((c) => c.sourceSectionIds), ['sn-mixed-0']);
    await assert.rejects(editorial.planChapters([books.getById('sn-notes')], { fast: true }), { code: 'nothing_to_compress' });
    console.log('  PASS S4 the plan');

    const seed = (id, status, content, planned) => smartRepo.createBatch([{ id, book_id: 'sn-mixed', sequence: Number(id.slice(-1)), title: 'T', status, content, planned_source_section_ids: planned, metadata_json: {} }]);
    seed('sn-smart-1', 'pending', null, ['sn-mixed-1']);
    seed('sn-smart-2', 'generated', 'An old reading.', ['sn-mixed-1']);
    for (const id of ['sn-smart-1', 'sn-smart-2']) await assert.rejects(synthesis.resynthesizeChapter(id, { force: true, fast: true }), { code: 'nothing_to_compress', statusCode: 422 });
    assert.equal(smartRepo.getById('sn-smart-1').status, 'failed');
    assert.deepEqual([smartRepo.getById('sn-smart-2').status, smartRepo.getById('sn-smart-2').content], ['generated', 'An old reading.']);
    console.log('  PASS S5 a chapter of citations');

    seed('sn-smart-3', 'generated', 'A reading.', ['sn-mixed-0', 'sn-mixed-1']);
    const { plannedChunkIds } = require('../services/lens/sourceCoverage');
    assert.deepEqual(plannedChunkIds(smartRepo.getById('sn-smart-3')), ['sn-mixed-0']);
    assert.deepEqual(require('../services/lens/keyItemList').getKeyItems('sn-smart-3').figures, []);
    console.log('  PASS S6 coverage and key terms');
  } finally {
    for (const id of ['sn-mixed', 'sn-notes']) {
      for (const t of ['smart_chapters', 'semantic_chunks', 'chapters']) db.prepare(`DELETE FROM ${t} WHERE book_id = ?`).run(id);
      db.prepare('DELETE FROM books WHERE id = ?').run(id);
    }
  }
}

run().then(() => { console.log('source_notes_test: all passed'); process.exit(0); }, (err) => {
  console.error(err);
  process.exit(1);
});
