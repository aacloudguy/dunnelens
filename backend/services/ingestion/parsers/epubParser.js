const path = require('path');
const AdmZip = require('adm-zip');
const { CanonicalDocument } = require('../models/canonicalContent');
const { loadPage, decodeEntities, bodyNodes, htmlToBlocks, visibleText, blockText } = require('./htmlBlocks');
const sourceLicense = require('../sourceLicense');
const { countWords } = require('../../../utils/wordCount');
const { verseTitle } = require('../../../utils/firstLine');

/** A manifest href as a path. A stray "%" (a file named "100%.xhtml") is kept as it is
 * instead of failing the whole import with a URIError. */
function safeDecodeUri(href) {
  try {
    return decodeURIComponent(href);
  } catch {
    return href.replace(/%[0-9a-f]{2}/gi, (m) => {
      try { return decodeURIComponent(m); } catch { return m; }
    });
  }
}

// A page with fewer characters than this is a cover wrapper or a divider, not a chapter.
const MIN_PAGE_CHARS = 15;
// More of a book's text than this missing from its blocks is reported (integrityWarning).
const MAX_LOST_SHARE = 0.01;
const letters = (text) => text.replace(/\s+/g, '').length;

// Zip-bomb limits. adm-zip allocates each entry's declared uncompressed size when it
// inflates, so checking the declared sizes bounds memory use.
const EPUB_LIMITS = {
  maxEntries: 10000,
  maxEntryBytes: 100 * 1024 * 1024,   // one file inside the EPUB
  maxTotalBytes: 1024 * 1024 * 1024,  // whole archive, uncompressed
  maxRatio: 200,                      // uncompressed/compressed, for entries over 1 MB
};

function assertSafeArchive(entries, limits = EPUB_LIMITS) {
  if (entries.length > limits.maxEntries) {
    throw new Error(`EPUB has too many files (${entries.length}; limit ${limits.maxEntries}).`);
  }
  let total = 0;
  for (const e of entries) {
    const size = Number(e.header?.size) || 0;
    const packed = Number(e.header?.compressedSize) || 0;
    if (size > limits.maxEntryBytes) {
      throw new Error(`EPUB entry "${e.entryName}" is too large when uncompressed (${size} bytes).`);
    }
    if (size > 1024 * 1024 && (packed === 0 || size / packed > limits.maxRatio)) {
      throw new Error(`EPUB entry "${e.entryName}" has a suspicious compression ratio; refusing to unpack.`);
    }
    total += size;
    if (total > limits.maxTotalBytes) {
      throw new Error('EPUB is too large when uncompressed.');
    }
  }
}


/**
 * EPUB Parser for DunneLens
 * Parses standard EPUB 2/3 e-books into structured chapters and canonical content.
 * Navigates container.xml -> OPF manifest & spine -> extracts XHTML chapters,
 * converting HTML structures (headings, paragraphs, blockquotes, tables, lists) into Canonical blocks.
 */
