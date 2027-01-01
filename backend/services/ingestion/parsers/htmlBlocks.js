'use strict';
/**
 * An XHTML page of an e-book as canonical blocks, with all of its text.
 *
 * The page is walked as a tree. Headings, paragraphs, quotes, lists, tables and code become their
 * own blocks; text anywhere else (verse set directly in a <div>, a caption in a <figure>) becomes
 * paragraphs. The importer used to look for the known tags only and dropped the rest: Leaves of
 * Grass kept the titles of its poems and lost the poems.
 *
 * A line break (<br>) inside a paragraph or a quote is kept as a newline, and the block is marked
 * `verse: true` so the Research view shows its lines. A blank line (<br><br>) starts a new
 * paragraph, so a stanza is one paragraph.
 */
const { assertShallow } = require('../../../utils/htmlDepth');

// Loaded on first use: cheerio (with undici) is the slowest module the server needs at start-up.
let cheerioLib;
const cheerio = () => (cheerioLib ??= require('cheerio'));

const SKIPPED = new Set(['script', 'style', 'head', 'title', 'template', 'svg', 'noscript']);
const HEADING = /^h([1-6])$/;
// Tags that start and end a block of their own. Anything else is part of the running text.
const BLOCK_TAGS = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'blockquote', 'pre', 'table', 'ul', 'ol', 'hr',
  'div', 'section', 'article', 'main', 'aside', 'header', 'footer', 'nav', 'figure', 'figcaption',
  'address', 'details', 'summary', 'fieldset', 'form', 'center', 'dl', 'dt', 'dd', 'li', 'hgroup', 'body', 'html',
  'caption', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
]);

const PARSER = { xmlMode: false, recognizeSelfClosing: true, decodeEntities: true, withStartIndices: true, withEndIndices: true };

/** Parsed as these files are written: XHTML, where <div/> and <a id="x"/> are whole elements. */
function loadPage(html) {
  const source = String(html || '')
    .replace(/<\?xml[^>]*\?>/gi, '')
    // XHTML's <br></br> is one line break; the HTML parser reads </br> as a second <br>, and two
    // make a blank line, which split a stanza into two paragraphs.
    .replace(/<br(\s[^>]*)?>\s*<\/br\s*>/gi, (m, attrs = '') => `<br${attrs}/>`);
  assertShallow(source, { selfClosing: true });
  return Object.assign(cheerio().load(source, { xml: PARSER }), { source });
}

/** Text with its character references (&amp;, &rsquo;, &#8217;) as characters. */
const decodeEntities = (text) => (text.includes('&') ? cheerio().load(text, { xml: PARSER }).text() : text);

function bodyNodes($) {
  const body = $('body');
  return body.length ? body.toArray().flatMap((b) => b.children) : $.root().toArray().flatMap((r) => r.children);
}

const nameOf = (node) => (node.type === 'tag' || node.type === 'script' || node.type === 'style' ? String(node.name).toLowerCase() : '');

/** A superscript note number ("word<sup><a>3</a></sup>") keeps apart from its word. */
function isNoteRef(node) {
  if (nameOf(node) !== 'sup') return false;
  return nameOf(node.parent || {}) === 'a' || node.children.some((c) => nameOf(c) === 'a');
}

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/;
/** Whether a <ruby> reading already has <rp> brackets beside it. */
const hasRp = (rt) => (rt.parent?.children || []).some((c) => nameOf(c) === 'rp');

/** Raw text of nodes: <br> as \n, the file's own line endings as spaces (kept when `pre`). */
function rawText(nodes, pre = false) {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text') {
      out += pre ? node.data : node.data.replace(/\s+/g, ' ');
      continue;
    }
    const tag = nameOf(node);
    if (!tag) {
      if (node.type === 'cdata') out += rawText(node.children, pre);
      continue;
    }
    if (SKIPPED.has(tag)) continue;
    if (tag === 'br') out += '\n';
    else if (tag === 'rt' && !hasRp(node)) {
      // A ruby reading with no <rp> brackets of its own would run into its base text (漢かん):
      // it gets the brackets <rp> gives where ruby is not shown (漢（かん）).
      const reading = rawText(node.children, pre);
      out += reading.trim() ? (CJK.test(reading) ? `（${reading}）` : `(${reading})`) : reading;
    }
    else if (tag === 'math') out += ` ${node.children.map((c) => rawText([c])).join(' ')} `;
    else if (BLOCK_TAGS.has(tag)) out += ` ${rawText(node.children, pre)} `;
    else out += (isNoteRef(node) ? ' ' : '') + rawText(node.children, pre);
  }
  return out;
}

