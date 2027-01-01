'use strict';
/**
 * Chapter titles without raw markup (frontend/src/lib/titleText.ts, loaded through Node's type
 * stripping).
 *
 * T1 plainTitle: no Markdown or LaTeX signs left in labels, tooltips, the dropdown and the filter
 * T2 plainMath: what has a plain character gets it; the rest keeps its words
 * T3 spokenTitle: Greek letters and squares in formulas are words the voice can say
 * T4 ordinary titles come back unchanged (prices, underscores, lone asterisks, Greek words)
 * T5 the backend's CommonJS copy (backend/utils/titleText.js, for the exports) agrees with the
 *    app's on every case above and on links, figures and mathematics inside emphasis
 * T6 spokenText: the Reader's sentences for read aloud, links, emphasis and formulas of any length
 *    in words (spokenMath), prose with $ and * unchanged
 */

const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

async function run() {
  console.log('=== chapter_title_text_test.js ===');
  const file = path.join(__dirname, '..', '..', 'frontend', 'src', 'lib', 'titleText.ts');
  const { plainTitle, plainMath, spokenTitle, spokenText } = await import(pathToFileURL(file).href);
  const backend = require('../utils/titleText');
  const seen = new Set();
  const same = (fn, cases) => {
    for (const [input] of cases) seen.add(input);
    for (const [input, want] of cases) assert.equal(fn(input), want, JSON.stringify(input));
    console.log('  PASS');
  };

  console.log('T1: plain titles');
  same(plainTitle, [
    ['Part 4: II. The Ghosts of the *Halcyon*', 'Part 4: II. The Ghosts of the Halcyon'],
    ['*Nereid-7* Technical Specifications', 'Nereid-7 Technical Specifications'],
    ['Ridge ($L_2$), Lasso ($L_1$), and Elastic Net', 'Ridge (L₂), Lasso (L₁), and Elastic Net'],
    ['MAE, MSE, RMSE, $R^2$, and Tail Failures', 'MAE, MSE, RMSE, R², and Tail Failures'],
    ['Precision, Recall, $F_\\beta$, ROC-AUC', 'Precision, Recall, Fᵦ, ROC-AUC'],
    ['Hitting a $5\\%$ Optimal Interval', 'Hitting a 5% Optimal Interval'],
    ['The `scikit-learn` **Pipeline** in [the docs](https://example.com)', 'The scikit-learn Pipeline in the docs'],
    ['', ''],
    [null, ''],
    [undefined, ''],
  ]);

  console.log('T2: plain mathematics');
  same(plainMath, [
    ['2 \\times 2', '2 × 2'],
    ['\\phi_{ij}', 'φᵢⱼ'],
    ['x_{\\text{max}}', 'xₘₐₓ'],
    ['30^\\circ\\text{C}', '30°C'],
    ['e^{q}', 'e^q'],
    ['A^{QR}', 'A^(QR)'],
    ['\\frac{a}{b}', 'a/b'],
    ['\\sqrt{2}', '√2'],
    ['\\log n', 'log n'],
    ['x^', 'x^'],
    ['{a', 'a'],
  ]);

  console.log('T3: spoken titles');
  same(spokenTitle, [
    ['Recall, $F_\\beta$, ROC', 'Recall, F beta, ROC'],
    ['RMSE, $R^2$, and more', 'RMSE, R squared, and more'],
    ['Ridge ($L_2$)', 'Ridge (L2)'],
    ['The *Halcyon*', 'The Halcyon'],
  ]);

  console.log('T4: ordinary titles unchanged');
  for (const t of ['Chapter 3: Winter', 'From $5 to $10', 'snake_case names', 'A * alone', 'Λόγος', 'Café — 2nd ed.']) {
    seen.add(t);
    assert.equal(plainTitle(t), t);
    assert.equal(spokenTitle(t), t);
  }
  console.log('  PASS');

  console.log('T6 (before T5, which reuses its cases): spoken sentences');
  assert.equal(spokenTitle, spokenText);
  same(spokenText, [
    ['See [the docs](https://example.com) and `fit()` for **details**.', 'See the docs and fit() for details.'],
    ['The roots are $$x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$$ in general.',
      'The roots are x equals minus b plus or minus the square root of (b squared minus 4ac) all over 2a in general.'],
    ['We minimise $\\sum_{i=1}^{n} (y_i - \\hat{y}_i)^2$ over the data.',
      'We minimise the sum from i equals 1 to n of (y i minus y hat i) squared over the data.'],
    ['Where $\\lambda \\geq 0$ and $x \\in \\mathbb{R}^d$.', 'Where lambda is greater than or equal to 0 and x in R to the power d.'],
    ['Use $e^{-x}$, then $\\frac{a}{b}$.', 'Use e to the power minus x, then a over b.'],
    ['\\(\\alpha\\) inline', 'alpha inline'],
    ['So $d = (a \\cdot b) \\oplus c \\pmod{m(x)}$ and $\\{57\\}$.', 'So d equals (a times b) xor c modulo m(x) and 57.'],
    ['A map: ![The *coast*](map.png)', 'A map: The coast'],
    ['word , word ( x ) and $5 or 3 * 4', 'word , word ( x ) and $5 or 3 * 4'],
    ['', ''],
  ]);

  console.log('T5: both copies agree');
  const more = [
    '**$y = x^2$** and *more*', '[$a*b$](https://example.com) here', '![*A map*](map.png) North',
    '[](https://example.com)', '[local](file.html)', '[mail](mailto:a@example.com)', 'Price \\$5 and $x$',
    '***Both*** ~~gone~~ `code *here*`', 'Ridge ($L_2$)  and   spaces ', '$$\\frac{1}{2}$$ display',
    '\\(\\alpha\\) inline', '[not a link] (x)', '*unclosed', 'a_b_c and $5', '$\\sqrt{x+1}$',
  ];
  for (const t of [...seen, ...more]) {
    assert.equal(backend.plainTitle(t), plainTitle(t), `plainTitle ${JSON.stringify(t)}`);
  }
  for (const t of ['2 \\times 2', '\\phi_{ij}', 'x_{\\text{max}}', 'A^{QR}', '\\frac{a}{b}', '\\log n', 'x^', '{a', 'F_\\beta']) {
    assert.equal(backend.plainMath(t), plainMath(t), `plainMath ${JSON.stringify(t)}`);
  }
  console.log('  PASS');
  console.log('=== chapter_title_text_test.js: all passed ===');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
