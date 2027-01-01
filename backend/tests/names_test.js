'use strict';
/**
 * Names with what the source says they are (services/synthesis/names.js), and their part in the
 * completeness step. No model, no sidecar.
 *
 * N1 names are found whole; headings, sentence beginnings, references and notes are not names
 * N2 an answer counts only with a quote from the source that holds the name and the role
 * N3 without names nothing is asked; when the model fails the list is empty
 * N4 a name is missing when it is absent or stands there without its role
 * N5 a missing name is asked for with its role; a sentence without the role is not used
 */
const assert = require('node:assert/strict');

if (!process.env.DB_PATH) {
  console.error('Set DB_PATH to a test database.');
  process.exit(1);
}
const N = require('../services/synthesis/names');
const { addMissing } = require('../services/synthesis/completeness');

const chunk = (textContent, i = 0) => ({ id: `c${i}`, textContent });
const found = (...texts) => N.namesIn(texts.map(chunk)).map((n) => n.name);

async function run() {
  console.log('=== names_test.js ===');

  assert.deepEqual(found('The study was led by Elizabeth R. Schotter and Randy Tran. Later Schotter repeated it.'), ['Elizabeth R. Schotter', 'Randy Tran']);
  assert.deepEqual(found('It is run by the Department of Health and Human Services in Washington.'), ['Department of Health and Human Services', 'Washington']);
  assert.deepEqual(found('We asked the Department of Commerce’s Entity List staff.'), ['Department of Commerce', 'Entity List']);
  assert.deepEqual(found('Reading is slow. However, reading is useful. Sleep helps, and sleep is free.'), []);
  assert.deepEqual(found('The Limits of Speed\n\nIt was shown before (Rayner, 2016).'), []);
  assert.deepEqual(found('[Section: Endnotes]\nSee the book by Mei Chen for more.'), []);
  assert.deepEqual(N.namesIn([chunk('We met Mei Chen there.'), chunk('Then Chen left.', 1)])[0].sources, [1, 2]);
  console.log('  PASS N1 names found');

  const chunks = [chunk('The clinic opened in 1998. Mei Chen, director of the Harbor Clinic, found the error.'), chunk('Omar Reyes was there too.', 1)];
  const quote = 'Mei Chen, director of the Harbor Clinic, found the error';
  const answer = (text) => N.sourceNames(chunks, async () => text);
  assert.deepEqual(await answer(`Mei Chen | person | "${quote}" | director of the Harbor Clinic`), [
    { name: 'Mei Chen', kind: 'person', role: 'director of the Harbor Clinic', quote, chunkId: 'c0', source: 1 },
  ]);
  for (const [why, line] of [
    ['a quote that is not there', 'Mei Chen | person | Mei Chen was the owner of the Harbor Clinic | owner of the Harbor Clinic'],
    ['a role the quote does not give', `Mei Chen | person | ${quote} | famous surgeon from Boston`],
    ['a name the quote does not have', `Omar Reyes | person | ${quote} | director of the Harbor Clinic`],
    ['a number of its own', `Mei Chen | person | ${quote} | director of the Harbor Clinic since 1998`],
    ['an unknown kind', `Mei Chen | doctor | ${quote} | director of the Harbor Clinic`],
    ['no name', 'NONE'],
  ]) assert.deepEqual(await answer(line), [], why);
  const many = 'NIH Director Francis Collins received royalties. The National Council on Bioethics (NCB) is a panel of advisers. Collins et al. (2019) showed that it works. Harbor Clinic closed in May. President Ronald Ray came. Deputy Director Verne spoke. Trump campaign adviser Carter Page left. Fauci’s Deputy Director, Clifford Lane, was paid. Tomas said the seals are dry. In Norway the drug is banned. The show was held in Peru. Deb Hale is a rural vet. Speed is limited (Perfetti, 2007).';
  assert.deepEqual(N.provenNames([
    'NIH Director Francis Collins | person | NIH Director Francis Collins received royalties | received royalties',
    'Collins et al. | other | Collins et al. (2019) showed that it works | showed that it works',
    'NCB | organization | The National Council on Bioethics (NCB) is a panel of advisers | panel of advisers',
    'National Council on Bioethics | organization | The National Council on Bioethics (NCB) is a panel of advisers | panel of advisers',
    'Harbor Clinic | organization | Harbor Clinic closed in May | closed in May',
    'Ronald Ray | person | President Ronald Ray came | President Ronald Ray',
    'Deputy Director Verne | person | Deputy Director Verne spoke | person',
    'Trump | person | Trump campaign adviser Carter Page left | campaign adviser',
    'Carter Page | person | Trump campaign adviser Carter Page left | Trump campaign adviser',
    'Clifford Lane | person | Fauci’s Deputy Director, Clifford Lane, was paid | Clifford Lane',
    'Tomas | person | Tomas said the seals are dry | seals are dry',
    'Norway | place | In Norway the drug is banned | the drug is banned',
    'Peru | place | The show was held in Peru | place where the show was held',
    'Deb Hale | person | Collins et al. (2019) showed that it works | rural vet',
    'Perfetti | person | Speed is limited (Perfetti, 2007) | speed is limited',
  ].join('\n'), [{ source: 1, chunkId: 'c0', text: many }]).map((n) => [n.name, n.kind, n.role]), [
    ['Francis Collins', 'person', 'NIH Director'], ['National Council on Bioethics', 'organization', 'panel of advisers'],
    ['Ronald Ray', 'person', 'President'], ['Verne', 'person', 'Deputy Director'], ['Carter Page', 'person', 'Trump campaign adviser'], ['Clifford Lane', 'person', 'Fauci’s Deputy Director'], ['Deb Hale', 'person', 'rural vet'],
  ]);
  const bushes = 'President George H. W. Bush signed it. President George W. Bush kept it. Dean Ann R. Cole spoke, and Ann Cole left.';
  assert.deepEqual(N.provenNames([
    'George H. W. Bush | person | President George H. W. Bush signed it | President',
    'George W. Bush | person | President George W. Bush kept it | President',
    'Ann R. Cole | person | Dean Ann R. Cole spoke | Dean',
    'Ann Cole | person | Ann Cole left | left the room',
  ].join('\n'), [{ source: 1, chunkId: 'c0', text: bushes }]).map((n) => n.name), ['George H. W. Bush', 'George W. Bush', 'Ann R. Cole']);
  console.log('  PASS N2 only what the source says');

  assert.deepEqual(await N.sourceNames([chunk('Nothing here has a name.')], () => assert.fail('asked')), []);
  const warn = console.warn;
  console.warn = () => {};
  assert.deepEqual(await N.sourceNames(chunks, async () => { throw new Error('no answer'); }), []);
  console.warn = warn;
  assert.equal(N.namesForPrompt([]), '');
  console.log('  PASS N3 nothing to ask, no answer');

  const names = await answer(`Mei Chen | person | ${quote} | director of the Harbor Clinic`);
  assert.match(N.namesForPrompt(names), /- Mei Chen: director of the Harbor Clinic \[Source 1\]/);
  assert.equal(N.missingNames('Chen, who directs the Harbor Clinic as its director, found the error.', names).length, 0);
  assert.equal(N.missingNames('Mei Chen found the error.', names).length, 1);
  assert.equal(N.missingNames('The director of the Harbor Clinic found the error.', names).length, 1);
  const deed = N.provenNames('Reyes, 2004 | person | Reyes (2004) showed that breaks help | showed that breaks help', [{ source: 1, chunkId: 'c0', text: 'Reyes (2004) showed that breaks help.' }]);
  assert.equal(deed[0].name, 'Reyes');
  assert.deepEqual(N.whoIsWho([...deed, { name: 'Ann', kind: 'person', role: 'laid down her pen' }, ...names]), names);
  assert.equal(N.missingNames('Pausing is useful, as Reyes found.', deed).length, 0);
  console.log('  PASS N4 what is missing');

  const add = (reply) => addMissing('The clinic found an error. [Source 1]', chunks, { terms: [], figures: [], names }, async (prompt) => {
    assert.match(prompt, /Mei Chen \(a name: say who or what it is: "director of the Harbor Clinic"\)/);
    return reply;
  }, { citedSourceNumbers: (t) => [...t.matchAll(/\[Source (\d+)\]/g)].map((m) => Number(m[1])) });
  const good = await add('The error was found by Mei Chen, the director of the Harbor Clinic.');
  assert.equal(good.text, 'The clinic found an error. [Source 1] The error was found by Mei Chen, the director of the Harbor Clinic. [Source 1]');
  assert.deepEqual(good.report, { asked: 1, added: 1, incomplete: false });
  assert.equal((await add('The error was found by Mei Chen.')).report.added, 0);
  console.log('  PASS N5 asked for once more');
}

run().then(() => console.log('names_test: all passed'), (err) => {
  console.error(err);
  process.exit(1);
});
