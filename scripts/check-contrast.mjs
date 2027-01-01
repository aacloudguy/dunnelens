#!/usr/bin/env node
// Checks WCAG contrast for every theme in frontend/src/styles/tokens.css.
// Port of emir/packages/design/contrast.ts (WCAG 2.x relative luminance).
//
// Rules (emir contrastRules): text 4.5:1, text with contrast on 7:1,
// control outlines and focus 3:1. Day and Night must pass outright. Sepia may
// fail only pairs listed in scripts/contrast-allowlist.json, each with a reason
// that docs/ACCESSIBILITY.md repeats. Exits 1 on any unexpected failure, and on
// any allowlist entry that no longer fails (so the list cannot go stale).
//
// Usage: node scripts/check-contrast.mjs [--verbose]

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOKENS = join(ROOT, 'frontend/src/styles/tokens.css');
const ALLOWLIST = join(ROOT, 'scripts/contrast-allowlist.json');
const verbose = process.argv.includes('--verbose');

const THEMES = ['day', 'night', 'sepia'];

// [foreground, background, kind]. kind: 'text' (4.5 / 7) or 'ui' (3).
const TEXT_ON_SURFACES = ['ink', 'ink-muted', 'ink-light', 'brand', 'accent', 'accent-ink',
  'accent-2', 'accent-3', 'accent-4', 'neon-red', 'ok', 'warn', 'err'];
const SURFACES = ['bg', 'surface', 'panel', 'subtle'];
const PAIRS = [
  ...TEXT_ON_SURFACES.flatMap((fg) => SURFACES.map((bg) => [fg, bg, 'text'])),
  ['ink', 'accent-wash', 'text'],
  ['accent-ink', 'accent-wash', 'text'],
  ['chip-ink', 'chip-bg', 'text'],
  ['on-brand', 'brand', 'text'],
  ['on-accent', 'accent', 'text'],
  ['on-status', 'ok', 'text'],
  ['on-status', 'warn', 'text'],
  ['on-status', 'err', 'text'],
  ['btn-main-text', 'btn-main-top', 'text'],
  ['btn-main-text', 'btn-main-bottom', 'text'],
  ['btn-steel-text', 'btn-steel-top', 'text'],
  ['btn-steel-text', 'btn-steel-bottom', 'text'],
  ['ink', 'tile-top', 'text'],
  ['ink', 'tile-bottom', 'text'],
  ['ink', 'well', 'text'],
  ['ink-muted', 'well', 'text'],
  ...SURFACES.map((bg) => ['line-strong', bg, 'ui']),
  ...SURFACES.map((bg) => ['focus', bg, 'ui']),
  ['line-strong', 'well', 'ui'],
  // House style (Phase 4): the navy chrome band, list selection, achromatic focus.
  ['chrome-text', 'chrome', 'text'],
  ['chrome-muted', 'chrome', 'text'],
  ['chrome-text', 'chrome-hover', 'text'],
  ['chrome-focus', 'chrome', 'ui'],
  ['chrome-main-text', 'chrome-main-top', 'text'],
  ['chrome-main-text', 'chrome-main-bottom', 'text'],
  ['chrome-main-bottom', 'chrome', 'ui'],
  ['chrome-focus', 'chrome-hover', 'ui'],
  // --chrome-line is a decorative divider (WCAG 1.4.11 exempts it); toolbar controls carry icon + label.
  ['select-ink', 'select-wash', 'text'],
  ['ink-muted', 'select-wash', 'text'],
  ['select-bar', 'select-wash', 'ui'],
  ['select-bar', 'surface', 'ui'],
  ['focus', 'select-wash', 'ui'],
  ['focus', 'well', 'ui'],
  // A pale area that is not a selection.
  ['ink', 'tint', 'text'],
  ['ink-muted', 'tint', 'text'],
  ['select-bar', 'tint', 'ui'],
  // Highlights (chunk 4b): the Lens text, sourced and unsourced, must stay readable on each.
  ...['yellow', 'green', 'blue', 'pink', 'purple'].flatMap((c) => [['ink', `hl-${c}`, 'text'], ['ink-muted', `hl-${c}`, 'text']]),
];

// The high-contrast look has a solid selection: everything on it takes --select-ink (high-contrast.css),
// so the pairs of the pale selection do not occur, and the fill itself must stand out from its ground.
const NOT_IN_CONTRAST = new Set(['ink-muted|select-wash', 'select-bar|select-wash', 'focus|select-wash']);
const CONTRAST_PAIRS = [
  ...[...SURFACES, 'chrome'].map((bg) => ['select-wash', bg, 'ui']),
  ['chrome-line', 'chrome', 'ui'],
];

