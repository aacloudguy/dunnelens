'use strict';
/**
 * Every formula in the sample books is typeset by KaTeX with the app's extra commands
 * (frontend/src/lib/mathMacros.ts). `\symbfit` used to show in red: KaTeX does not know the
 * commands of the unicode-math package.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const FRONTEND = path.join(__dirname, '../../frontend');
const SAMPLES = path.join(FRONTEND, 'public/samples/md');
const load = (p) => import(pathToFileURL(path.join(FRONTEND, p)));

(async () => {
  const katex = (await load('node_modules/katex/dist/katex.mjs')).default;
  const { mathMacros } = await load('src/lib/mathMacros.ts');
  const { findMathSpans } = await load('src/lib/mathSpans.ts');
  const render = (latex, displayMode = false) => katex.renderToString(latex, {
    displayMode, throwOnError: true, strict: 'ignore', output: 'html', macros: mathMacros(), maxSize: 50, maxExpand: 500,
  });

  for (const command of Object.keys(mathMacros())) render(`${command}{A}`);
  console.log('  ✓ every extra command renders');

  for (const bold of ['\\symbfit{\\epsilon}', '\\symbf{\\epsilon}', '\\symbfit{\\Sigma}', '\\symbfit{x}']) {
    assert.match(render(bold), /class="mord (boldsymbol|mathbf)"/, `${bold} is bold`);
  }
  console.log('  ✓ the bold commands stay bold, lowercase Greek included');

  const first = mathMacros();
  katex.renderToString('\\gdef\\symbfit#1{oops}\\symbfit{x}', { macros: first });
  assert.strictEqual(mathMacros()['\\symbfit'], '\\boldsymbol{#1}');
  console.log('  ✓ a formula that redefines a command does not change the next one');

  let total = 0;
  for (const file of fs.readdirSync(SAMPLES).filter((f) => f.endsWith('.md'))) {
    for (const span of findMathSpans(fs.readFileSync(path.join(SAMPLES, file), 'utf8'))) {
      total += 1;
      assert.doesNotThrow(() => render(span.body, span.display), `${file}: ${span.body.slice(0, 120)}`);
    }
  }
  assert.ok(total > 2500, `formulas found: ${total}`);
  console.log(`  ✓ all ${total} formulas of the sample books render`);
})().catch((err) => { console.error('✗ FAILED:', err); process.exit(1); });