class EPUBParser {
  /**
   * Parses EPUB buffer into structured book with chapters
   * @param {Buffer} buffer
   * @param {object} options
   * @returns {{ title: string, author: string, chapters: Array, totalWordCount: number, format: string }}
   */
  parse(buffer, options = {}) {
    if (!buffer || buffer.length === 0) {
      throw new Error('Empty EPUB file buffer provided.');
    }

    let zip;
    try {
      zip = new AdmZip(buffer);
    } catch (err) {
      throw new Error(`Failed to read EPUB as zip archive: ${err.message}`);
    }

    const zipEntries = zip.getEntries();
    if (!zipEntries || zipEntries.length === 0) {
      throw new Error('Corrupted or empty EPUB archive.');
    }
    assertSafeArchive(zipEntries);

    // 1. Locate container.xml to identify the OPF package file
    const containerEntry = zip.getEntry('META-INF/container.xml');
    let opfPath = 'OEBPS/content.opf'; // common default

    if (containerEntry) {
      const containerXml = containerEntry.getData().toString('utf-8');
      const rootfileMatch = containerXml.match(/full-path=["']([^"']+)["']/i);
      if (rootfileMatch && rootfileMatch[1]) {
        opfPath = rootfileMatch[1];
      }
    }

    // 2. Read OPF file
    let opfEntry = zip.getEntry(opfPath);
    if (!opfEntry) {
      // Search for any .opf file in the archive
      opfEntry = zipEntries.find((e) => e.entryName.toLowerCase().endsWith('.opf'));
    }

    if (!opfEntry) {
      throw new Error('EPUB package descriptor (.opf) could not be located in archive.');
    }

    const opfXml = opfEntry.getData().toString('utf-8');
    const opfDir = path.dirname(opfEntry.entryName);

    // Extract metadata
    const titleMatch = opfXml.match(/<dc:title[^>]*>([^<]+)<\/dc:title>/i);
    const authorMatch = opfXml.match(/<dc:creator[^>]*>([^<]+)<\/dc:creator>/i);
    // The package file is XML: "Pride &amp; Prejudice", "&#8217;" are characters.
    const metaText = (m) => (m ? decodeEntities(m[1]).replace(/\s+/g, ' ').trim() : '');
    const statedTitle = metaText(titleMatch);
    const ownTitle = /^(?:untitled(?:\s+document)?|unknown|none|null|undefined)$/i.test(statedTitle) ? '' : statedTitle;
    const docTitle = options.title || ownTitle;
    const docAuthor = options.author || metaText(authorMatch) || 'Unknown Author';

    // Extract manifest items (id -> href)
    const manifest = new Map();
    const itemRegex = /<item\s+[^>]*id=["']([^"']+)["'][^>]*href=["']([^"']+)["'][^>]*>/gi;
    let itemMatch;
    while ((itemMatch = itemRegex.exec(opfXml)) !== null) {
      manifest.set(itemMatch[1], itemMatch[2]);
    }
    // Also support reversed attribute order: href then id
    const itemRegex2 = /<item\s+[^>]*href=["']([^"']+)["'][^>]*id=["']([^"']+)["'][^>]*>/gi;
    while ((itemMatch = itemRegex2.exec(opfXml)) !== null) {
      manifest.set(itemMatch[2], itemMatch[1]);
    }

    // Extract spine order (itemref idref="...")
    const spineItemRefs = [];
    const itemrefRegex = /<itemref\s+[^>]*idref=["']([^"']+)["'][^>]*>/gi;
    let refMatch;
    while ((refMatch = itemrefRegex.exec(opfXml)) !== null) {
      spineItemRefs.push(refMatch[1]);
    }

    // 3. Process spine items into chapters. License pages come out first (sourceLicense.js).
    const license = sourceLicense.epubCollector(opfXml);
    const pages = [];

    for (const idref of spineItemRefs) {
      const relHref = manifest.get(idref);
      if (!relHref) continue;

      // Filter out non-content files (CSS, images, etc.)
      const ext = path.extname(relHref).toLowerCase();
      if (!['.xhtml', '.html', '.htm', '.xml'].includes(ext)) continue;

      // Construct path inside zip
      const cleanRelHref = safeDecodeUri(relHref.split('#')[0]);
      let entryPath = opfDir ? path.posix.join(opfDir, cleanRelHref) : cleanRelHref;
      let chapterEntry = zip.getEntry(entryPath);

      if (!chapterEntry) {
        // Try fallback search by filename
        const baseFilename = path.basename(cleanRelHref);
        chapterEntry = zipEntries.find((e) => e.entryName.endsWith(baseFilename));
      }

      if (!chapterEntry) continue;

      const $ = loadPage(chapterEntry.getData().toString('utf-8'));
      license.takeFromPage($);
      pages.push({ ...this.parsePage($), pageText: visibleText(bodyNodes($)) });
    }
    license.takeFromBlocks(pages);

    const chapters = [];
    let pageLetters = 0;
    let keptLetters = 0;
    let pageWords = 0;
    for (const { blocks, chapterTitle, pageText } of pages) {
      const canonicalDoc = new CanonicalDocument(blocks);
      const plainContent = canonicalDoc.toPlainText();
      if (letters(pageText) >= MIN_PAGE_CHARS) {
        pageLetters += letters(pageText);
        pageWords += countWords(pageText);
        keptLetters += letters(blocks.map(blockText).join(' '));
      }
      if (blocks.length === 0 || plainContent.trim().length < MIN_PAGE_CHARS) continue;

      const number = chapters.length + 1;
      chapters.push({
        number,
        // A page with no heading that opens with verse is a poem without a title: its first line.
        title: chapterTitle || verseTitle(blocks) || `Chapter ${number}`,
        content: plainContent,
        canonicalBlocks: blocks,
        wordCount: canonicalDoc.calculateWordCount(),
      });
    }

    const lostShare = pageLetters > 0 ? 1 - keptLetters / pageLetters : 0;
    const integrityWarning = lostShare > MAX_LOST_SHARE
      ? `Some text of this e-book could not be read: about ${Math.round(pageWords * lostShare).toLocaleString('en-US')} of ${pageWords.toLocaleString('en-US')} words are missing from the original text shown here.`
      : '';

    if (chapters.length === 0) {
      throw new Error('Could not extract readable chapter content from EPUB.');
    }

    return {
      title: docTitle || path.basename(options.originalFilename || 'EPUB Document', '.epub'),
      // What the e-book itself says, whatever title was asked for ('' when it says none).
      ownTitle,
      author: docAuthor,
      format: 'epub',
      chapters,
      totalWordCount: chapters.reduce((sum, ch) => sum + ch.wordCount, 0),
      licenses: license.result(),
      integrityWarning,
    };
  }