export function parseColor(value) {
  const v = value.trim();
  let m = v.match(/^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})$/);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  m = v.match(/^#([0-9a-f]{6})$/i);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  return null; // rgba(), transparent, lengths: not checked
}

function channel(c) {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminance([r, g, b]) {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Returns { "<selector>": { name: value } } for each rule block.
export function parseBlocks(css) {
  const blocks = {};
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(noComments))) {
    const vars = {};
    for (const decl of m[2].split(';')) {
      const d = decl.match(/^\s*--([a-z0-9-]+)\s*:\s*(.+?)\s*$/s);
      if (d) vars[d[1]] = d[2];
    }
    for (const sel of m[1].split(',').map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean)) {
      blocks[sel] = { ...(blocks[sel] || {}), ...vars };
    }
  }
  return blocks;
}

export function resolveTheme(blocks, theme, contrastMore) {
  const base = blocks[`[data-theme='${theme}']`];
  if (!base) throw new Error(`tokens.css has no [data-theme='${theme}'] block`);
  const vars = { ...(blocks[':root'] || {}), ...base };
  if (contrastMore) Object.assign(vars, blocks[`[data-theme='${theme}'][data-contrast='more']`] || {});
  return vars;
}

function main() {
  const blocks = parseBlocks(readFileSync(TOKENS, 'utf8'));
  const allow = JSON.parse(readFileSync(ALLOWLIST, 'utf8')).entries;
  const allowKey = (e) => `${e.theme}|${e.contrast ? 'more' : 'standard'}|${e.fg}|${e.bg}`;
  const allowed = new Map(allow.map((e) => [allowKey(e), e]));
  for (const e of allow) {
    if (e.theme !== 'sepia') throw new Error(`allowlist: only sepia may have exceptions (${allowKey(e)})`);
    if (!e.reason) throw new Error(`allowlist: ${allowKey(e)} needs a reason`);
  }

  const failures = [];
  const usedAllow = new Set();
  let checked = 0;

  for (const theme of THEMES) {
    for (const more of [false, true]) {
      const vars = resolveTheme(blocks, theme, more);
      const label = `${theme}${more ? '+contrast' : ''}`;
      if (more && vars.chrome !== vars.bg) failures.push(`${label}: the band (--chrome) must be the plain ground (--bg)`);
      const pairs = more ? [...PAIRS.filter(([fg, bg]) => !NOT_IN_CONTRAST.has(`${fg}|${bg}`)), ...CONTRAST_PAIRS] : PAIRS;
      for (const [fg, bg, kind] of pairs) {
        if (!(fg in vars) || !(bg in vars)) {
          failures.push(`${label}: missing token --${!(fg in vars) ? fg : bg}`);
          continue;
        }
        const a = parseColor(vars[fg]);
        const b = parseColor(vars[bg]);
        if (!a || !b) {
          failures.push(`${label}: --${!a ? fg : bg} is not a solid colour (${!a ? vars[fg] : vars[bg]})`);
          continue;
        }
        const need = kind === 'ui' ? 3 : more ? 7 : 4.5;
        const ratio = contrast(a, b);
        checked++;
        const key = `${theme}|${more ? 'more' : 'standard'}|${fg}|${bg}`;
        const line = `${label.padEnd(16)} ${fg.padEnd(15)} on ${bg.padEnd(17)} ${ratio.toFixed(2).padStart(5)}:1 (needs ${need})`;
        if (ratio >= need) {
          if (verbose) console.log(`  ok   ${line}`);
          continue;
        }
        if (allowed.has(key)) {
          usedAllow.add(key);
          console.log(`  allow ${line} - ${allowed.get(key).reason}`);
          continue;
        }
        failures.push(line);
      }
    }
  }

  for (const key of allowed.keys()) {
    if (!usedAllow.has(key)) failures.push(`allowlist entry no longer fails, remove it: ${key}`);
  }

  if (failures.length) {
    console.error(`check-contrast: ${failures.length} failure(s)`);
    for (const f of failures) console.error(`  FAIL ${f}`);
    process.exit(1);
  }
  console.log(`check-contrast: ${checked} pairs pass (${usedAllow.size} documented sepia exception(s))`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
