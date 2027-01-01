'use strict';
/**
 * Export a book as a DunneNote notebook (docs/DUNNENOTE_EXPORT.md).
 *
 * This is an export, not DunneLens's own format: the notebook is a one-way copy for DunneNote
 * users, and DunneLens never reads one back. The book's data comes from the same API snapshots
 * as a .dunnelens bundle (bundleService.collectSnapshots), so the notebook says exactly what
 * the Reader shows.
 *
 * Node decides the content: sections, pages, which sentences link where, what is muted. The
 * `dunnelens-notebook` program (tools/dunnenote-export, built on the dunnenote-format library)
 * writes it within the DunneNote Format's rules and checks the result before it reports success.
 *
 * Notebook layout:
 *   <title>                    meta author, generator; tag "DunneLens"
 *   ├── Lens Reading           one page per Lens chapter: a notice, then the text; after each run
 *   │                          of sentences, a link to the source chapter page (the Reader's
 *   │                          Source chips). Sentences without a source are muted.
 *   └── Original text          one page per source chapter, the text as imported
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const pkg = require('../../package.json'); // backend/package.json: the root one in release builds (build.mjs), kept in step by f_version_sync_test
const lensModel = require('./lensModel');
const { exportDir, safeTitle, freeExportPath } = require('./exportPaths');

const DOC_VERSION = 1;
const BIN_NAME = process.platform === 'win32' ? 'dunnelens-notebook.exe' : 'dunnelens-notebook';
const ROOT = path.resolve(__dirname, '..', '..', '..');
const RUN_TIMEOUT_MS = 5 * 60 * 1000;
const LENS_NOTICE =
  'Lens Reading: written by DunneLens from the original, not the original text. '
  + 'To open the chapter a passage came from, ⌘-click (Ctrl-click on Windows and Linux) the Source link after it. '
  + 'Muted text has no source.';

class NotebookExportError extends Error {
  constructor(message, status = 500, code = 'NOTEBOOK_EXPORT_FAILED') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// ── from the shared model ────────────────────────────────────────────────────

/** Model marks as the notebook's: math is set in a monospace font (DunneNote has no math node yet,
 *  docs/DUNNENOTE_INTEROP_REQUEST.md, 4), a sentence without a source is muted, and the words the
 *  reader added or changed in an edited paragraph are underlined, as in the Reader. */
const NOTEBOOK_MARK = { math: 'mono', unsourced: 'muted', ins: 'underline' };

/** Added to the notice when the book has edited paragraphs with marked words. */
const EDITED_NOTICE = ' In a paragraph ending in (edited), the underlined words are the ones you added or changed.';

function notebookSpans(spans) {
  const out = [];
  for (const sp of spans) {
    if (sp.unsourcedEnd) continue; // the notebook mutes the sentence instead
    if (sp.link) {
      // DunneNote draws a link as one unbreakable piece, so its label stays short; where it points
      // follows as ordinary text, which wraps.
      const { page, chapterTitle, opening } = sp.link;
      const aside = opening ? `(${chapterTitle}: “${opening}”)` : `(${chapterTitle})`;
      out.push({ link: { page }, label: sp.label }, { text: ' ' }, { text: aside, marks: ['em'] });
      continue;
    }
    const marks = sp.marks ? [...new Set(sp.marks.map((m) => NOTEBOOK_MARK[m] || m))] : null;
    out.push({ text: sp.text, ...(marks ? { marks } : {}), ...(sp.href ? { href: sp.href } : {}) });
  }
  return out;
}

function notebookItem(item) {
  return Array.isArray(item) ? notebookSpans(item) : { spans: notebookSpans(item.spans), lists: item.lists.map(notebookBlock) };
}

function notebookBlock(block) {
  if (block.type === 'list') return { ...block, items: block.items.map(notebookItem) };
  const { anchor, codeLine, origin, ...rest } = block; // for the file exports
  const spans = notebookSpans(block.spans);
  // The reader's own paragraphs (docs/LENS_EDITING_AND_ANNOTATIONS.md) are labelled in words.
  if (origin === 'yours') spans.unshift({ text: 'Your words: ', marks: ['em', 'muted'] });
  if (origin === 'quoted') spans.unshift({ text: 'Quoted from the original: ', marks: ['em', 'muted'] });
  if (origin === 'edited') spans.push({ text: ' (edited)', marks: ['em', 'muted'] });
  return { ...rest, spans };
}

/** Text with the Reader's inline markup as notebook spans. */
function inlineSpans(text, marks = []) {
  return notebookSpans(lensModel.inlineSpans(text, marks.map((m) => (m === 'muted' ? 'unsourced' : m))));
}

/** One source canonical block as notebook blocks (the Research view's text, unaltered). */
function sourceBlocks(block) {
  return lensModel.sourceBlocks(block).map(notebookBlock);
}

/** Nested Markdown lists as the notebook nests them (lensModel.nestLists). */
function nestLists(blocks) {
  return lensModel.nestLists(blocks);
}

/**
 * Builds the exporter's document (version 1) from API snapshots.
 * @param {(path: string) => any} lookup  the snapshot for a path, or undefined
 * @param {string} bookId
 */
