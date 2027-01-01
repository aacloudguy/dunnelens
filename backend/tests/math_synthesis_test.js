'use strict';
/**
 * Mathematics kept whole on its way through synthesis (roadmap 5a, 2026-12-05).
 *
 * T1 helpers: maskMath keeps length, protectMath round-trips, unbalancedMath finds stray openers
 * T2 aiNormalizer: <, >, *, _ and line breaks inside mathematics are not read as markup
 * T3 sentence splitters (provenance, synthesis, Reader) never cut inside a formula, and give the
 *    same sentences as before on text without mathematics
 * T4 chunker: a sentence split and an oversized-chunk split never fall inside $$ … $$
 * T5 retry guard: dense mathematics is not placeholder text; an unclosed $$ is a violation
 *    (only with mathCheck), and the retry prompt says why
 * T6 the Markdown fallback cleaner and Lens quoting keep _ and * inside mathematics
 * T7 the synthesis prompt carries the notation rule only when the source has mathematics
 * T8 a formula copied without a brace gets the source's own; nothing else is changed
 *
 * Pure functions and stubs: no DB writes, no sidecar, no model.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../../frontend/node_modules/typescript');

const { maskMath, protectMath, unbalancedMath, restoreBrokenFormulas } = require('../utils/mathSpans');
const aiNormalizer = require('../services/ai/aiNormalizer');
const aiRetryGuard = require('../services/ai/aiRetryGuard');
const markdownParser = require('../services/ingestion/parsers/markdownParser');
const { splitIntoSentences } = require('../services/semantic/provenanceResolver');
const chunker = require('../services/semantic/semanticChunker');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

/** frontend/src/types/domain.ts splitIntoSentences, compiled as the Reader runs it. */
function frontendSplitter() {
  const root = path.join(__dirname, '..', '..');
  const compile = (file) => ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const load = (src, deps) => {
    const module = { exports: {} };
    new Function('module', 'exports', 'require', src)(module, module.exports, (n) => deps[n]);
    return module.exports;
  };
  const math = load(compile('frontend/src/lib/mathSpans.ts'), {});
  return load(compile('frontend/src/types/domain.ts'), { '../lib/mathSpans.ts': math }).splitIntoSentences;
}

const MATH_PARAGRAPH = 'The events satisfy $$P(A). P(B) = P(A \\cap B)$$ for independence. '
  + 'Hence \\(x \\in \\mathbb{R}. 0 < x\\) holds. Finally $y = 1.5$ is the value.';
const MATH_SENTENCES = [
  'The events satisfy $$P(A). P(B) = P(A \\cap B)$$ for independence.',
  'Hence \\(x \\in \\mathbb{R}. 0 < x\\) holds.',
  'Finally $y = 1.5$ is the value.',
];
const PLAIN_CASES = [
  'First sentence. Second sentence! Third? Yes.',
  'Dr. Smith met Mr. Jones. They spoke at 3.30 p.m. about it.',
  'It costs $5. Then $10 more. Done.',
  '最初の文です。次の文です。',
];

