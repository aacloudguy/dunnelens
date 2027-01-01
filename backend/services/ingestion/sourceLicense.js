'use strict';
/**
 * The license a source came with: its name, its version when the file states one, and its text.
 *
 * Project Gutenberg wraps every book in a header and a long license. They are not the book, so
 * they are taken out of the text (and never compressed), and kept word for word for the Book page
 * to show. Any other book keeps all of its text: its rights statement is only read.
 */
const crypto = require('crypto');
const { blockText, htmlToBlocks, visibleText } = require('./parsers/htmlBlocks');

const GUTENBERG_START = /^\s*\*\*\*\s*START OF (?:THE|THIS) PROJECT GUTENBERG E-?(?:BOOK|TEXT)\b/i;
const GUTENBERG_END = /^\s*\*\*\*\s*END OF (?:THE|THIS) PROJECT GUTENBERG E-?(?:BOOK|TEXT)\b/i;
const GUTENBERG_URL = 'https://www.gutenberg.org/license';
const MAX_NAME = 160;

const CC_URL = /creativecommons\.org\/(licenses|publicdomain)\/([a-z-]+)(?:\/(\d+(?:\.\d+)?))?/i;
const CC_WORDS = /\bcreative commons\s+(attribution(?:[\s-]+(?:non-?commercial|no-?deriv(?:ative)?s?|share-?alike))*)(?:\s+(\d\.\d))?/i;
const CC_SHORT = /\bCC[\s-]?(BY(?:-(?:NC|ND|SA))*|0)(?:\s+(\d\.\d))?\b/;
// "This book is licensed under …": the book's own license, not that of a picture in it.
const OWN_LICENSE = /\b(?:this|the)\s+(?:entire\s+|whole\s+)?(?:e-?book|book|work|text|publication|edition|novel|volume|document|content)\b[^.]{0,120}\blicen[sc]ed?\b/i;

/** @returns {{name: string, version: string|null, url?: string}|null} */
function creativeCommons(text) {
  const str = String(text || '');
  const byUrl = CC_URL.exec(str);
  if (byUrl) {
    const [found, kind, code, version] = byUrl;
    const name = kind.toLowerCase() === 'licenses' ? `CC ${code.toUpperCase()}`
      : code.toLowerCase() === 'zero' ? 'CC0' : 'Public Domain Mark';
    return { name, version: version || null, url: `https://${found.replace(/\/?$/, '/')}` };
  }
  const short = CC_SHORT.exec(str);
  if (short) return { name: short[1] === '0' ? 'CC0' : `CC ${short[1]}`, version: short[2] || null };
  const words = CC_WORDS.exec(str);
  if (!words) return null;
  const terms = words[1].toLowerCase();
  const code = ['BY', /non-?commercial/.test(terms) && 'NC', /deriv/.test(terms) && 'ND', /share-?alike/.test(terms) && 'SA'];
  return { name: `CC ${code.filter(Boolean).join('-')}`, version: words[2] || null };
}

function withId(entry) {
  const text = entry.text ? entry.text.trim() : '';
  const id = crypto.createHash('sha256').update(text || entry.name).digest('hex').slice(0, 12);
  return Object.fromEntries(Object.entries({ id, ...entry, text: text || null }).filter(([, v]) => v !== null && v !== undefined && v !== ''));
}

