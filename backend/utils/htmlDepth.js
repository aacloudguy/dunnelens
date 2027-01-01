'use strict';
/**
 * Refuses HTML whose tags are nested absurdly deep, before a parser sees it.
 *
 * The HTML libraries need time that grows with the square of the depth, and then run out of stack:
 * a 660 KB page of 60,000 nested <div> held up the whole server for 22 s (GHSA advisories for
 * domutils and css-what, no fixed version within reach of cheerio 1.2). Real pages stay below 50.
 *
 * This is one pass over the tags with a stack of names, not a parser. Where the HTML rules are
 * subtle it counts too deep rather than too shallow, so that no page can hide its depth.
 */

const MAX_DEPTH = 500;

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
/** End tags may be left out: the next one closes them, so pages hold thousands without nesting. */
const CLOSED_BY_NEXT = new Set(['p', 'li', 'dt', 'dd', 'tr', 'td', 'th', 'thead', 'tbody', 'tfoot', 'colgroup', 'option', 'optgroup', 'rp', 'rt', 'rb', 'rtc']);
/** Their content is text, not tags. */
const RAW = new Set(['script', 'style', 'textarea', 'title', 'noembed', 'noframes', 'iframe', 'xmp']);
/** An end tag of running text (</span>) does not close across one of these. */
const BLOCK = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'button', 'center', 'details', 'dialog', 'dir', 'div', 'dl', 'fieldset',
  'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'html', 'main', 'menu',
  'nav', 'object', 'ol', 'pre', 'section', 'summary', 'table', 'template', 'ul',
]);
const FOREIGN = new Set(['svg', 'math']);

/**
 * @param {string} html
 * @param {object} [o]
 * @param {boolean} [o.selfClosing] <div/> is a whole element, as in XHTML; in HTML it is a start tag
 * @throws {Error} with code HTML_TOO_DEEP
 */
function assertShallow(html, { selfClosing = false } = {}) {
  const text = String(html || '');
  const tag = /<(?:!--|(\/?)([a-zA-Z][^\s/>]*))/g;
  const open = [];
  let foreign = 0;
  for (let m = tag.exec(text); m; m = tag.exec(text)) {
    if (!m[2]) { // a comment
      const end = text.indexOf('-->', tag.lastIndex);
      if (end === -1) return;
      tag.lastIndex = end + 3;
      continue;
    }
    const name = m[2].toLowerCase();
    const end = text.indexOf('>', tag.lastIndex);
    if (end === -1) return;
    tag.lastIndex = end + 1;
    if (VOID.has(name) || CLOSED_BY_NEXT.has(name)) continue;
    if (m[1]) {
      let i = open.length - 1;
      while (i >= 0 && open[i] !== name && (BLOCK.has(name) || !BLOCK.has(open[i]))) i -= 1;
      if (i < 0 || open[i] !== name) continue; // a stray end tag closes nothing
      for (const closed of open.splice(i)) if (FOREIGN.has(closed)) foreign -= 1;
      continue;
    }
    if (text[end - 1] === '/' && (selfClosing || foreign > 0)) continue;
    if (RAW.has(name) && foreign === 0) {
      const close = new RegExp(`</${name}[\\s/>]`, 'gi');
      close.lastIndex = tag.lastIndex;
      if (!close.exec(text)) return;
      tag.lastIndex = close.lastIndex;
      continue;
    }
    open.push(name);
    if (FOREIGN.has(name)) foreign += 1;
    if (open.length > MAX_DEPTH) {
      throw Object.assign(new Error('This page is built in a way that DunneLens cannot read: its parts are nested too deeply.'), { code: 'HTML_TOO_DEEP', status: 422 });
    }
  }
}

module.exports = { assertShallow, MAX_DEPTH };
