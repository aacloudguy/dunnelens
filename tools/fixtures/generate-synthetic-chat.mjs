#!/usr/bin/env node
/**
 * Generates backend/tests/fixtures/corpus/08-edge-cases/chat_11-slice.md:
 * a fully synthetic, deterministic chat-log fixture (no real people, paths or projects).
 *
 * It mirrors the markdown shape the corpus gate exercises: "## Turn N" headings,
 * long prose turns, bullet/numbered lists, fenced code with '#' comment lines,
 * tables and dashed separator lines. Same seed -> byte-identical output.
 *
 * Usage: node tools/fixtures/generate-synthetic-chat.mjs [outPath]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = process.argv[2] || path.join(ROOT, 'backend', 'tests', 'fixtures', 'corpus', '08-edge-cases', 'chat_11-slice.md');
const TARGET_WORDS = 37000;

// Mulberry32: tiny deterministic PRNG.
let seed = 0x5eed1234;
function rand() {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const range = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

const SUBJECTS = ['the planting calendar', 'the soil sensor importer', 'the watering scheduler', 'the seed inventory', 'the frost alert service', 'the harvest log', 'the companion-planting matrix', 'the greenhouse dashboard', 'the compost tracker', 'the plot layout editor'];
const VERBS = ['should validate', 'needs to cache', 'must reconcile', 'can safely batch', 'ought to debounce', 'has to serialise', 'will eventually index', 'should never mutate', 'must stream', 'can lazily load'];
const OBJECTS = ['every sensor reading', 'the nightly export', 'each bed configuration', 'the weather forecast payload', 'user-entered notes', 'the frost threshold table', 'imported CSV rows', 'the schedule snapshot', 'all pending reminders', 'the irrigation queue'];
const CLAUSES = ['before the next sync window opens', 'without blocking the UI thread', 'so that retries stay idempotent', 'while keeping memory flat', 'because the device clock can drift', 'unless the user has opted out', 'after the migration has finished', 'in a single transaction', 'with a bounded worker pool', 'so the audit trail remains complete'];
const OPENERS = ['Good question.', 'Let me restate the goal first.', 'Here is how I would approach it.', 'Short answer: yes, with one caveat.', 'I checked the previous notes.', 'Two things are getting mixed together here.', 'Agreed, and there is a subtle edge case.', 'Before changing anything, consider the invariant.', 'This is the part that usually goes wrong.', 'Let us slow down and verify the assumption.'];
const USER_ASKS = ['Can we make the importer resumable?', 'Why does the scheduler fire twice after a restart?', 'Should frost alerts be stored or recomputed?', 'How do we test the layout editor without a browser?', 'Is it safe to batch sensor writes?', 'What is the cleanest way to version the export format?', 'Can the dashboard work offline for a week?', 'How should we handle duplicate seed entries?', 'Do we need a migration for the new harvest fields?', 'What is a sensible retry policy for the weather API?'];
const LANGS = ['js', 'bash', 'json', 'python', 'sql'];

function sentence() {
  return `${pick(SUBJECTS).replace(/^./, (c) => c.toUpperCase())} ${pick(VERBS)} ${pick(OBJECTS)} ${pick(CLAUSES)}.`;
}
function paragraph() {
  const n = range(3, 7);
  return Array.from({ length: n }, sentence).join(' ');
}
function bulletList() {
  return Array.from({ length: range(3, 6) }, () => `- ${sentence()}`).join('\n');
}
function numberedList() {
  return Array.from({ length: range(3, 6) }, (_, i) => `${i + 1}. ${sentence()}`).join('\n');
}
function table() {
  const rows = Array.from({ length: range(3, 5) }, (_, i) =>
    `| ${pick(SUBJECTS)} | ${pick(['ok', 'pending', 'blocked', 'done'])} | ${range(1, 99)} | ${pick(CLAUSES)} |`);
  return ['| Component | Status | Count | Note |', '| :--- | :--- | ---: | :--- |', ...rows].join('\n');
}
function codeBlock() {
  const lang = pick(LANGS);
  const comment = lang === 'js' || lang === 'sql' ? (lang === 'sql' ? '--' : '//') : '#';
  const lines = [];
  for (let i = 0; i < range(4, 10); i++) {
    if (rand() < 0.3) lines.push(`${comment} ${pick(CLAUSES)}`);
    else if (lang === 'bash') lines.push(`garden-cli ${pick(['sync', 'export', 'check', 'import'])} --bed ${range(1, 40)} --dry-run`);
    else if (lang === 'json') lines.push(`  "${pick(['bed', 'sensor', 'threshold', 'interval'])}_${i}": ${range(0, 500)},`);
    else if (lang === 'python') lines.push(`reading_${i} = normalise(raw[${i}], unit="${pick(['c', 'kpa', 'lux'])}")`);
    else if (lang === 'sql') lines.push(`SELECT id, bed_id FROM readings WHERE value > ${range(1, 90)};`);
    else lines.push(`const step${i} = await scheduler.${pick(['plan', 'queue', 'flush', 'verify'])}(${range(1, 64)});`);
  }
  if (lang === 'json') return '```json\n{\n' + lines.join('\n').replace(/,$/, '') + '\n}\n```';
  // Bare '#' headings inside a fence must not be treated as document headings.
  if (lang === 'bash') lines.push('# Confirm clean state');
  return '```' + lang + '\n' + lines.join('\n') + '\n```';
}
const separator = () => '-'.repeat(60);
const BLOCKS = [paragraph, paragraph, paragraph, bulletList, numberedList, table, codeBlock, codeBlock];

const TURN_TITLES = ['Project Kickoff and Scope', 'Importer Reliability', 'Scheduler Correctness Review', 'Release Readiness Checklist'];
const countWords = (s) => (s.match(/\S+/g) || []).length;

const parts = [];
let words = 0;
const perTurn = Math.ceil(TARGET_WORDS / TURN_TITLES.length);
TURN_TITLES.forEach((title, t) => {
  parts.push(`## Turn ${t + 1}: ${title}`);
  let turnWords = 0;
  while (turnWords < perTurn) {
    const exchange = [`**User:** ${pick(USER_ASKS)} ${sentence()}`, `**Assistant:** ${pick(OPENERS)} ${paragraph()}`];
    for (let b = 0; b < range(2, 5); b++) exchange.push(pick(BLOCKS)());
    if (rand() < 0.25) exchange.push(separator());
    const chunk = exchange.join('\n\n');
    parts.push(chunk);
    turnWords += countWords(chunk);
  }
  words += turnWords;
});

fs.writeFileSync(OUT, parts.join('\n\n') + '\n');
console.log(`Wrote ${OUT} (${words} words, synthetic)`);