/** @param {string} text  the header and license as the file gives them */
function gutenbergLicense(text, { ebookNumber = null, rights = null } = {}) {
  const number = /\[e-?(?:book|text)\s+#\s*(\d+)\]/i.exec(text)?.[1] || ebookNumber;
  const date = (label) => new RegExp(`${label}:\\s*([A-Z][a-z]+ \\d{1,2}, \\d{4})`, 'i').exec(text)?.[1];
  const updated = date('(?:most recently|last) updated');
  const released = date('release date') || date('posting date');
  const edition = [
    number ? `eBook #${number}` : null,
    updated ? `updated ${updated}` : released ? `released ${released}` : null,
  ].filter(Boolean).join(', ');
  return withId({
    name: 'Project Gutenberg License',
    version: /Project Gutenberg\S*\s+License,?\s+version\s+(\d+(?:\.\d+)*)/i.exec(text)?.[1],
    edition,
    rights,
    url: GUTENBERG_URL,
    text,
  });
}

const decodeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/**
 * The words that state the license around a Creative Commons link: its paragraph (or list
 * item, cell, quote). A link set straight in a <div> would take the whole div, which can be a
 * colophon or the entire page, so there only the sentence holding the link is kept.
 */
function statementAround($, a) {
  const tight = $(a).closest('p, li, td, th, dd, blockquote, figcaption').get(0);
  if (tight) return visibleText([tight]);
  const box = $(a).closest('div, section, body').get(0);
  if (!box) return visibleText([a]);
  const text = visibleText([box]);
  const link = visibleText([a]);
  const at = link ? text.indexOf(link) : -1;
  if (at < 0) return text.length <= 400 ? text : visibleText([a]);
  // From after the previous sentence's end to the end of this sentence.
  const before = text.slice(0, at);
  const lastEnd = Math.max(...['. ', '! ', '? '].map((m) => before.lastIndexOf(m)));
  const from = lastEnd >= 0 ? lastEnd + 2 : 0;
  const next = /[.!?](?=\s|$)/.exec(text.slice(at + link.length));
  const to = next ? at + link.length + next.index + 1 : text.length;
  return text.slice(from, to).trim();
}

/**
 * Collects the license of one EPUB while its pages are read.
 * @param {string} opfXml  the package file: <dc:rights>, and <dc:identifier> with the eBook number
 */
function epubCollector(opfXml) {
  const rightsTag = /<dc:rights[^>]*>([\s\S]*?)<\/dc:rights>/i.exec(opfXml);
  const rights = rightsTag ? decodeXml(rightsTag[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim() : '';
  const ebookNumber = /gutenberg\.org\/(?:ebooks\/|files\/|etext\/?)?(\d+)/i.exec(opfXml)?.[1] || null;
  const removed = [];
  let sawFooter = false;
  let statement = null;

  return {
    /** Takes Project Gutenberg's marked header and footer out of a page. */
    takeFromPage($) {
      for (const el of $('#pg-header, #pg-footer').toArray()) {
        if ($(el).attr('id') === 'pg-footer') sawFooter = true;
        removed.push(htmlToBlocks($, [el], { parseTable: () => null }).map(blockText).filter(Boolean).join('\n\n'));
        $(el).remove();
      }
      if (statement) return;
      for (const a of $('a[href*="creativecommons.org/"]').toArray()) {
        const around = statementAround($, a);
        if (/\blicense\b/i.test($(a).attr('rel') || '') || OWN_LICENSE.test(around)) {
          const found = creativeCommons($(a).attr('href'));
          if (found) {
            statement = { ...found, text: around };
            return;
          }
        }
      }
    },

    /** Older Project Gutenberg files have only the "*** START OF" and "*** END OF" lines. */
    takeFromBlocks(pages) {
      const find = (re) => {
        for (let p = 0; p < pages.length; p += 1) {
          const b = pages[p].blocks.findIndex((x) => (x.type === 'paragraph' || x.type === 'heading') && re.test(x.text));
          if (b >= 0) return { p, b };
        }
        return null;
      };
      const take = (page, from, count) => {
        const out = page.blocks.splice(from, count).map(blockText).filter(Boolean);
        page.pageText = page.blocks.map(blockText).join(' ');
        const heading = page.blocks.find((b) => b.type === 'heading' && b.level <= 2);
        page.chapterTitle = heading ? heading.text : null;
        return out;
      };
      const start = find(GUTENBERG_START);
      if (start) {
        const text = [];
        for (let p = 0; p < start.p; p += 1) text.push(...take(pages[p], 0, Infinity));
        text.push(...take(pages[start.p], 0, start.b + 1));
        removed.unshift(text.join('\n\n'));
      }
      const end = sawFooter ? null : find(GUTENBERG_END);
      if (end) {
        const text = take(pages[end.p], end.b, Infinity);
        for (let p = end.p + 1; p < pages.length; p += 1) text.push(...take(pages[p], 0, Infinity));
        removed.push(text.join('\n\n'));
      }
    },

    /** @returns {object[]} each {id, name, version?, edition?, rights?, url?, text?} */
    result() {
      if (removed.length) return [gutenbergLicense(removed.join('\n\n'), { ebookNumber, rights })];
      const declared = creativeCommons(rights);
      if (declared) {
        // The book's own statement says more than the package file's line.
        const same = statement && statement.name === declared.name;
        return [withId({ ...(same ? statement : {}), ...declared, text: same ? statement.text : rights })];
      }
      if (statement) return [withId({ ...statement, rights })];
      if (!rights) return [];
      if (rights.length <= MAX_NAME) return [withId({ name: rights })];
      return [withId({ name: `${rights.slice(0, MAX_NAME).trimEnd()}…`, text: rights })];
    },
  };
}

/**
 * A plain-text or Markdown book: the lines up to "*** START OF" and from "*** END OF" on.
 * @param {string} text
 * @returns {{text: string, licenses: object[]}}
 */
function splitGutenbergText(text) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => GUTENBERG_START.test(l));
  let end = lines.findIndex((l, i) => i > start && GUTENBERG_END.test(l));
  if (start < 0 && end < 0) return { text, licenses: [] };
  // The marker may wrap: it ends with the line that closes the asterisks.
  let first = start;
  while (start >= 0 && first < start + 3 && first < lines.length - 1 && !/\*\*\*\s*$/.test(lines[first])) first += 1;
  if (start >= 0 && !/\*\*\*\s*$/.test(lines[first])) first = start;
  if (end < 0) end = lines.length;
  const body = lines.slice(first + 1, end).join('\n').trim();
  if (!body) return { text, licenses: [] }; // nothing but the license: leave the file as it is
  const around = [lines.slice(0, first + 1).join('\n').trim(), lines.slice(end).join('\n').trim()];
  return { text: body, licenses: [gutenbergLicense(around.filter(Boolean).join('\n\n'))] };
}

module.exports = { epubCollector, splitGutenbergText, creativeCommons, gutenbergLicense };
