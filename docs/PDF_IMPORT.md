# How a PDF becomes a book

A PDF holds lines at places on pages. It does not say what a paragraph, a column or a running
head is. This page says how DunneLens decides, and how it makes sure that no text is lost.

## The steps

1. **Lines** (`sidecars/python/parse/pdf_text.py`, `POST /v1/parse/pdf-text`). PyMuPDF gives every
   line with its place, size and style. Text outside the page's visible area is left out. A page set
   sideways, or one with a rotation, is turned. Bullets from symbol fonts become `•`;
   ticks and crosses stay what they are, also where the font calls them "%" (`pdf_open.py`).
   - `pdf_open.py` first repairs fonts whose text table calls the glyph "fi" an "f" (FIPS 197 reads
     as "specifed" in every program). TeX's extension font names its large brackets only inside the
     font, so those names go into the text table too. The file itself is never changed.
   - `pdf_glyphs.py` then uses the places of the letters: a space that MuPDF puts after a joined "fi"
     or "ff" where the page has none goes ("Defi cit"), and a pair of large brackets, which TeX hangs
     above their line, goes back into it ("GF(2⁸)"). Tables get the same words.
2. **Tables** (`pdf_tables.py`, [MATHS_AND_TABLES.md](MATHS_AND_TABLES.md)). Ruled tables take the
   place of their lines, those with rules only at the head and foot too, when their columns are clear.
   Statements with rules only under their headings are read by `pdf_figure_tables.py`, tables with a
   rule between their rows, also two side by side, by `pdf_row_tables.py`.
3. **Layout** (`backend/services/ingestion/parsers/pdfLayout.js`). Pure code, no PDF library.
4. **Figures** (`pdfFigures.js` chooses, `pdf_figures.py` draws). A figure is a drawing with a
   "Figure 3." caption near it, or a picture. Its caption stays text. The words inside it leave the
   text and are kept in the block's `sourceText`. A drawing without a caption is a figure only if it
   has few words, so a frame around paragraphs never hides them.
5. **Chapters** (`services/structure/documentStructureEngine.js`): from the PDF's own table of
   contents, else from the largest headings that come back. A page with only a title belongs to the
   chapter after it, so there are no empty chapters.

Without the sidecar's lines, `pdfjsParser.js` reads them with pdfjs and the same layout follows. They
have no bold or italics, and a wrong font table is not repaired: figures in charts and tables can
come as `⟨?⟩`, and the import says so.

## The rules of the layout

| Question | Answer |
|---|---|
| Is it a running head or page number? | Only if it is the first or last line of a page, not in large type, and comes back in the same place on pages close by (or stands in such a place, clear of the text). Never by height alone |
| Are there columns? | If few lines cross a gutter and both sides are filled with text. What spans both columns is read before what is below it |
| Where does a paragraph end? | At a larger gap, an indent, an item's number or bullet, or a line that ends though the next word would have fitted. Not in the middle of a sentence |
| Does it go on over the page? | If its sentence is not finished, or the book indents its paragraphs and the next line is not indented. Notes and captions in between do not cut it |
| Does a hyphen at a line's end stay? | A soft one goes. Otherwise as the book itself writes the word elsewhere |
| Is it a heading? | If it is larger than the text, or a short line in bold. Levels follow size, then weight |
| Does a heading end the paragraph before it? | Yes, unless it is a chart's title inside a sentence: the paragraph before has no end mark, the chart's own small print or picture follows, and the text then goes on with a small letter |

A large first letter goes back on its word. Raised note numbers become `¹²`, so that a sentence still
ends at its full stop.

## Nothing is lost unsaid

`layoutPages` counts every character that comes in against the blocks that go out. Its `report` is
kept in the book's metadata as `importReport`:

- `running`: every line taken out, with how often;
- `sideways`: lines that run another way than the page (a stamp in the margin);
- `picturePages`, `failedPages`: pages without text to read;
- `missing`: characters that did not reach the book. It should be 0;
- `unreadable`: `{count, pages}` of characters whose font does not say what they are. Each stands in
  the text as `⟨?⟩`, never as an invisible code (`legacyFontNormalizer.js`).

The last four are also said on the book's page, in the **Import** line.

## Figures in the book

A figure block is `{type:'figure', image, width, height, sourceText, sourcePage}`. Its picture is
`<data folder>/storage/books/<book id>/figures/<hash>.png` (or `.jpg`), and
`GET /api/books/:id/figures/:name` answers `{image: "data:…"}`, so that bundles carry it to the tablet
like any other answer. `OriginalFigure.tsx` shows it, in Research and in Compare, with **Show the words
in the figure**. The Lens Reading and the exports do not show figures. The words in a figure are not
sent to the language model; its caption is.

## The imported file

`services/bookFiles.js` keeps it as `<data folder>/storage/books/<book id>/source.<ext>`. It goes with
the original text (delete from Research, delete, erase, replace).

## Known limits

- A drawing without a caption and with many words stays lines of text.
- Figures are in the original text only, not in the Lens Reading or the exports.
- The pieces of brackets taller than their line (⎡ ⎣) stay where they stand, as lines of their own.
- Formulas set over several lines come out in pieces, unless formula reading is on.
- Tables without ruled lines stay lines of text, and so do tables with few rules whose columns are in doubt.

Tests: `backend/tests/pdf_layout_test.js`, `sidecars/python/tests/test_pdf_text.py`.
