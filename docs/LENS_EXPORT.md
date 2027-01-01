# Export the Lens Reading (Markdown, PDF, EPUB)

Book details → **Export Lens Reading…** saves a book's Lens Reading to Downloads as a Markdown file,
a PDF or an EPUB. For several books, use Library → Select → **Export…**. It exports one book at a
time, skips books that have no Lens Reading yet and names them, and "Stop" takes effect between
books (`hooks/useBatchExport.ts`).

The dialog (`components/library/ExportLensDialog.tsx`) asks four things. It remembers them on this
device (`localStorage` `dl.lensExport`):

- **File type:** Markdown, PDF or EPUB.
- **Include the original text** (on by default). When it is on, the original follows the Lens
  Reading, and each Source link opens the paragraph that a passage came from. When it is off, the
  file holds only the Lens Reading, and each Source link becomes a note such as
  "(Source: Chapter 3, ¶12)". Paragraphs are counted the way the Reader counts them, so the note
  still points at the right place in the original book.
- **Include highlights and notes** (on by default; chunk 4b,
  `docs/LENS_EDITING_AND_ANNOTATIONS.md`). Highlighted words are marked, and each note gets a
  number after its passage and is printed at the end of its chapter under "Your notes".
  Highlights whose words are no longer in the Lens Reading go in a section "Unplaced notes" after
  the last chapter.
- **Include the distilled version** (off by default). A part "Distilled version" comes before the
  Lens Reading, with the short facts of every chapter that has them (`services/lens/distill.js`).
  Each fact ends in a link, "Lens ¶3", to the paragraph of the Lens Reading it was made from
  ("Lens table" for a table), and from there the Source links lead on. Facts older than their
  Lens Reading say so. When no chapter has them, the part is left out and the app says it.

Files are named `<Title> (Lens Reading).md`, `.pdf` or `.epub`. A file never overwrites an existing
one: the next name is `<Title> (Lens Reading) (2).pdf`, and so on. HTML export is not offered (a
user decision).

## What every file says

These exports carry the two-view rule (derived text is never presented as source) into files:

- **A notice at the top**, before any content: "Lens Reading: written by DunneLens from the
  original, not the original text." It then says how Source links work, and that a † marks a
  sentence with no source.
- **A † after every Lens sentence that has no source** in the original. These are the sentences the
  Reader shows muted with a dotted underline. The PDF and EPUB also show them in grey and underlined.
  Plain Markdown has no styling, so there the † is the only mark. The † also survives black-and-white
  printing and e-ink.
- **The reader's own paragraphs** (`docs/LENS_EDITING_AND_ANNOTATIONS.md`): their own words end
  in ‡ and carry no source and no †; original text they copied in is set as a quotation with its
  Source link; AI text they edited ends in "(edited)" with one Source link for the paragraph, and
  the words they added or changed in it are underlined, as the Reader underlines them (the word
  diff against what DunneLens wrote, `utils/wordDiff.js`; removed words are not shown). The
  notice explains ‡ and the underline when a file has them.
- **The fallback notice** on a chapter that was extracted or repeated rather than compressed, as the
  Reader shows it.
- **Its parts:** "Distilled version" when it is included, "Lens Reading", then "Original text" when it is included. In the EPUB the title is
  "<Title> (Lens Reading)", so a reading app never confuses it with the book itself.

A passage that very short chapters (poems) share has one Source link for each of them, as the
Reader's source card lists them.

The original text is the Research view's text, unaltered.

## The formats

| | Markdown | PDF | EPUB |
|---|---|---|---|
| Source links | `[Source ¶3](#src-…-p3)` to an `<a id>` before the paragraph | PDF links | links across chapter files |
| Unsourced sentences | † | grey, underlined, † | grey, dotted underline, † |
| Mathematics | as written (`$…$`) | LaTeX in a monospace font | LaTeX in a monospace font |
| Chapter titles | headings keep italics, bold and `$…$`; link tooltips and citations are plain | headings keep italics and bold, formulas in ordinary characters (L₂, R²); bookmarks are plain | as the PDF; the contents list and page titles are plain |
| Your edits | `<ins>` around added or changed words, "(edited)" | underlined, "(edited)" | as the PDF |
| Highlights | `<mark>` (no colour or typeface) | colour, typeface as a generic family (serif italic, sans, bold sans, monospace) | as the PDF |
| Notes | footnotes `[^n]` | numbered, linked both ways, at the chapter's end | as the PDF |
| Contents | headings | outline (bookmarks): parts and chapters | `nav.xhtml`: parts and chapters |
| Made by | Node | Node writes HTML; the sidecar lays it out | Node (`adm-zip`) |