const oneLine = (text) => text.replace(/\s+/g, ' ').trim();
/** Lines trimmed, blank lines at most one. */
const tidyLines = (text) => text.split('\n').map(oneLine).join('\n').replace(/\n{3,}/g, '\n\n').trim();

/** All the text a page shows, for checking that none of it was lost. */
const visibleText = (nodes) => oneLine(rawText(nodes));

/** The words of one block, without the marks toPlainText adds. */
function blockText(b) {
  if (b.type === 'list') return b.items.join(' ');
  if (b.type === 'table') return [b.caption || '', ...(b.headers || []), ...(b.rows || []).flat()].join(' ');
  return b.text || '';
}

/**
 * @param {import('cheerio').CheerioAPI & {source: string}} $  from loadPage
 * @param {object[]} nodes
 * @param {{parseTable: (html: string) => object|null}} opts
 * @returns {object[]} blocks without ids
 */
function htmlToBlocks($, nodes, { parseTable }) {
  const blocks = [];
  const holdsBlock = new Map();
  const hasBlock = (node) => {
    if (!node.children) return false;
    if (!holdsBlock.has(node)) {
      holdsBlock.set(node, node.children.some((c) => (nameOf(c) && BLOCK_TAGS.has(nameOf(c))) || hasBlock(c)));
    }
    return holdsBlock.get(node);
  };

  const addLines = (type, text) => {
    if (text) blocks.push({ type, text, ...(text.includes('\n') ? { verse: true } : {}) });
  };
  const addParagraphs = (children) => {
    for (const part of tidyLines(rawText(children)).split('\n\n')) addLines('paragraph', part);
  };

  const addList = (el, depth) => {
    const ordered = nameOf(el) === 'ol';
    let items = [];
    let next = 1;
    const flush = () => {
      if (!items.length) return;
      const start = ordered && next > 1 ? { start: next } : {};
      blocks.push({ type: 'list', ordered, items, ...start, ...(depth ? { depth } : {}) });
      next += items.length;
      items = [];
    };
    const isList = (n) => nameOf(n) === 'ul' || nameOf(n) === 'ol';
    for (const child of el.children) {
      if (isList(child)) {
        flush();
        addList(child, depth + 1);
        continue;
      }
      const kids = nameOf(child) === 'li' ? child.children : [child];
      const text = oneLine(rawText(kids.filter((n) => !isList(n))));
      if (text) items.push(text);
      const inner = kids.filter(isList);
      if (inner.length) flush();
      for (const sub of inner) addList(sub, depth + 1);
    }
    flush();
  };

  const walk = (children) => {
    let loose = [];
    const flush = () => {
      if (loose.length) addParagraphs(loose);
      loose = [];
    };
    for (const node of children) {
      const tag = nameOf(node);
      if (tag && SKIPPED.has(tag)) continue;
      if (!tag || (!BLOCK_TAGS.has(tag) && !hasBlock(node))) {
        loose.push(node);
        continue;
      }
      flush();
      const heading = HEADING.exec(tag);
      if (heading) {
        const text = oneLine(rawText(node.children));
        if (text) blocks.push({ type: 'heading', level: Number(heading[1]), text });
      } else if (tag === 'p') {
        addParagraphs(node.children);
      } else if (tag === 'blockquote') {
        addLines('quote', tidyLines(rawText(node.children)).replace(/\n{2,}/g, '\n'));
      } else if (tag === 'pre') {
        const text = rawText(node.children, true).replace(/\r\n?/g, '\n').replace(/^(?:[^\S\n]*\n)+|\s+$/g, '');
        if (text.trim()) blocks.push({ type: 'code', text });
      } else if (tag === 'hr') {
        blocks.push({ type: 'separator' });
      } else if (tag === 'ul' || tag === 'ol') {
        addList(node, 0);
      } else if (tag === 'table') {
        // A table around other tables is page layout, and one without rows is no table: their text
        // is read as text.
        const layout = $(node).find('table').length > 0;
        const table = layout ? null : parseTable($.source.slice(node.startIndex, node.endIndex + 1));
        if (table) blocks.push(table);
        else walk(node.children);
      } else {
        walk(node.children);
      }
    }
    flush();
  };

  walk(nodes);
  return blocks;
}

module.exports = { loadPage, decodeEntities, bodyNodes, htmlToBlocks, visibleText, blockText, rawText, tidyLines, oneLine };
