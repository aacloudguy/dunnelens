'use strict';
/**
 * An imported e-book keeps all of its text, and its license apart from it.
 *
 * The EPUB importer used to keep only headings, paragraphs, quotes, lists, tables and code. Verse
 * set directly in a <div> was dropped without a word: Leaves of Grass lost 119,000 of its 127,000
 * words, and its corpus baseline recorded the loss as right.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const epubParser = require('../services/ingestion/parsers/epubParser');
const ingestionService = require('../services/ingestion/ingestionService');
const { splitGutenbergText, creativeCommons } = require('../services/ingestion/sourceLicense');
const { blockText } = require('../services/ingestion/parsers/htmlBlocks');
const { countWords } = require('../utils/wordCount');

if (!process.env.DB_PATH) {
  console.error('Set DB_PATH to a test database.');
  process.exit(1);
}

const CORPUS = path.join(__dirname, 'fixtures/corpus');
const page = (body) => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Not the text</title></head><body>${body}</body></html>`;

function epub(pages, { rights = '', title = 'T', creator = 'A', names = null } = {}) {
  const bodies = [].concat(pages);
  const zip = new AdmZip();
  const add = (name, text) => zip.addFile(name, Buffer.from(text, 'utf8'));
  add('META-INF/container.xml', '<container><rootfiles><rootfile full-path="OEBPS/c.opf"/></rootfiles></container>');
  add('OEBPS/c.opf', `<package><metadata><dc:title>${title}</dc:title><dc:creator>${creator}</dc:creator>${rights ? `<dc:rights>${rights}</dc:rights>` : ''}</metadata>
    <manifest>${bodies.map((_, i) => `<item id="p${i}" href="${names ? names[i].href : `p${i}.xhtml`}"/>`).join('')}</manifest>
    <spine>${bodies.map((_, i) => `<itemref idref="p${i}"/>`).join('')}</spine></package>`);
  bodies.forEach((b, i) => add(`OEBPS/${names ? names[i].file : `p${i}.xhtml`}`, page(b)));
  return zip.toBuffer();
}
const parse = (bodies, opts) => epubParser.parse(epub(bodies, opts), {});
const shown = (blocks) => blocks.map((b) => [b.type, blockText(b)]);

(async () => {
  // T1: text outside the known tags is kept, in order; <div/> and <a/> do not swallow what follows.
  {
    const { chapters, integrityWarning } = parse(`<h2><a id="x"/>A <i>title</i></h2><div/>Loose words at the start.
      <div><div>Inside <b>W</b>ord and <a href="#n">link</a></div><p>A paragraph&#8217;s &amp; words.</p>after it</div>
      <figure><img src="a.png"/><figcaption>A caption here</figcaption></figure><section><span><p>Deep</p></span></section>`);
    assert.deepStrictEqual(shown(chapters[0].canonicalBlocks), [
      ['heading', 'A title'], ['paragraph', 'Loose words at the start.'], ['paragraph', 'Inside Word and link'],
      ['paragraph', 'A paragraph’s & words.'], ['paragraph', 'after it'], ['paragraph', 'A caption here'], ['paragraph', 'Deep'],
    ]);
    assert.strictEqual(chapters[0].title, 'A title');
    assert.strictEqual(integrityWarning, '');
  }

  // T2: lines and stanzas.
  {
    const { chapters } = parse(`<h3>Of<br/>Grass</h3><div class="v">  One line,
<br/>    two lines,
<br/>
<br/>  a new stanza.</div><blockquote>Said he,<br/>and went.</blockquote><pre>  a  b
    c</pre>`);
    const [h, one, two, quote, code] = chapters[0].canonicalBlocks;
    assert.strictEqual(h.text, 'Of Grass');
    assert.deepStrictEqual([one.text, one.verse], ['One line,\ntwo lines,', true]);
    assert.deepStrictEqual([two.text, two.verse], ['a new stanza.', undefined]);
    assert.deepStrictEqual([quote.type, quote.text, quote.verse], ['quote', 'Said he,\nand went.', true]);
    assert.strictEqual(code.text, '  a  b\n    c');
  }

  // T3: nested lists, and tables with character references.
  {
    const { chapters } = parse(`<ol><li>One<ul><li>One a</li></ul></li><li><p>Two</p></li></ol>
      <table><tr><th>Name</th></tr><tr><td>Whitman&rsquo;s &lt;book&gt;</td></tr></table>`);
    const [a, b, c, t] = chapters[0].canonicalBlocks;
    assert.deepStrictEqual([a.items, b.items, b.depth, c.items, c.start], [['One'], ['One a'], 1, ['Two'], 2]);
    assert.deepStrictEqual([t.headers, t.rows], [['Name'], [['Whitman’s <book>']]]);
  }

  // A table used for layout, and one with a caption only: their text, as text.
  {
    const { chapters } = parse(`<table><tr><td><p>Left words</p></td><td><table><tr><th>H</th></tr><tr><td>1</td></tr></table></td></tr></table>
      <table><caption>Only a caption</caption></table>`);
    assert.deepStrictEqual(chapters[0].canonicalBlocks.map((b) => b.type), ['paragraph', 'table', 'paragraph']);
    assert.strictEqual(chapters[0].canonicalBlocks[2].text, 'Only a caption');
  }

  // T4: each sample e-book, whole. The words are counted here without the importer's own code.
  for (const file of ['01-narrative/moby_dick', '01-narrative/pride_and_prejudice', '02-poetry/leaves_of_grass',
    '03-nonenglish/les_miserables_tome_1', '07-epub/common_sense']) {
    const buffer = fs.readFileSync(path.join(CORPUS, `${file}.epub`));
    const r = epubParser.parse(buffer, {});
    const inFile = new AdmZip(buffer).getEntries().filter((e) => /\.html$/.test(e.entryName)).map((e) => e.getData().toString('utf8')
      .replace(/<head>[\s\S]*?<\/head>/, '').replace(/<[^>]+>/g, ' ')).join(' ');
    const blocks = r.chapters.flatMap((c) => c.canonicalBlocks);
    const license = r.licenses[0];
    const kept = countWords(blocks.map(blockText).join(' ')) + countWords(license.text);
    assert(kept / countWords(inFile) > 0.99, `${file}: ${kept} of ${countWords(inFile)} words kept`);
    assert.strictEqual(r.integrityWarning, '', file);
    assert(!/PROJECT GUTENBERG (LICENSE|EBOOK)|PLEASE READ THIS BEFORE/i.test(r.chapters.map((c) => c.content).join('\n')), `${file}: license in the text`);
    assert.strictEqual(r.licenses.length, 1);
    assert.strictEqual(license.name, 'Project Gutenberg License');
    assert.strictEqual(license.version, undefined, 'the file states no version');
    assert.match(license.edition, /^eBook #\d+, updated [A-Z][a-z]+ \d+, \d{4}$/);
    assert.match(license.text, /^The Project Gutenberg eBook of[\s\S]*Credits:[\s\S]*THE FULL PROJECT GUTENBERG™ LICENSE[\s\S]*1\.F\.6/);
  }

  // T5: a poem by name, with its lines.
  {
    const r = await ingestionService.ingest({ fileBuffer: fs.readFileSync(path.join(CORPUS, '02-poetry/leaves_of_grass.epub')), originalFilename: 'leaves_of_grass.epub' });
    const poem = r.chapters.find((c) => c.title === 'I Sing the Body Electric');
    assert(poem.wordCount > 1000, `${poem.wordCount} words`);
    assert(poem.canonicalBlocks.some((b) => b.verse && b.text.includes('I sing the body electric,\n')));
    assert.strictEqual(r.licenses.length, 1);
  }

  // T5b: a poem without a title is named by its first line; prose without a heading stays "Chapter N".
  {
    const verse = `<div>For him I sing,<br/>I raise the present on the past,<br/>${'with time and space '.repeat(4)}</div>`;
    const prose = `<p>${'It rained all morning and nobody came. '.repeat(4)}</p>`;
    const { chapters } = await parse([verse, prose, `<h2>Titled</h2>${verse}`]);
    assert.deepStrictEqual(chapters.map((c) => c.title), ['For him I sing,', 'Chapter 2', 'Titled']);
  }

  // T6: what cannot be read is reported. (Text of a table outside its cells has no place in a block.)
  {
    const { integrityWarning } = parse(`<p>${'kept '.repeat(50)}</p><table>${'lost '.repeat(49)}<tr><td>cell</td></tr></table>`);
    assert.match(integrityWarning, /about 49 of 100 words are missing/);
  }

  // T7: other licenses. A picture's license is not the book's; nothing leaves the text.
  {
    const cc = parse('<p>This book is licensed under a <a href="http://creativecommons.org/licenses/by-sa/4.0/">Creative Commons licence</a>.</p>');
    assert.deepStrictEqual([cc.licenses[0].name, cc.licenses[0].version], ['CC BY-SA', '4.0']);
    assert.strictEqual(cc.licenses[0].text, 'This book is licensed under a Creative Commons licence.');
    assert(cc.chapters[0].content.includes('This book is licensed'));
    assert.deepStrictEqual(parse('<p>Photo: J. Doe, <a href="https://creativecommons.org/licenses/by/2.0/">CC BY 2.0</a>, in a book.</p>').licenses, []);
    const declared = parse('<p>Some words of a book.</p>', { rights: 'Creative Commons Attribution-NonCommercial 3.0' }).licenses[0];
    assert.deepStrictEqual([declared.name, declared.version], ['CC BY-NC', '3.0']);
    const plain = parse('<p>Some words of a book.</p>', { rights: 'Copyright 2019 A &amp; B' }).licenses[0];
    assert.deepStrictEqual([plain.name, plain.text], ['Copyright 2019 A & B', undefined]);
    assert.deepStrictEqual(parse('<p>Some words of a book.</p>').licenses, []);
    assert.deepStrictEqual(creativeCommons('https://creativecommons.org/publicdomain/zero/1.0/').name, 'CC0');
  }

  // T7b: a license link set straight in a <div> states the license in its sentence, not the div.
  {
    const { licenses } = parse('<div>Colophon. Set in Baskerville. This ebook is licensed under a <a href="https://creativecommons.org/licenses/by-sa/4.0/">Creative Commons BY-SA 4.0</a> license. Cover by a friend.</div>');
    assert.strictEqual(licenses[0].text, 'This ebook is licensed under a Creative Commons BY-SA 4.0 license.');
  }

  // T7c: title and author are text (entities decoded); a "%" in a file name does not stop the import;
  // XHTML's <br></br> is one line break; a ruby reading without <rp> gets brackets.
  {
    const r = parse(['<p>Line one<br></br>line two</p><p><ruby>漢<rt>かん</rt></ruby>字<ruby>字<rp>(</rp><rt>じ</rt><rp>)</rp></ruby></p>', '<p>The second page has words enough to be a page.</p>'], {
      title: 'Pride &amp; Prejudice &#8212; A Novel', creator: 'Jane  Austen&#x2019;s',
      names: [{ href: 'one%20page.xhtml', file: 'one page.xhtml' }, { href: '100%.xhtml', file: '100%.xhtml' }],
    });
    assert.strictEqual(r.title, 'Pride & Prejudice — A Novel');
    assert.strictEqual(r.author, 'Jane Austen’s');
    assert.strictEqual(r.chapters.length, 2, 'both pages read, the one with "%" in its name too');
    assert.deepStrictEqual(shown(r.chapters[0].canonicalBlocks), [['paragraph', 'Line one\nline two'], ['paragraph', '漢（かん）字字(じ)']]);
  }

  // T8: older files with only the marker lines, as EPUB and as plain text.
  {
    const start = '*** START OF THIS PROJECT GUTENBERG EBOOK T ***';
    const end = '*** END OF THIS PROJECT GUTENBERG EBOOK T ***';
    const r = parse([`<h1>Header</h1><p>Release Date: May 2, 1998 [EBook #77]</p><p>${start}</p><h2>One</h2><p>The text of the book.</p>`,
      `<p>The last words of it.</p><p>${end}</p><p>The license.</p>`, '<p>More of the license, on its own page.</p>']);
    assert.deepStrictEqual(r.chapters.map((c) => c.title), ['One', 'Chapter 2']);
    assert.strictEqual(r.licenses[0].edition, 'eBook #77, released May 2, 1998');
    assert.match(r.licenses[0].text, /Header[\s\S]*The license\.\n\nMore of the license/);

    const split = splitGutenbergText(`Header\n[EBook #77]\n${start}\n\nOne\n\nThe text.\n\n${end}\nThe license.`);
    assert.strictEqual(split.text, 'One\n\nThe text.');
    assert.match(split.licenses[0].text, /^Header[\s\S]*The license\.$/);
    const talk = 'A chapter about *** START OF THE PROJECT GUTENBERG EBOOK lines.';
    assert.deepStrictEqual(splitGutenbergText(talk), { text: talk, licenses: [] });
    const txt = await ingestionService.ingest({ rawText: `Header\n${start}\n\n${'Words of the book go on. '.repeat(20)}\n\n${end}\nThe license.`, title: 'T' });
    assert(!txt.chapters.map((c) => c.content).join(' ').includes('license'));
    assert.strictEqual(txt.licenses.length, 1);
  }

  // T9: kept with the book: facts in its metadata, the text behind its own address and in the
  // bundle for the reader companion. A dossier keeps one per source, once.
  {
    const bookService = require('../services/bookService');
    const { collectSnapshots } = require('../services/export/bundleService');
    const app = require('../server');
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const get = async (p) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}${p}`);
      return { status: res.status, body: await res.json() };
    };
    const dossier = bookService.createDossier({ title: 'Licenses' });
    const id = (dossier.book || dossier).id;
    const file = epub('<p>This book is licensed under a <a href="https://creativecommons.org/licenses/by/4.0/">CC licence</a>.</p>');
    await bookService.addContentToDossier(id, { title: 'First', fileBuffer: file, originalFilename: 'a.epub' });
    await bookService.addContentToDossier(id, { title: 'Again', fileBuffer: file, originalFilename: 'a.epub' });
    await bookService.addContentToDossier(id, { title: 'Second', fileBuffer: epub('<p>Some words of a book.</p>', { rights: 'Public domain' }), originalFilename: 'b.epub' });

    const { licenses } = (await get(`/api/books/${id}`)).body.book.metadata;
    assert.deepStrictEqual(licenses.map((l) => [l.name, l.version, l.source, l.hasText, l.text]),
      [['CC BY', '4.0', 'First', true, undefined], ['Public domain', undefined, 'Second', false, undefined]]);
    const text = await get(`/api/books/${id}/licenses/${licenses[0].id}`);
    assert.strictEqual(text.body.text, 'This book is licensed under a CC licence.');
    assert.strictEqual((await get(`/api/books/${id}/licenses/${licenses[1].id}`)).status, 404);
    const { snapshots } = await collectSnapshots({ bookId: id, get });
    assert.deepStrictEqual([...snapshots.keys()].filter((k) => k.includes('/licenses/')), [`/api/books/${id}/licenses/${licenses[0].id}`]);
    server.close();
  }

  console.log('PASS epub_text_kept_test');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
