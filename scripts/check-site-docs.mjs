#!/usr/bin/env node
// Checks the website documentation in docs/site/dunnelens/ against the rules the
// DunneCorp site applies to every product's docs (DunneCorp tests/docs.test.ts and
// lib/docs.ts). The pages are written here and copied to the site's
// content/docs/dunnelens/ when DunneLens is published there; this keeps them
// publishable in the meantime.
//
//   node scripts/check-site-docs.mjs
//
// Keep the rules in step with the DunneCorp site when it changes them.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'site');
const PRODUCT = 'dunnelens';
const PRODUCT_DIR = path.join(ROOT, PRODUCT);

const GROUP_ORDER_KEYS = ['title', 'description', 'group'];
const STATUS = new Set(['shipped', 'in-progress', 'planned']);
const KIND = new Set(['guide', 'tutorial']);
const LEVEL = new Set(['Beginner', 'Intermediate', 'Advanced']);

// The site's banned list ("never advertises withdrawn, unreleased or internal things"),
// plus this repo's own rules: no upstream names (CLAUDE.md, NOTICE.md) and no
// developer-only addresses in user docs.
const BANNED = [
  /\bLLC\b/,
  /Williams Cloud/i,
  /DunneForge/i,
  /\/Volumes\//,
  /[\w.+-]+@[\w-]+\.[a-z]{2,}/i,
  /\bAzure\b/,
  /\bGCS\b|Google Cloud Storage/,
  /\biPad\b|\bAndroid\b/,
  /Neo4j/i,
  /Writing Runs/,
  /AI algorithm/i,
  // DunneLens's own
  // The upstream prefix, spelled out of pieces so this file doesn't carry the name.
  new RegExp(`\\b${['O', 'm', 'n', 'i'].join('')}`),
  /127\.0\.0\.1:\d|localhost:(3000|5173|8765)/,
  ...privateTerms(),
];

/** Names of the maintainers' own machines and the like, one per line in the gitignored .private-terms. */
function privateTerms() {
  const file = new URL('../.private-terms', import.meta.url);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean)
    .map((l) => new RegExp(l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
}

function slugify(text) {
  return text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-');
}

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) return walk(full);
    return d.name.endsWith('.mdx') ? [full] : [];
  });
}

// Small YAML subset: the site's frontmatter is flat `key: value` lines.
function frontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return null;
  const out = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([a-zA-Z]+):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (/^".*"$|^'.*'$/.test(v)) v = v.slice(1, -1);
    else if (/^-?\d+(\.\d+)?$/.test(v)) v = Number(v);
    else if (v === 'true' || v === 'false') v = v === 'true';
    out[kv[1]] = v;
  }
  return out;
}

const prose = (text) => text.replace(/^---[\s\S]*?---/, '').replace(/```[\s\S]*?```/g, '');

const errors = [];
const fail = (where, msg) => errors.push(`${where}: ${msg}`);

const files = walk(PRODUCT_DIR);
if (files.length === 0) fail(PRODUCT_DIR, 'no .mdx pages');

const docs = files.map((file) => {
  const id = path.relative(PRODUCT_DIR, file).replace(/\.mdx$/, '').split(path.sep).join('/');
  const href = id === 'overview' ? `/docs/${PRODUCT}` : `/docs/${PRODUCT}/${id}`;
  const text = fs.readFileSync(file, 'utf8');
  return { id, href, text, meta: frontmatter(text) };
});

for (const d of docs) {
  const m = d.meta;
  if (!m) { fail(d.href, 'no frontmatter'); continue; }
  for (const k of GROUP_ORDER_KEYS) if (typeof m[k] !== 'string' || !m[k]) fail(d.href, `frontmatter ${k} missing`);
  if (m.order !== undefined && typeof m.order !== 'number') fail(d.href, 'order is not a number');
  if (m.status !== undefined && !STATUS.has(m.status)) fail(d.href, `bad status ${m.status}`);
  if (m.kind !== undefined && !KIND.has(m.kind)) fail(d.href, `bad kind ${m.kind}`);
  if (m.level !== undefined && !LEVEL.has(m.level)) fail(d.href, `bad level ${m.level}`);
  if (m.kind === 'tutorial' && (!m.duration || !m.level)) fail(d.href, 'tutorial needs duration and level');
  if (m.kind === 'tutorial' && !d.id.startsWith('tutorials/')) fail(d.href, 'tutorials live under tutorials/');
}

if (!docs.some((d) => d.id === 'overview')) fail(PRODUCT, 'no overview.mdx');
if (!docs.some((d) => d.meta?.kind === 'tutorial')) fail(PRODUCT, 'no tutorial');

// Internal links and #anchors.
const byHref = new Map(docs.map((d) => [d.href, d]));
const anchorsOf = (d) =>
  new Set([...prose(d.text).matchAll(/^#{2,4}\s+(.+)$/gm)].map((m) => slugify(m[1].replace(/[`*_]/g, ''))));
for (const d of docs) {
  for (const [, target] of prose(d.text).matchAll(/\]\((\/docs\/[^)\s]*)\)/g)) {
    const [pathname, anchor] = target.split('#');
    if (!pathname.startsWith(`/docs/${PRODUCT}`)) continue; // other products: checked on the site
    const page = byHref.get(pathname);
    if (!page && !pathname.endsWith('/tutorials')) fail(d.href, `broken link ${target}`);
    else if (page && anchor && !anchorsOf(page).has(anchor)) fail(d.href, `broken anchor ${target}`);
  }
  // Relative or repo links (docs/FOO.md) would not resolve on the site.
  for (const [, target] of prose(d.text).matchAll(/\]\(([^)\s]+)\)/g)) {
    if (!/^(\/|https?:\/\/|#)/.test(target)) fail(d.href, `link must be a site path or https: ${target}`);
  }
}

// MDX-unsafe characters in prose.
for (const d of docs) {
  const body = prose(d.text).replace(/`[^`\n]*`/g, '');
  const stray = body.replace(/<\/?(Steps|Callout)[^>]*>/g, '').match(/[{}]|<(?!-)/g);
  if (stray) fail(d.href, `raw ${[...new Set(stray)].join(' ')} in prose (MDX would choke)`);
  for (const [, type] of body.matchAll(/<Callout\s+type="([^"]*)"/g)) {
    if (!['note', 'tip', 'warning'].includes(type)) fail(d.href, `Callout type ${type}`);
  }
}

// Banned terms.
for (const d of docs) {
  const body = prose(d.text);
  for (const re of BANNED) if (re.test(body)) fail(d.href, `matches banned ${re}`);
}

if (errors.length) {
  console.error(`check-site-docs: ${errors.length} problem(s)`);
  for (const e of errors) console.error(`  ${e}`);
  process.exit(1);
}
console.log(`check-site-docs: ${docs.length} pages OK (${docs.filter((d) => d.meta.kind === 'tutorial').length} tutorials)`);