function buildNotebookDoc(lookup, bookId) {
  const model = lensModel.buildLensModel(lookup, bookId);
  if (!model) throw new NotebookExportError('Book not found.', 404, 'NOTEBOOK_BOOK_NOT_FOUND');
  const { book } = model;
  const generator = `DunneLens ${pkg.version}`;

  const lensPages = model.lens.map((ch) => {
    const blocks = [
      { type: 'heading', level: 1, spans: notebookSpans(lensModel.plainMathSpans(ch.titleSpans)) },
      { type: 'paragraph', spans: [{ text: LENS_NOTICE + (model.stats.editedParagraphs ? EDITED_NOTICE : ''), marks: ['em', 'muted'] }] },
    ];
    const why = lensModel.fallbackNotice(ch);
    if (why) blocks.push({ type: 'paragraph', spans: [{ text: why, marks: ['em', 'muted'] }] });
    blocks.push(...ch.blocks.map(notebookBlock));
    return {
      key: ch.key,
      name: ch.title,
      meta: [['generator', generator], ['dunnelens-kind', 'lens-reading']],
      tags: ['DunneLens/Lens Reading'],
      blocks,
    };
  });
  const sourcePages = model.sources.map((ch) => ({ key: ch.key, name: ch.title, blocks: ch.blocks.map(notebookBlock) }));

  const sections = [];
  if (lensPages.length) sections.push({ name: 'Lens Reading', pages: lensPages });
  if (sourcePages.length) sections.push({ name: 'Original text', pages: sourcePages });
  if (sections.length === 0) {
    throw new NotebookExportError('This book has no text to export yet.', 409, 'NOTEBOOK_EMPTY');
  }
  const notebookMeta = [['generator', generator]];
  if (book.author) notebookMeta.unshift(['author', String(book.author)]);
  return {
    doc: {
      version: DOC_VERSION,
      metaSource: 'enrich:dunnelens',
      notebook: { name: String(book.title || 'Untitled'), meta: notebookMeta, tags: ['DunneLens'] },
      sections,
    },
    stats: model.stats,
  };
}

// ── the exporter program ─────────────────────────────────────────────────────

/**
 * Where `dunnelens-notebook` is: DUNNELENS_NOTEBOOK_BIN, then next to the backend (release builds
 * put it in backend/bin), then the developer build in tools/dunnenote-export.
 */
function exporterPath() {
  const candidates = [
    process.env.DUNNELENS_NOTEBOOK_BIN,
    path.join(__dirname, '..', '..', 'bin', BIN_NAME),
    path.join(ROOT, 'tools', 'dunnenote-export', 'target', 'release', BIN_NAME),
    path.join(ROOT, 'tools', 'dunnenote-export', 'target', 'debug', BIN_NAME),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

/** Runs the exporter on `doc`, writing `outPath`. Resolves with its summary. */
function runExporter(doc, outPath, bin = exporterPath()) {
  if (!bin) {
    return Promise.reject(new NotebookExportError(
      'The DunneNote exporter is not installed. In a development checkout, build it with npm run build:notebook-exporter.',
      503,
      'NOTEBOOK_EXPORTER_MISSING',
    ));
  }
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['--out', outPath], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const out = [];
    const errOut = [];
    const timer = setTimeout(() => child.kill('SIGKILL'), RUN_TIMEOUT_MS);
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => errOut.push(c));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new NotebookExportError(`Could not run the DunneNote exporter: ${e.message}`));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const lines = Buffer.concat(out).toString('utf8').trim().split('\n');
      let result = null;
      try { result = JSON.parse(lines[lines.length - 1] || 'null'); } catch { result = null; }
      if (code === 0 && result?.ok) return resolve(result);
      const why = result?.error
        || (signal ? `it was stopped (${signal})` : Buffer.concat(errOut).toString('utf8').trim().split('\n').pop())
        || `exit code ${code}`;
      return reject(new NotebookExportError(`The DunneNote export failed: ${why}`));
    });
    child.stdin.on('error', () => {}); // the exit status reports what went wrong
    child.stdin.end(JSON.stringify(doc));
  });
}

// ── where it goes ────────────────────────────────────────────────────────────

/** `<dir>/<Title>.dunnenote`, or `<Title> (2).dunnenote`, … : never an existing name. */
function freeNotebookPath(dir, title) {
  const p = freeExportPath(dir, safeTitle(title), '.dunnenote');
  if (!p) throw new NotebookExportError('Too many exports of this book in the folder already.', 409, 'NOTEBOOK_NAME_TAKEN');
  return p;
}

/**
 * Exports one book. `get` is a GET against this server (bundleService.loopbackGet).
 * @returns {Promise<{path: string, name: string, folder: string, pages: number, links: number, stats: object}>}
 */
async function exportNotebook({ bookId, get }) {
  const { collectSnapshots } = require('./bundleService');
  const { snapshots } = await collectSnapshots({ bookId, get, chunks: false });
  const { doc, stats } = buildNotebookDoc((p) => snapshots.get(p), bookId);
  const dir = exportDir();
  const outPath = freeNotebookPath(dir, doc.notebook.name);
  const result = await runExporter(doc, outPath);
  return { path: outPath, name: path.basename(outPath), folder: dir, pages: result.pages, links: result.links, stats };
}

module.exports = {
  buildNotebookDoc,
  exportNotebook,
  runExporter,
  exporterPath,
  freeNotebookPath,
  inlineSpans,
  nestLists,
  sourceBlocks,
  NotebookExportError,
  DOC_VERSION,
  LENS_NOTICE,
};
