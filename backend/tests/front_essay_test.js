/**
 * Forewords, prefaces and introductions in the Lens Reading (sectionFilter.isSubstantialFrontEssay,
 * editorialService.planChapters).
 *
 *   T1  which front-matter chapters count: by title, role and whole length
 *   T2  the plan takes in every passage of a long foreword, and still leaves out a short preface,
 *       the acknowledgments, the contents and an appendix
 *   T3  the stored role stays front_matter, and the synopsis still finds the preface
 *   T4  planning only some chapters (a dossier's later sources) follows the same rule
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dunnelens-front-essay-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.STORAGE_DIR = dir;
process.env.PYTHON_SIDECAR_URL = 'http://127.0.0.1:9';

const sectionFilter = require('../services/synthesis/sectionFilter');
const editorialService = require('../services/synthesis/editorialService');
const bookRepository = require('../repositories/bookRepository');
const chapterRepository = require('../repositories/chapterRepository');
const semanticChunkRepository = require('../repositories/semanticChunkRepository');

const words = (n, topic) => Array.from({ length: Math.ceil(n / 10) },
  (_, i) => `The ${topic} argument number ${i} rests on evidence gathered slowly.`).join(' ');

async function main() {
  const counts = (title, n, role = 'front_matter') => sectionFilter.isSubstantialFrontEssay({ title, structural_role: role, content: words(n, 'x') });
  for (const t of ['Foreword: A PROMISE TO AMERICA', 'Foreword by A. Writer', 'Preface', 'Preface to the Second Edition', '## Introduction: The Stranger', "Author's Preface", 'Translator’s Introduction']) {
    assert.strictEqual(counts(t, 400), true, t);
    assert.strictEqual(counts(t, 100), false, `${t}, short`);
  }
  for (const t of ['Contents', 'Copyright', 'Acknowledgments', 'Dedication', 'About the Author', 'Front Matter & Overview', 'Introductions we made', 'Prefaces']) {
    assert.strictEqual(counts(t, 4000), false, t);
  }
  assert.strictEqual(counts('Introduction', 400, 'appendix'), false);
  assert.strictEqual(counts('Introduction', 400, 'chapter'), false, 'a chapter is planned anyway');
  console.log('  ✓ T1 title, role and whole length decide');

  const bookId = 'book-front-essay';
  bookRepository.create({ id: bookId, title: 'A Test Book', author: 'Nobody', content_type: 'research', word_count: 9000 });
  const parts = [
    ['contents', 'Contents', 'front_matter', 600], ['ack', 'Acknowledgments', 'front_matter', 600],
    ['pref', 'Preface', 'front_matter', 100], ['fore', 'Foreword: On Promises', 'front_matter', 1600],
    ['one', 'Chapter 1: Work', 'chapter', 2400], ['app', 'Appendix A', 'appendix', 900],
  ];
  let sequence = 0;
  const chunks = [];
  parts.forEach(([key, title, role, n], i) => {
    chapterRepository.create({ id: `ch-${key}`, book_id: bookId, number: i + 1, title, content: words(n, key), word_count: n, structural_role: role });
    for (let left = n, k = 0; left > 0; left -= 200, k += 1) {
      // Later passages carry their own subheading, so only the chapter tells what they belong to.
      chunks.push({ id: `${key}-${k}`, book_id: bookId, chapter_id: `ch-${key}`, sequence: sequence += 1,
        section_heading: k === 0 ? title.split(':')[0] : `${key} part ${k}`, content_type: 'paragraph',
        text_content: words(Math.min(left, 200), `${key} ${k}`), structural_role: role, content_hash: `${key}-${k}` });
    }
  });
  semanticChunkRepository.insertBatch(chunks);

  const planned = async (options) => {
    const plan = await editorialService.planChapters([bookRepository.getById(bookId)], { fast: true, ...options });
    return { plan, ids: new Set(plan.chapters.flatMap((c) => c.sourceSectionIds)) };
  };
  const all = await planned();
  for (const c of chunks) {
    const wanted = c.id.startsWith('fore-') || c.id.startsWith('one-');
    assert.strictEqual(all.ids.has(c.id), wanted, `${c.id} ${wanted ? 'must be planned' : 'must be left out'}`);
  }
  const first = all.plan.chapters[0].sourceSectionIds;
  assert.ok(first[0].startsWith('fore-'), `the foreword comes first, not ${first[0]}`);
  console.log('  ✓ T2 the long foreword is planned whole; the rest of the front matter is not');

  assert.strictEqual(chapterRepository.getById('ch-fore').structural_role, 'front_matter');
  const plain = sectionFilter.evaluateSection({ sectionTitle: 'Foreword', content: words(200, 'x') });
  assert.deepStrictEqual([plain.isCandidate, plain.reason], [false, 'preface'], 'the synopsis looks for this reason');
  console.log('  ✓ T3 the role and the synopsis lookup are unchanged');

  const some = await planned({ chapterIds: new Set(['ch-fore', 'ch-pref']) });
  assert.ok([...some.ids].every((id) => id.startsWith('fore-')) && some.ids.has('fore-0'), [...some.ids].join());
  console.log('  ✓ T4 planning some chapters follows the same rule');
}

main().then(() => { console.log('\nFRONT ESSAY TESTS PASSED'); }, (err) => { console.error(err); process.exitCode = 1; })
  .finally(() => { fs.rmSync(dir, { recursive: true, force: true }); process.exit(); });