async function run() {
  console.log('=== math_synthesis_test.js ===');
  const readerSplit = frontendSplitter();

  await test('T1 helpers', () => {
    const t = 'a $x<y$ b $$\nz\n$$ c';
    assert.equal(maskMath(t).length, t.length);
    assert.equal(maskMath(t), 'a xxxxx b xxxxxxx c');
    const p = protectMath(t);
    assert.equal(p.count, 2);
    assert.ok(!p.text.includes('<') && !p.text.includes('\n'));
    assert.equal(p.restore(p.text), t);
    assert.equal(protectMath('no maths, $5').restore('no maths, $5'), 'no maths, $5');
    assert.deepEqual(unbalancedMath('fine $$a$$ and \\(b\\)'), []);
    assert.deepEqual(unbalancedMath('open $$a and \\[b'), ['$$', '\\[']);
    assert.deepEqual(unbalancedMath('a price of $5'), [], 'a lone $ is a price, not a stray opener');
  });

  await test('T2 aiNormalizer keeps mathematics', () => {
    const blocks = aiNormalizer.normalize([
      'Since $a<b$ and $c>d$, the star $a^*$ is defined. [Source 1]',
      '',
      '$$',
      '- x + y',
      '> z',
      '$$',
      '',
      '## The $x_i$ and $y_*$ heading',
      '',
      '<b>Bold</b> stays bold and $\\langle v \\rangle$ stays whole.',
    ].join('\n'));
    assert.equal(blocks[0].text, 'Since $a<b$ and $c>d$, the star $a^*$ is defined. [Source 1]');
    assert.deepEqual(blocks[1], { type: 'paragraph', text: '$$\n- x + y\n> z\n$$' });
    assert.equal(blocks[2].type, 'heading');
    assert.equal(blocks[2].text, 'The $x_i$ and $y_*$ heading');
    assert.equal(blocks[3].text, '**Bold** stays bold and $\\langle v \\rangle$ stays whole.');
    // Without mathematics the output is what it always was.
    assert.deepEqual(aiNormalizer.normalize('<i>One</i> *two\n\n- a\n- b'),
      [{ type: 'paragraph', text: 'One two' }, { type: 'list', ordered: false, items: ['a', 'b'] }]);
  });

  await test('T3 sentence splitters never cut a formula', () => {
    assert.deepEqual(splitIntoSentences(MATH_PARAGRAPH), MATH_SENTENCES);
    assert.deepEqual(readerSplit(MATH_PARAGRAPH), MATH_SENTENCES);
    const synthesis = require('../services/synthesis/synthesisService');
    const cited = 'We have $$a. B$$ here. [Source 1] Then $x = 2.5$ follows. [Source 2]';
    assert.deepEqual(synthesis.splitSentences(cited),
      ['We have $$a. B$$ here. [Source 1]', 'Then $x = 2.5$ follows. [Source 2]']);
    // Text without mathematics splits exactly as the previous splitter did (stored indices).
    for (const text of PLAIN_CASES) {
      assert.deepEqual(splitIntoSentences(text), splitIntoSentences(text, 2), text);
      assert.deepEqual(readerSplit(text), splitIntoSentences(text), text);
    }
  });

  await test('T4 chunker boundaries stay outside mathematics', () => {
    const groups = chunker.splitBySentences('Intro line. $$\\sum_i x_i.\n\\prod_j y_j$$ closes it. Last one.', 1000);
    assert.equal(groups.length, 1);
    assert.ok(groups[0].includes('$$\\sum_i x_i.\n\\prod_j y_j$$'), groups[0]);
    const Chunker = chunker.constructor;
    const small = new Chunker({ maxChunkChars: 60 });
    const text = 'Alpha beta gamma. $$a. b. c. d. e. f. g. h. i. j. k$$ end. Omega psi chi.';
    const parts = small.enforceMaxChunkSize([{ id: 'c', textContent: text, sequence: 0 }]).map((c) => c.textContent);
    assert.ok(parts.length > 1, 'the chunk was split');
    for (const part of parts) assert.deepEqual(unbalancedMath(part), [], `no half formula: ${part}`);
    assert.equal(parts.join(' '), text);
  });

  await test('T5 retry guard and mathematics', async () => {
    const prose = 'We study these sums carefully today. The identity $$\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}$$ '
      + 'and the integral $$\\int_0^1 x^2 \\, dx = \\frac{1}{3}$$ and $$\\prod_{k} (1 + x_k)$$ '
      + 'give the method for each case we meet in practice here';
    assert.equal(aiRetryGuard.checkStructure(prose, aiRetryGuard.countWords(prose)), true);

    const replies = ['Open $$a + b and never closed. ' + 'Words here. '.repeat(20), 'Closed $$a + b$$ now. ' + 'Words here. '.repeat(20)];
    const prompts = [];
    const result = await aiRetryGuard.executeWithWordCountGuard({
      generateFn: async (p) => { prompts.push(p); return { text: replies[prompts.length - 1] }; },
      prompt: 'P',
      bounds: { targetWords: 40, hardFloor: 10, hardCeiling: 200 },
      structuralCheck: false,
      mathCheck: true,
    });
    assert.equal(prompts.length, 2);
    assert.match(prompts[1], /never closed it/);
    assert.equal(result.violation, false);
    assert.equal(result.text, replies[1]);

    // Without mathCheck (every caller but synthesis) nothing changes.
    let calls = 0;
    const off = await aiRetryGuard.executeWithWordCountGuard({
      generateFn: async () => { calls++; return { text: replies[0] }; },
      prompt: 'P',
      bounds: { targetWords: 40, hardFloor: 10, hardCeiling: 200 },
      structuralCheck: false,
    });
    assert.equal(calls, 1);
    assert.equal(off.violation, false);
  });

  await test('T6 fallback cleaner and Lens quoting keep mathematics', () => {
    assert.equal(markdownParser.cleanInlineMarkdown('Sum $a_i + b_j$ and *stress* and $x^*_k$'),
      'Sum $a_i + b_j$ and stress and $x^*_k$');
    assert.equal(markdownParser.cleanInlineMarkdown('**Bold** _it_ [link](https://example.com)'), 'Bold it link');
    const { shown } = require('../services/lens/lensEditService');
    assert.equal(shown('The *mean* is $\\bar{x}_n = \\frac{1}{n}\\sum x_i$.'),
      'The mean is $\\bar{x}_n = \\frac{1}{n}\\sum x_i$.');
  });

  await test('T7 notation rule only for sources with mathematics', async () => {
    const synthesis = require('../services/synthesis/synthesisService');
    const src = fs.readFileSync(require.resolve('../services/synthesis/synthesisService'), 'utf8');
    assert.match(src, /const sourceHasMath = findMathSpans\(sourceMaterial\)\.length > 0;/);
    assert.match(src, /mathCheck: sourceHasMath/);
    assert.ok(typeof synthesis.splitSentences === 'function');
  });

  await test('T8 a lost brace is restored from the source', () => {
    const formula = '$$\\text{Dental Formula}: \\quad I \\frac{3}{3} \\times 2 = 30 \\text{ teeth}$$';
    const source = [`Adults have these teeth. ${formula} Kittens have fewer.`, 'And $x^{12}$ here.'];
    const fix = (t, s = source) => restoreBrokenFormulas(t, s);
    const lost = `Cats have 30. ${formula.replace('teeth}', 'teeth')} [Source 1] And $x^{12$ too.`;
    assert.deepEqual(fix(lost), { text: `Cats have 30. ${formula} [Source 1] And $x^{12}$ too.`, repaired: 2 });
    assert.equal(fix('A stray $x^{12}}$ one.').text, 'A stray $x^{12}$ one.');
    assert.equal(fix('In \\(x^{12\\) form.').text, 'In \\(x^{12}\\) form.', 'the draft keeps its delimiters');
    // Left alone: balanced, other content, printed braces, and an ambiguous source.
    for (const t of ['Fine $x^{1}2$.', 'Other $x^{13$.', 'Set $\\{a, b\\}$.', 'It costs $5 {or so.', 'No maths.', '']) {
      assert.deepEqual(fix(t), { text: t, repaired: 0 });
    }
    assert.equal(fix('Which $x^{12$?', ['$x^{12}$ and $x^{1}2$']).repaired, 0);
    assert.equal(fix(fix(lost).text).repaired, 0);
    const src = fs.readFileSync(require.resolve('../services/synthesis/synthesisService'), 'utf8');
    assert.equal(src.match(/= restoreFormulas\(/g).length, 3, 'as written, with the added sentences, and after the figure check');
  });

  console.log(`math_synthesis_test: ${passed} passed`);
}

run().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