- **Markdown** is CommonMark plus `~~strike~~`. Text that Markdown would read as markup is
  backslash-escaped, including `$5 and $10`, which is text by the Reader's math rule
  (`utils/mathSpans.js`). Code blocks are fenced, lists nest, and a line break inside a paragraph is
  a hard break (`\`). The anchors are inline HTML, so the links work where HTML ids do (most editors
  and previewers). They do not work on GitHub, which renames ids, or in Obsidian.
- **PDF** pages are A4, or Letter in locales that use it (the US, Canada, Mexico, the Philippines and
  a few more; `paperFor` in `lensFiles/pdf.js`). Each part and chapter starts a new page, and pages
  are numbered. MuPDF embeds its own fonts: a serif, a sans, and Droid Sans Fallback for Chinese,
  Japanese and Korean. MuPDF draws the dotted underline as a solid one.
- **EPUB** is EPUB 3. `mimetype` comes first and is stored uncompressed (the OCF rule). There is one
  XHTML file per chapter, plus a title page and the part pages. The identifier is a UUID derived from
  the book id and what is included (the original, the distilled version), so exporting a book again gives a reading app the
  same book. The language comes from the book's bibliographic record, else English.

## Limits

- **Pictures:** an import keeps only a picture's reference, so a figure appears as
  "[Figure: alt text, image not included]", as in the DunneNote export.
- **Mathematics** is not typeset; it stays as LaTeX. This is roadmap item 5.
- **Tables** are rows of cells separated by `|`, as in the DunneNote export.
- **PDF needs the sidecar**, which lays out the pages. If it is not running, the export fails with
  "Making a PDF needs the DunneLens helper process…" (503), and no file is left behind. Markdown and
  EPUB need only the backend.

Size and speed, measured on the 8 GB M1 (2026-12-04) on the largest test book (167 Lens chapters,
109 source chapters): with the original, the PDF has 916 pages (9.4 MB) and took 5.6 s at a 250 MB
peak in the sidecar; Lens only, 168 pages in 0.6 s. The EPUB with the original is 1.2 MB.

## How it is built

```
POST /api/books/:id/export/lens {format, includeOriginal, …}  backend/routes/bookRoutes.js
  └─ lensExportService.exportLens                              backend/services/export/lensExportService.js
       ├─ bundleService.collectSnapshots                        the API snapshots, as for a bundle
       ├─ lensModel.buildLensModel                              snapshots -> format-neutral model
       ├─ lensFiles/markdown.js | epub.js | pdf.js              model -> file (common.js: notices, names)
       │    └─ xhtml.js + lens.css                              shared by EPUB and PDF
       │    └─ pdf.js -> ai/pdfExportClient.js -> POST /v1/export/pdf (sidecars/python/export_pdf/)
       └─ exportPaths.js                                        Downloads (or DUNNELENS_EXPORT_DIR), free name
```

- **One model for every export.** `lensModel.js` builds the model that the DunneNote export uses too
  (`notebookExportService.js` maps it to the notebook document). The model holds:
  - blocks with inline spans and marks (`strong`, `em`, `strike`, `mono`, `math`, `unsourced`);
  - an `anchor` on each source paragraph (`src-<chapter>-p<n>`);
  - Source links that carry the chapter, paragraph number and anchor;
  - an `unsourcedEnd` marker after each sentence with no source;
  - each chapter's `title` as plain text and its `titleSpans` as imported. Titles may hold Markdown and
    LaTeX ("The *Halcyon*", "Ridge ($L_2$)"): `utils/titleText.js` (`plainTitle`, a copy of the app's
    `frontend/src/lib/titleText.ts`, checked by `chapter_title_text_test.js`) gives the plain text for
    contents lists, page names, link tooltips and citations; headings use the spans, and every format
    but Markdown sets their formulas in ordinary characters (`plainMathSpans`), since LaTeX in a
    monospace heading reads badly. DunneNote page names are plain and its headings keep the emphasis.

  The DunneNote adapter maps `math` to monospace and `unsourced` to muted, and drops the rest, so the
  notebook output is unchanged byte for byte (checked on every book in the library when this was
  built).
- **Where it goes** follows the DunneNote export: `DUNNELENS_EXPORT_DIR`, else `~/Downloads`, else
  the home folder. The file is written beside its target as `.<name>.part` and then renamed, so a
  failed export never leaves half a file. The response gives the name and the `~`-relative folder.
- **The sidecar route** `POST /v1/export/pdf` takes `{html, css, title, author, paper}` and returns
  `application/pdf` with `X-Page-Count`. It lays out one PDF at a time. Its body cap is 64 MB
  (`security/auth.py`).

## Tests

- `backend/tests/lens_export_test.js` (no sidecar) covers:
  - the model;
  - Markdown with and without the original: the notice, †, escaping, anchors that resolve;
  - EPUB structure: mimetype, manifest and spine, well-formed XHTML (checked with `xmllint` when
    it is installed), every internal link landing on an id, the nav;
  - the PDF's HTML;
  - the distilled version (L11): its part, links that land, an old one, and no change without it;
  - the route: 400, 404, 409, free names, and 503 with nothing left behind when the sidecar is down.
- `backend/tests/lens_export_pdf_test.js` (sidecar, in `MODEL_SUITES`) runs a PDF through the route
  and reads it back with pdfjs. It checks the pages, outline, metadata, †, CJK text, and that the
  Lens-only file has no internal links.
- `sidecars/python/tests/test_export_pdf.py` covers the layout (links to the right page, the outline,
  page numbers, Letter size), the route, auth, and the body cap.
- `dunnenote_export_test.js` guards the shared model from the notebook's side.
- Not automated: [epubcheck](https://github.com/w3c/epubcheck). To run it once by hand:
  `java -jar epubcheck.jar "<Title> (Lens Reading).epub"`.
