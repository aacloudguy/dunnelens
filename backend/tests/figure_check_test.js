'use strict';
/**
 * Figures and key terms (2026-12-22): fidelity.js (checklist, lookup) and figureCheck.js.
 *
 * T1 numbers: digits, words, scales, LaTeX quantities; subscripts and names are not figures
 * T2 checklist: terms and figures, abbreviations and measured figures without bold, no headings
 * T3 a right chapter is unchanged and nothing is marked
 * T4 a verified mismatch is rewritten, alone, keeping its source tags
 * T5 a quote that is not in the source changes nothing (the $887,205 billion case)
 * T6 a rewrite that fails its own check is dropped and the sentence is marked
 * T7 a figure in no passage is a fault without asking; the book's title may be used
 * T8 the model failing, and the time limit, leave the text as it is
 * T9 the Reader's matcher finds a marked sentence, and not once it is edited
 * T10 three or more figures: one question each, and a second before one counts as wrong
 *
 * Stubs only: no DB, no sidecar, no model.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../../frontend/node_modules/typescript');
const F = require('../services/synthesis/fidelity');
const { checkChapterFigures, locateSentences } = require('../services/synthesis/figureCheck');

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log(`  ✓ ${name}`); }

const chunks = [
  { id: 'c1', textContent: 'The suborder Feliformia diverged from the dog-like Caniformia roughly fifty million years ago. True felids emerged about 10.8 million years ago. A signal lasted $55\\text{ to }70\\text{ Hz}$.' },
  { id: 'c2', textContent: '**Epistemic Qualification:** Nothing is certain. The **Visual Word Form Area (VWFA)** is a patch of cortex. Daily play reduced captures by **25%**. Projected liabilities total $887,205 billion.' },
  { id: 'c3', textContent: 'The Office of Energy Security (OES) reports to the Secretary. The OES plans, the OES buys and the OES sells. The Office of Old Forms (OOF) files. It holds $46 billion in payments. See https://example.org (accessed March 3, 2023).' },
];
const MATCH = 'QUOTE: whatever\nVERDICT: MATCH';
/** Answers checks and rewrites; records what was asked. */
function model({ check = () => MATCH, rewrite = () => '' } = {}) {
  const calls = { check: [], rewrite: [] };
  const ask = async (prompt) => {
    const kind = prompt.includes('\nSTATEMENT: ') ? 'check' : 'rewrite';
    const sentence = /\n(?:STATEMENT|SENTENCE): (.*)/.exec(prompt)[1];
    calls[kind].push(sentence);
    return (kind === 'check' ? check : rewrite)(sentence, prompt);
  };
  return { ask, calls };
}

