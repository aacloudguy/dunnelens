#!/usr/bin/env node
// House-style gate (Phase 4, DunneCorp UI standard sections 2 and 7). Fails when:
//   - any frontend source imports an icon package instead of components/ui/icons;
//   - a source file uses a hex colour, a Tailwind palette colour class, or CSS upper-casing.
// Since Phase 4.6 every frontend source file is in scope; EXEMPT lists the files whose colours are data.
//
// Usage: node scripts/check-ui-literals.mjs [--verbose]

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'frontend/src');

// Phase 4 migrated the whole frontend: every source file is checked. Exemptions are data, not UI colour.
export const MIGRATED = ['.'];

const ICON_PACKAGES = /from\s+['"](lucide-react|react-icons[^'"]*|@heroicons\/[^'"]+|@tabler\/icons[^'"]*)['"]/;
const HEX = /#[0-9a-fA-F]{3,8}\b/;
// Upper case is written in code, never produced by CSS (standard section 1: CSS gets Turkish i/İ wrong).
const UPPER = /\buppercase\b|text-transform:\s*uppercase/;
const PALETTE = /\b(?:bg|text|border|ring|fill|stroke|from|to|via|outline|divide|shadow)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black)(?:-\d{2,3})?\b/;

function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|css)$/.test(f)) out.push(p);
  }
  return out;
}

const isMigrated = (rel) => MIGRATED.some((m) => m === '.' || rel === m || rel.startsWith(`${m}/`));
// Colour data, not UI colour: the token source itself, the theme picker's preview swatches,
// and the generated cover artwork palettes.
const EXEMPT = [
  'styles/tokens.css',
  'store/useThemeStore.ts',
  'components/library/coverPalettes.ts',
];

const failures = [];
for (const file of walk(SRC)) {
  const rel = relative(SRC, file);
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (ICON_PACKAGES.test(line)) failures.push(`${rel}:${i + 1} imports an icon package; use components/ui/icons`);
    if (!isMigrated(rel) || EXEMPT.includes(rel)) return;
    const code = line.replace(/\/\/.*$|\/\*.*?\*\//g, '');
    if (HEX.test(code)) failures.push(`${rel}:${i + 1} hex colour in a migrated file: ${line.trim().slice(0, 90)}`);
    if (UPPER.test(code)) failures.push(`${rel}:${i + 1} CSS upper-casing; write the upper case in code`);
    if (PALETTE.test(code)) failures.push(`${rel}:${i + 1} Tailwind palette class in a migrated file: ${line.trim().slice(0, 90)}`);
  });
}

if (failures.length) {
  console.error(`check-ui-literals: ${failures.length} failure(s)`);
  for (const f of failures) console.error(`  FAIL ${f}`);
  process.exit(1);
}
console.log(`check-ui-literals: no icon packages; no hex or palette colours outside ${EXEMPT.length} exempt data files`);
