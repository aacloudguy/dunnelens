'use strict';
/**
 * The Lens Reading as one Markdown file (docs/LENS_EXPORT.md). CommonMark plus `~~strike~~`;
 * mathematics stays as written (`$…$`), and a sentence with no source ends in †.
 */

const { notices, PARTS, UNPLACED, STALE, distilledBlocks, distilledChapters } = require('./common');
const { fallbackNotice } = require('../lensModel');

/** Backslash-escapes what Markdown would read as markup (CommonMark escapes any ASCII punctuation). */
function escapeText(text) {
  return String(text)
    .replace(/[\\`*_[\]<>#~$|]/g, '\\$&')
    .replace(/^(\s*)([-+=])(?=\s|$)/gm, '$1\\$2')
    .replace(/^(\s*\d+)([.)])(?=\s|$)/gm, '$1\\$2');
}

const WRAP = { strong: '**', em: '*', strike: '~~' };

function codeSpan(text) {
  const runs = String(text).match(/`+/g) || [];
  const fence = '`'.repeat(Math.max(0, ...runs.map((r) => r.length)) + 1);
  const pad = /^`|`$/.test(text) ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function linkTarget(url) {
  return /[\s()<>]/.test(url) ? `<${url.replace(/[<>]/g, encodeURIComponent)}>` : url;
}

/** One text span: whitespace stays outside its delimiters, or Markdown would not see them. */
function textSpan(sp) {
  const marks = sp.marks || [];
  if (marks.includes('math')) {
    const m = marks.includes('ins') ? `<ins>${sp.text}</ins>` : sp.text;
    return sp.highlight ? `<mark>${m}</mark>` : m;
  }
  const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(sp.text);
  if (!core) return sp.text;
  let out = marks.includes('mono') ? codeSpan(core) : escapeText(core);
  for (const m of ['strike', 'em', 'strong']) if (marks.includes(m)) out = `${WRAP[m]}${out}${WRAP[m]}`;
  if (sp.href) out = `[${out}](${linkTarget(sp.href)})`;
  // Words the reader added or changed in an edited paragraph, underlined as in the Reader.
  if (marks.includes('ins')) out = `<ins>${out}</ins>`;
  // The reader's highlight (chunk 4b): Markdown has no colours or typefaces, so only that it is one.
  if (sp.highlight) out = `<mark>${out}</mark>`;
  // A line break inside a paragraph (verse, addresses) is a hard break.
  return `${lead}${out}${trail}`.replace(/\n/g, '\\\n');
}

function spansMd(spans, ctx) {
  let out = '';
  for (const sp of spans) {
    if (sp.unsourcedEnd) out += '†';
    else if (sp.noteRef) out += `[^${sp.noteRef}]`;
    else if (sp.link) out += ctx.sourceLink(sp);
    else if (sp.lensLink) out += `[${sp.label}](#${sp.lensLink.anchor})`;
    else if (sp.anchorHere) out += `<a id="${sp.anchorHere}"></a>`;
    else out += textSpan(sp);
  }
  return out;
}

function listMd(list, ctx, indent = '') {
  const lines = [];
  list.items.forEach((item, i) => {
    const marker = list.ordered ? `${(list.start || 1) + i}. ` : '- ';
    const spans = Array.isArray(item) ? item : item.spans;
    lines.push(`${indent}${marker}${spansMd(spans, ctx).replace(/\\\n/g, `\\\n${indent}${' '.repeat(marker.length)}`)}`);
    if (!Array.isArray(item)) {
      for (const sub of item.lists) lines.push(listMd(sub, ctx, indent + ' '.repeat(marker.length)));
    }
  });
  return lines.join('\n');
}

/** Blocks as Markdown paragraphs; `shift` moves heading levels down under the chapter heading. */
function blocksMd(blocks, ctx, shift) {
  const out = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i];
    if (b.codeLine) {
      const lines = [];
      while (i < blocks.length && blocks[i].codeLine) {
        lines.push(blocks[i].spans.map((s) => s.text).join(''));
        i += 1;
      }
      i -= 1;
      const runs = lines.join('\n').match(/`{3,}/g) || [];
      const fence = '`'.repeat(Math.max(2, ...runs.map((r) => r.length)) + 1);
      out.push(`${fence}\n${lines.join('\n')}\n${fence}`);
    } else if (b.type === 'heading') {
      out.push(`${'#'.repeat(Math.min(6, b.level + shift))} ${spansMd(b.spans, ctx).replace(/\\\n/g, ' ')}`);
    } else if (b.type === 'list') {
      out.push(listMd(b, ctx));
    } else if (b.align === 'center' && b.spans.length === 1 && b.spans[0].text === '* * *') {
      out.push('* * *');
    } else {
      let text = spansMd(b.spans, ctx);
      if (!text.trim()) continue;
      // The reader's own paragraphs (docs/LENS_EDITING_AND_ANNOTATIONS.md).
      if (b.origin === 'yours') text += ' ‡';
      if (b.origin === 'edited') text += ' *(edited)*';
      if (b.origin === 'quoted') text = text.split('\n').map((l) => `> ${l}`).join('\n');
      out.push(b.anchor && ctx.includeOriginal ? `<a id="${b.anchor}"></a>${text}` : text);
    }
  }
  return out;
}

/**
 * @param {ReturnType<import('../lensModel').buildLensModel>} model
 * @param {{includeOriginal: boolean}} opts
 * @returns {string}
 */
function renderMarkdown(model, opts) {
  const includeOriginal = opts.includeOriginal && model.sources.length > 0;
  const ctx = {
    includeOriginal,
    sourceLink(sp) {
      const { anchor, chapterTitle, para } = sp.link;
      if (includeOriginal && anchor) return `[${sp.label}](#${anchor} "${chapterTitle.replace(/"/g, "'")}")`;
      return `(Source: ${escapeText(chapterTitle)}${para ? `, ¶${para}` : ''})`;
    },
  };
  const { book } = model;
  const out = [`# ${escapeText(book.title || 'Untitled')}`];
  if (book.author) out.push(`*by ${escapeText(book.author)}*`);
  out.push(`> ${escapeText(notices(model, { includeOriginal }).join(' '))}`);

  const facts = distilledChapters(model);
  if (facts.length) out.push(`# ${PARTS.distilled}`);
  for (const ch of facts) {
    out.push(`## ${spansMd(ch.titleSpans, ctx)}`);
    if (ch.distilled.stale) out.push(`> ${STALE}`);
    out.push(...blocksMd(distilledBlocks(ch.distilled), ctx, 1));
  }

  out.push(`# ${PARTS.lens}`);
  for (const ch of model.lens) {
    out.push(`## ${spansMd(ch.titleSpans, ctx)}`);
    const why = fallbackNotice(ch);
    if (why) out.push(`> ${escapeText(why)}`);
    out.push(...blocksMd(ch.blocks, ctx, 1));
    for (const { n, note } of ch.notes || []) {
      out.push(`[^${n}]: ${escapeText(note).split('\n').join('\n    ')}`);
    }
  }
  if (model.unplaced && model.unplaced.length) {
    out.push(`## ${UNPLACED.title}`, escapeText(UNPLACED.text));
    for (const u of model.unplaced) {
      const where = u.chapterTitle ? `*${escapeText(u.chapterTitle)}*\n\n` : '';
      const quote = u.quote.split('\n').map((l) => `> ${escapeText(l)}`).join('\n');
      out.push(`${where}${quote}${u.note ? `\n\n${escapeText(u.note)}` : ''}`);
    }
  }
  if (includeOriginal) {
    out.push(`# ${PARTS.original}`);
    for (const ch of model.sources) {
      out.push(`## ${spansMd(ch.titleSpans, ctx)}`);
      out.push(...blocksMd(ch.blocks, ctx, 2));
    }
  }
  return `${out.join('\n\n')}\n`;
}

module.exports = { renderMarkdown, escapeText };