(async () => {
  console.log('=== figure_check_test.js ===');

  await test('T1 numbers', () => {
    const n = F.numbersIn('seventy-two hours, $79,000\\text{ to }85,000\\text{ Hz}$, 2.4 billion, fifty million, COVID-19');
    for (const v of [72, 79000, 85000, 2.4, 2.4e9, 50, 5e7]) assert.ok(n.has(v), String(v));
    assert.ok(!n.has(19), 'the 19 of COVID-19 is part of a name');
    const spoken = F.numbersIn('a jog at nine-point-two kilometers, seventeen-point-eight-five, zero point five, one hundred and four point oh six, one point eight million');
    for (const v of [9.2, 17.85, 0.5, 104.06, 1.8, 1.8e6]) assert.ok(spoken.has(v), `spelled out: ${v}`);
    assert.deepEqual([...F.numbersIn('at this point two men left')], [2]);
    assert.deepEqual(F.figuresIn('$s_{1,2}$ and GF(2^8)').map((f) => f.value), [2]);
    assert.ok(!/\d/.test(F.withoutFormulas('so $x_1 = 3$ holds')));
    assert.match(F.withoutFormulas('at $55\\text{ to }70\\text{ Hz}$ now'), /55.*70/);
    assert.match(F.withoutFormulas('it costs $5 and then $10 more'), /5.*10/);
  });

  await test('T1c a decimal the source spells out is not "absent"', async () => {
    const m = model();
    const { report } = await checkChapterFigures('The jog was at 9.2 kilometers.', [{ textContent: 'The jog pinched our shroud at nine-point-two kilometers.' }], m.ask);
    assert.deepEqual(report.flagged, []);
    assert.equal(m.calls.check.length, 1);
  });

  await test('T1b what the model is shown keeps money signs and subscripts', async () => {
    assert.equal(F.readable('total **$887,205 billion**, then $46 billion'), 'total $887,205 billion, then $46 billion');
    assert.equal(F.readable('at ($f_0$) of $20\\text{ to }30\\text{ Hz}$'), 'at (f_0) of 20 to 30 Hz');
    assert.equal(F.readable('$35^\\circ\\text{C}$'), '35°C');
    let shown = '';
    await checkChapterFigures('It holds $46 billion.', chunks, async (p) => { shown = p; return MATCH; });
    assert.match(shown, /total \$887,205 billion/);
    assert.match(shown, /STATEMENT: It holds \$46 billion/);
  });

  await test('T2 checklist', () => {
    const items = F.keyItems(chunks);
    const terms = items.terms.map((t) => t.text);
    assert.ok(terms.includes('Visual Word Form Area (VWFA)'));
    assert.ok(!terms.some((t) => t.includes('OES')), 'an abbreviation without bold is for the glossary, not the checklist');
    assert.ok(!terms.includes('Epistemic Qualification'), 'a heading is not a term');
    const figures = items.figures.map((f) => f.text);
    assert.ok(figures.includes('25%'));
    assert.ok(figures.some((f) => f.includes('46 billion')), 'a passage without bold still gives a figure');
    assert.ok(!figures.some((f) => f.includes('2023')), 'references are left out');
    const list = F.checklist(items);
    assert.match(list, /\[Source 2\]/);
    assert.match(list, /- \$46 billion \[Source 3\]/);
    const far = F.checklist(F.keyItems([{ id: 'x', textContent: `${'Many words come first here '.repeat(14)}and it fell by **36%** in all.` }]));
    assert.match(far, /"… .*fell by 36%/, 'a long sentence is cut so that its figure stays');
    assert.equal(F.checklist(F.keyItems([{ id: 'x', textContent: 'Plain words only.' }])), '');
    assert.equal(F.leftOut('The VWFA cut captures by 25%.', items).terms.some((t) => t.text.includes('VWFA')), false);
  });

  await test('T3 a right chapter is unchanged', async () => {
    const text = 'Daily play reduced captures by 25% [Source 2]. It was fun [Source 2].\n\nTrue felids emerged 10.8 million years ago [Source 1].';
    const m = model();
    const r = await checkChapterFigures(text, chunks, m.ask);
    assert.equal(r.text, text);
    assert.deepEqual(r.report, { checked: 2, corrected: 0, incomplete: false, flagged: [] });
    assert.equal(m.calls.check.length, 2, 'a sentence without figures is not asked about');
  });

  const WRONG = 'Felidae diverged from the suborder Feliformia about 50 million years ago';
  const RIGHT = 'The suborder Feliformia diverged from Caniformia about 50 million years ago.';
  const quoteOf = (q) => (s) => (s.startsWith('Felidae') ? `QUOTE: ${q}\nVERDICT: MISMATCH` : MATCH);
  const real = quoteOf('Feliformia diverged from the dog-like Caniformia roughly fifty million years ago');

  await test('T4 a verified mismatch is rewritten', async () => {
    const m = model({ check: real, rewrite: () => RIGHT });
    const r = await checkChapterFigures(`Cats hunt [Source 1]. ${WRONG} [Source 1]. They eat [Sources 1, 2].`, chunks, m.ask);
    assert.equal(r.text, `Cats hunt [Source 1]. ${RIGHT} [Source 1] They eat [Sources 1, 2].`);
    assert.equal(r.report.corrected, 1);
    assert.deepEqual(r.report.flagged, []);
  });

  await test('T5 an invented quote changes nothing', async () => {
    const text = 'The liability is $887,205 billion [Source 2].';
    const m = model({ check: () => 'QUOTE: liabilities total $887,205 million\nVERDICT: MISMATCH' });
    const r = await checkChapterFigures(text, chunks, m.ask);
    assert.equal(r.text, text);
    assert.equal(m.calls.rewrite.length, 0);
    assert.deepEqual(r.report.flagged, []);
  });

  await test('T6 a bad rewrite is dropped and the sentence marked', async () => {
    const text = `${WRONG}. [Source 1]`;
    for (const bad of ['Felidae diverged from Feliformia 51 million years ago.', 'Two sentences here. Not one of them.', '', `Felidae still diverged from Feliformia 50 million years ago.`]) {
      const r = await checkChapterFigures(text, chunks, model({ check: real, rewrite: () => bad }).ask);
      assert.equal(r.text, text, bad);
      assert.equal(r.report.flagged.length, 1);
      assert.equal(r.report.flagged[0].reason, 'mismatch');
      assert.match(r.report.flagged[0].quote, /Caniformia/);
    }
  });

  await test('T7 a figure in no passage', async () => {
    const m = model();
    const r = await checkChapterFigures('The liability is $887 billion.', chunks, m.ask);
    assert.equal(m.calls.check.length, 0);
    assert.deepEqual(r.report.flagged, [{ sentence: 'The liability is $887 billion.', reason: 'absent', quote: null }]);
    const titled = await checkChapterFigures('Project 2025 proposes a change.', chunks, model().ask, { knownText: 'project 2025s mandate' });
    assert.deepEqual(titled.report.flagged, []);
  });

  await test('T8 a failing model and the time limit', async () => {
    const text = 'Play cut captures by 25%. Felids are 10.8 million years old.';
    const down = await checkChapterFigures(text, chunks, async () => { throw new Error('down'); });
    assert.equal(down.text, text);
    assert.equal(down.report.incomplete, true);
    const late = await checkChapterFigures(text, chunks, model().ask, { maxMs: -1 });
    assert.deepEqual(late.report, { checked: 0, corrected: 0, incomplete: true, flagged: [] });
    const odd = await checkChapterFigures(text, chunks, async () => 'no idea');
    assert.deepEqual(odd.report.flagged, []);
  });

  await test('T10 three or more figures are asked one by one', async () => {
    const src = [{ textContent: 'Skimming runs at 450 to 750 words per minute. Close reading runs at 80 to 180 words per minute. The ceiling is 502 (about 500) words per minute, and home prices rose 43.3 percent.' }];
    const swapped = 'Skimming runs at 80 to 750 words per minute and close reading at 450 to 180.';
    const right = 'Skimming runs at 450 to 750 words per minute and close reading at 80 to 180.';
    const run = async (text, { wrong = [], blank = {}, whole = MATCH }) => {
      const asked = { figure: [], blank: [], rewrite: 0 };
      const r = await checkChapterFigures(text, src, async (p) => {
        const one = /Check one figure of the statement only: (\S+), marked/.exec(p);
        if (one) {
          asked.figure.push(one[1]);
          return `TIED TO: x\nQUOTE: "Skimming runs at 450 to 750 words per minute"\nVERDICT: ${!p.includes(`STATEMENT: ${right}`) && wrong.includes(one[1]) ? 'MISMATCH' : 'MATCH'}`;
        }
        const left = /with one figure left out: (.*)/.exec(p);
        if (left) {
          asked.blank.push(left[1]);
          return `QUOTE: "Skimming runs at 450 to 750 words per minute"\nFIGURE: ${blank.figure}`;
        }
        if (p.includes('\nSENTENCE: ')) { asked.rewrite++; return right; }
        return whole;
      });
      return { ...r, asked };
    };
    const caught = await run(swapped, { wrong: ['80'], blank: { figure: '450' } });
    assert.deepEqual(caught.asked.blank, ['Skimming runs at ____ to 750 words per minute and close reading at 450 to 180.']);
    assert.equal(caught.text, right, 'the confirmed fault is rewritten');
    assert.equal(caught.report.corrected, 1);
    assert.deepEqual(caught.asked.figure, ['80', '450', '750', '80', '180'], 'stops at the fault; the rewrite is asked about in full');

    for (const [why, figure] of [['the same figure', '80'], ['no figure', 'NOT GIVEN'], ['no number', 'unclear']]) {
      const same = await run(swapped, { wrong: ['80'], blank: { figure } });
      assert.equal(same.text, swapped, why);
      assert.deepEqual(same.report.flagged, [], why);
    }
    const unproven = await run(swapped, { wrong: ['80'], blank: { figure: '450' }, whole: 'QUOTE: "words the book never says, 450"\nVERDICT: MISMATCH' });
    assert.ok(unproven.asked.figure.length > 0, 'a mismatch without a real quote still gets its questions');
    const two = await run('Skimming runs at 450 to 750 words per minute.', { wrong: ['450', '750'], blank: { figure: '80' } });
    assert.deepEqual(two.asked.figure, [], 'two figures keep the one question');
    const list = `The values are ${Array.from({ length: 13 }, (_, i) => i + 1).join(', ')} in order.`;
    const many = [{ textContent: list }];
    let calls = 0;
    await checkChapterFigures(list, many, async () => { calls++; return MATCH; });
    assert.equal(calls, 1, 'a long list of data keeps the one question');

    const rounded = await run('Skimming runs at 450 to 750 words and the ceiling is 500, so read on.', { wrong: ['500'], blank: { figure: '502' } });
    assert.deepEqual(rounded.report.flagged, [], 'the source figure, rounded');
    const close = await run('Skimming runs at 450 to 750 words, and prices rose 80 percent.', { wrong: ['450'], blank: { figure: '460' } });
    assert.equal(close.asked.rewrite, 1, '450 is not 460 rounded');
  });

  await test('T9 the Reader finds a marked sentence', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../frontend/src/lib/figureNotes.ts'), 'utf8');
    const mod = { exports: {} };
    new Function('module', 'exports', ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(mod, mod.exports);
    const flags = [{ sentence: 'The *purr* is $20\\text{ to }30\\text{ Hz}$ in cats.', reason: 'mismatch', quote: 'q' }];
    assert.equal(mod.exports.figureFlagFor('The purr is $20\\text{ to }30\\text{ Hz}$ in cats.', flags), flags[0]);
    assert.equal(mod.exports.figureFlagFor('The purr is 25 Hz in cats.', flags), null);
    assert.deepEqual(mod.exports.figureFlags({ figure_check: { flagged: flags } }), flags);
    assert.deepEqual(mod.exports.figureFlags(null), []);
    assert.equal(locateSentences('A b [Source 1]. C d.').length, 2);
  });

  console.log(`figure_check_test: ${passed} passed`);
})().catch((err) => { console.error(err); process.exit(1); });