  /** One page of the book as canonical blocks, with its first main heading as title. */
  parsePage($) {
    const doc = new CanonicalDocument();
    for (const block of htmlToBlocks($, bodyNodes($), { parseTable: (html) => this.parseHtmlTable(html) })) {
      doc.addBlock(block);
    }
    const blocks = doc.getBlocks();
    const heading = blocks.find((b) => b.type === 'heading' && b.level <= 2);
    return { blocks, chapterTitle: heading ? heading.text : null };
  }

  /**
   * Parses an HTML <table> into a canonical table block. Read with the page's own parser, so
   * an XHTML <td/> is one empty cell (with regexes it swallowed the next cell and shifted the
   * row) and header rows written with <td> keep their text (only <th> was read in <thead>).
   * Rows keep their order in the file; the first row is the header row.
   */
  parseHtmlTable(tableHtml) {
    const $ = loadPage(tableHtml);
    const table = $('table').first();
    if (!table.length) return null;
    const own = (el) => $(el).closest('table').get(0) === table.get(0);

    const cap = table.find('caption').filter((_, el) => own(el)).first();
    const caption = cap.length ? this.stripHtmlTags(cap.html()) : '';

    const all = [];
    table.find('tr').filter((_, el) => own(el)).each((_, tr) => {
      const cells = $(tr).children('td, th').toArray().map((cell) => this.stripHtmlTags($(cell).html()));
      if (cells.length > 0) all.push(cells);
    });
    if (all.length === 0) return null;

    const [headers, ...rows] = all;
    return {
      type: 'table',
      caption,
      headers,
      rows,
    };
  }

  /**
   * Strips HTML tags and decodes character references
   */
  stripHtmlTags(html) {
    if (!html) return '';
    return decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  }
}

module.exports = new EPUBParser();
module.exports.assertSafeArchive = assertSafeArchive;
module.exports.EPUB_LIMITS = EPUB_LIMITS;
