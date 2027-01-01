'use strict';
/**
 * Model blocks as XHTML, for the EPUB (one file per chapter) and the PDF (one document). The
 * markup is the same in both; only where a Source link points differs (`hrefFor`).
 */

const fs = require('node:fs');
const path = require('node:path');

const { plainMathSpans } = require('../lensModel');
const { STALE, distilledBlocks } = require('./common');

const CSS = fs.readFileSync(path.join(__dirname, 'lens.css'), 'utf8');

/** XML text: escaped, without the control characters XML 1.0 forbids. */
function esc(text) {
  return String(text ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const HL_COLOURS = new Set(['yellow', 'green', 'blue', 'pink', 'purple']);
const HL_FONTS = new Set(['reading', 'italic', 'sans', 'display', 'mono']);

const TAGS = [
  ['strong', 'strong'],
  ['em', 'em'],
  ['strike', 'del'],
  ['ins', 'ins'], // words the reader added or changed in an edited paragraph
];

function textSpan(sp) {
  const marks = sp.marks || [];
  let out = esc(sp.text).replace(/\n/g, '<br/>');
  if (marks.includes('math')) out = `<code class="math">${out}</code>`;
  else if (marks.includes('mono')) out = `<code>${out}</code>`;
  for (const [m, tag] of TAGS) if (marks.includes(m)) out = `<${tag}>${out}</${tag}>`;
  if (sp.href) out = `<a href="${esc(sp.href)}">${out}</a>`;
  if (marks.includes('unsourced')) out = `<span class="unsourced">${out}</span>`;
  // The reader's highlight (chunk 4b): its colour, and its typeface as a generic family.
  if (sp.highlight) out = `<span class="hl hl-${HL_COLOURS.has(sp.highlight.colour) ? sp.highlight.colour : 'yellow'} f-${HL_FONTS.has(sp.highlight.font) ? sp.highlight.font : 'reading'}">${out}</span>`;
  return out;
}

/**
 * @typedef {object} Ctx
 * @property {boolean} includeOriginal
 * @property {(page: string, anchor: string|null) => string} hrefFor  where a Source link goes
 */

function spansHtml(spans, ctx) {
  let out = '';
  for (const sp of spans) {
    if (sp.unsourcedEnd) out += '<span class="dagger">†</span>';
    else if (sp.noteRef) out += `<sup class="noteref"><a id="ref-${sp.noteRef}" href="#note-${sp.noteRef}">${sp.noteRef}</a></sup>`;
    else if (sp.link) {
      const { page, anchor, chapterTitle, para } = sp.link;
      out += ctx.includeOriginal
        ? `<a class="src" href="${esc(ctx.hrefFor(page, anchor))}" title="${esc(chapterTitle)}">${esc(sp.label)}</a>`
        : `<span class="src">(Source: ${esc(chapterTitle)}${para ? `, ¶${para}` : ''})</span>`;
    } else if (sp.lensLink) out += `<a class="src" href="${esc(ctx.hrefFor(sp.lensLink.page, sp.lensLink.anchor))}">${esc(sp.label)}</a>`;
    else if (sp.anchorHere) out += `<a id="${esc(sp.anchorHere)}"></a>`;
    else out += textSpan(sp);
  }
  return out;
}

function listHtml(list, ctx) {
  const tag = list.ordered ? 'ol' : 'ul';
  const start = list.ordered && list.start > 1 ? ` start="${list.start}"` : '';
  const items = list.items.map((item) => {
    if (Array.isArray(item)) return `<li>${spansHtml(item, ctx)}</li>`;
    return `<li>${spansHtml(item.spans, ctx)}${item.lists.map((l) => listHtml(l, ctx)).join('')}</li>`;
  });
  return `<${tag}${start}>${items.join('')}</${tag}>`;
}

/** @param {number} shift  added to heading levels (chapter headings are h2 or h1) */
function blocksHtml(blocks, ctx, shift) {
  const out = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i];
    if (b.codeLine) {
      const lines = [];
      while (i < blocks.length && blocks[i].codeLine) {
        lines.push(esc(blocks[i].spans.map((s) => s.text).join('')));
        i += 1;
      }
      i -= 1;
      out.push(`<pre><code>${lines.join('\n')}</code></pre>`);
    } else if (b.type === 'heading') {
      const h = Math.min(6, b.level + shift);
      out.push(`<h${h}>${spansHtml(b.spans, ctx)}</h${h}>`);
    } else if (b.type === 'list') {
      out.push(listHtml(b, ctx));
    } else {
      let html = spansHtml(b.spans, ctx);
      if (!html.trim()) continue;
      // The reader's own paragraphs (docs/LENS_EDITING_AND_ANNOTATIONS.md).
      if (b.origin === 'yours') html += ' <span class="yours-mark">‡</span>';
      if (b.origin === 'edited') html += ' <span class="edited">(edited)</span>';
      const cls = [b.align === 'center' ? 'sep' : '', b.origin === 'yours' ? 'yours' : ''].filter(Boolean).join(' ');
      const attrs = [b.anchor && ctx.includeOriginal ? ` id="${b.anchor}"` : '', cls ? ` class="${cls}"` : ''].join('');
      out.push(b.origin === 'quoted' ? `<blockquote class="quoted"><p${attrs}>${html}</p></blockquote>` : `<p${attrs}>${html}</p>`);
    }
  }
  return out.join('\n');
}

/** A chapter's notes, after its text (chunk 4b). */
function notesHtml(notes) {
  if (!notes || !notes.length) return '';
  const items = notes.map(({ n, note }) => `<p class="note" id="note-${n}"><a href="#ref-${n}">${n}.</a> ${esc(note).replace(/\n/g, '<br/>')}</p>`);
  return `<div class="notes">\n<h3>Your notes</h3>\n${items.join('\n')}\n</div>`;
}

/** A chapter's distilled version, under its heading. */
function distilledHtml(ch, ctx) {
  return [ch.distilled.stale ? `<p class="notice">${esc(STALE)}</p>` : '', blocksHtml(distilledBlocks(ch.distilled), ctx, 1)].filter(Boolean).join('\n');
}

/** An id for the heading of a chapter's distilled version. */
const distilledId = (key) => `facts-${chapterId(key)}`;

/** Highlights whose words are no longer in the Lens Reading. */
function unplacedHtml(unplaced, { title, text }) {
  if (!unplaced || !unplaced.length) return '';
  const items = unplaced.map((u) => [
    u.chapterTitle ? `<p class="src">${esc(u.chapterTitle)}</p>` : '',
    `<blockquote class="unplaced"><p>${esc(u.quote).replace(/\n/g, '<br/>')}</p></blockquote>`,
    u.note ? `<p>${esc(u.note).replace(/\n/g, '<br/>')}</p>` : '',
  ].filter(Boolean).join('\n'));
  return `<h2>${esc(title)}</h2>\n<p class="notice">${esc(text)}</p>\n${items.join('\n')}`;
}

/** An id for a chapter's heading, from its model key (`lens:12`, `src:34`). */
function chapterId(key) {
  return `ch-${String(key).replace(/[^A-Za-z0-9_-]/g, '-')}`;
}

/** A chapter heading's words: its emphasis, and formulas in ordinary characters (L₂, R²). */
function titleHtml(ch) {
  return spansHtml(plainMathSpans(ch.titleSpans || [{ text: ch.title }]), {});
}

module.exports = { esc, titleHtml, spansHtml, blocksHtml, notesHtml, unplacedHtml, distilledHtml, distilledId, chapterId, CSS };
