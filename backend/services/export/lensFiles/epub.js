'use strict';
/**
 * The Lens Reading as an EPUB 3 book (docs/LENS_EXPORT.md): a title page with the notice, the
 * Lens chapters, and, when asked for, the original text, each chapter a file of its own. Source
 * links go to the original paragraph across files.
 */

const crypto = require('node:crypto');
const AdmZip = require('adm-zip');
const { esc, titleHtml, blocksHtml, notesHtml, unplacedHtml, distilledHtml, distilledId, chapterId, CSS } = require('./xhtml');
const { PARTS, UNPLACED, distilledChapters, notices, bookLanguage } = require('./common');
const { fallbackNotice } = require('../lensModel');

function page(title, body, lang) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}">
<head><meta charset="UTF-8"/><title>${esc(title)}</title><link rel="stylesheet" type="text/css" href="lens.css"/></head>
<body>
${body}
</body>
</html>
`;
}

/** A stable identifier: the same book exported the same way is the same EPUB to a reading app. */
function bookUuid(bookId, includeOriginal, distilled = false) {
  const h = crypto.createHash('sha256').update(`dunnelens-lens-epub:${bookId}:${includeOriginal ? 1 : 0}${distilled ? ':distilled' : ''}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * @param {ReturnType<import('../lensModel').buildLensModel>} model
 * @param {{includeOriginal: boolean, now?: Date}} opts
 * @returns {Buffer}
 */
function renderEpub(model, { includeOriginal, now = new Date() }) {
  const { book } = model;
  const lang = bookLanguage(book);
  const title = String(book.title || 'Untitled');
  const withOriginal = includeOriginal && model.sources.length > 0;

  // Where each chapter goes, so Source links can cross files.
  const files = new Map();
  model.lens.forEach((ch, i) => files.set(ch.key, `lens-${String(i + 1).padStart(3, '0')}.xhtml`));
  if (withOriginal) model.sources.forEach((ch, i) => files.set(ch.key, `src-${String(i + 1).padStart(3, '0')}.xhtml`));
  const ctx = {
    includeOriginal: withOriginal,
    hrefFor: (key, anchor) => `${files.get(key) ?? ''}#${anchor || chapterId(key)}`,
  };

  /** [file name, title, xhtml] in reading order */
  const docs = [];
  const head = [`<h1>${esc(title)}</h1>`];
  if (book.author) head.push(`<p class="byline">by ${esc(book.author)}</p>`);
  head.push(`<p class="notice">${esc(notices(model, { includeOriginal: withOriginal }).join(' '))}</p>`);
  docs.push(['title.xhtml', title, page(title, `<section epub:type="titlepage">\n${head.join('\n')}\n</section>`, lang)]);

  const facts = distilledChapters(model);
  if (facts.length) docs.push(['part-distilled.xhtml', PARTS.distilled, page(PARTS.distilled, `<h1 class="part">${PARTS.distilled}</h1>`, lang)]);
  for (const ch of facts) {
    const body = `<section epub:type="chapter" id="${distilledId(ch.key)}">\n<h2>${titleHtml(ch)}</h2>\n${distilledHtml(ch, ctx)}\n</section>`;
    docs.push([files.get(ch.key).replace('lens-', 'facts-'), ch.title, page(ch.title, body, lang)]);
  }

  docs.push(['part-lens.xhtml', PARTS.lens, page(PARTS.lens, `<h1 class="part">${PARTS.lens}</h1>`, lang)]);
  for (const ch of model.lens) {
    const why = fallbackNotice(ch);
    const body = [
      `<section epub:type="chapter" id="${chapterId(ch.key)}">`,
      `<h2>${titleHtml(ch)}</h2>`,
      why ? `<p class="notice">${esc(why)}</p>` : '',
      blocksHtml(ch.blocks, ctx, 1),
      notesHtml(ch.notes),
      '</section>',
    ].filter(Boolean).join('\n');
    docs.push([files.get(ch.key), ch.title, page(ch.title, body, lang)]);
  }
  if (model.unplaced && model.unplaced.length) {
    // Its name starts with lens- so the contents list it under the Lens Reading, after the chapters.
    const body = `<section epub:type="chapter" id="unplaced-notes">\n${unplacedHtml(model.unplaced, UNPLACED)}\n</section>`;
    docs.push(['lens-zzz-unplaced.xhtml', UNPLACED.title, page(UNPLACED.title, body, lang)]);
  }
  if (withOriginal) {
    docs.push(['part-original.xhtml', PARTS.original, page(PARTS.original, `<h1 class="part">${PARTS.original}</h1>`, lang)]);
    for (const ch of model.sources) {
      const body = `<section epub:type="chapter" id="${chapterId(ch.key)}">\n<h2>${titleHtml(ch)}</h2>\n${blocksHtml(ch.blocks, ctx, 2)}\n</section>`;
      docs.push([files.get(ch.key), ch.title, page(ch.title, body, lang)]);
    }
  }

  const tocList = (prefix) => docs
    .filter(([name]) => name.startsWith(prefix))
    .map(([name, t]) => `<li><a href="${name}">${esc(t)}</a></li>`)
    .join('\n');
  const nav = page('Contents', `<nav epub:type="toc" id="toc">
<h1>Contents</h1>
<ol>
<li><a href="title.xhtml">${esc(title)}</a></li>
${facts.length ? `<li><a href="part-distilled.xhtml">${PARTS.distilled}</a><ol>
${tocList('facts-')}
</ol></li>
` : ''}<li><a href="part-lens.xhtml">${PARTS.lens}</a><ol>
${tocList('lens-')}
</ol></li>${withOriginal ? `
<li><a href="part-original.xhtml">${PARTS.original}</a><ol>
${tocList('src-')}
</ol></li>` : ''}
</ol>
</nav>`, lang);

  const modified = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const items = docs.map(([name], i) => `<item id="d${i + 1}" href="${name}" media-type="application/xhtml+xml"/>`);
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="${lang}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">urn:uuid:${bookUuid(String(book.id), withOriginal, facts.length > 0)}</dc:identifier>
<dc:title>${esc(`${title} (${PARTS.lens})`)}</dc:title>
${book.author ? `<dc:creator>${esc(book.author)}</dc:creator>\n` : ''}<dc:language>${lang}</dc:language>
<dc:description>${esc(notices(model, { includeOriginal: withOriginal }).join(' '))}</dc:description>
<meta property="dcterms:modified">${modified}</meta>
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="css" href="lens.css" media-type="text/css"/>
${items.join('\n')}
</manifest>
<spine>
${docs.map((_, i) => `<itemref idref="d${i + 1}"/>`).join('\n')}
</spine>
</package>
`;
  const container = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
`;

  // The OCF rule: `mimetype` first, stored, no extra field. adm-zip sorts by name unless told not to.
  const zip = new AdmZip(undefined, { noSort: true });
  zip.addFile('mimetype', Buffer.from('application/epub+zip', 'ascii'));
  zip.getEntry('mimetype').header.method = 0;
  zip.addFile('META-INF/container.xml', Buffer.from(container, 'utf8'));
  zip.addFile('OEBPS/content.opf', Buffer.from(opf, 'utf8'));
  zip.addFile('OEBPS/nav.xhtml', Buffer.from(nav, 'utf8'));
  zip.addFile('OEBPS/lens.css', Buffer.from(CSS, 'utf8'));
  for (const [name, , xhtml] of docs) zip.addFile(`OEBPS/${name}`, Buffer.from(xhtml, 'utf8'));
  return zip.toBuffer();
}

module.exports = { renderEpub, bookUuid };
