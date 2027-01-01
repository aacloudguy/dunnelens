# Maths and tables, from import to the Lens Reading

Roadmap item 5 (December 2026). This page follows a formula and a table from the imported book
to the Lens Reading, and records what keeps each one intact. It grows with each chunk:
5a (maths through synthesis), 5b (PDF tables) and 5c (PDF maths as a layer).

## How maths is written

Maths is not a separate block type. It is LaTeX inside ordinary text, between `$…$`, `$$…$$`,
`\(…\)` or `\[…\]`. One rule says where a formula starts and ends: `findMathSpans`, in
`frontend/src/lib/mathSpans.ts` and its CommonJS copy `backend/utils/mathSpans.js`
(`math_spans_test.js` runs both on the same cases).

- A single `$` follows pandoc: `$5 and $10` stays text, and `$x^2$` is maths.
- `\$` is a literal dollar sign.
- `$$…$$` and `\[…\]` are display maths and may run over several lines; `$…$` may not.

## 5a: maths kept intact through synthesis

Every step that cleans or splits text now treats a formula as one unbreakable piece. Four
helpers in `backend/utils/mathSpans.js` do it:

| Helper | What it does | Used by |
|---|---|---|
| `maskMath(text, fill)` | Replaces each formula with filler of the same length, so an offset found in the masked copy slices the real text | sentence splitters, chunk boundaries |
| `protectMath(text)` | Swaps each formula for a private-use token, and `restore()` puts it back after a cleaner that changes length | `aiNormalizer`, the Markdown fallback cleaner, Lens quoting |
| `unbalancedMath(text)` | Lists a `$$`, `\(` or `\[` that is opened and never closed (a lone `$` is a price, not counted) | the retry guard, corpus guard C6 |
| `restoreBrokenFormulas(text, sources)` | Gives a formula the model copied without a brace (`\text{ teeth$$`) the source's own form, when the two are the same but for braces and spacing. Balanced, unmatched and ambiguous formulas are left alone | the writing step, before and after the figure check |

**Where each fix sits:**

- **Chunking** (`semantic/semanticChunker.js`). A sentence split and an oversized-chunk split
  never fall inside a formula, so the model never sees half an equation.
- **Short tables, lists and quotes are no longer dropped.** The chunker used to discard any of
  these under 75 words ("lone fragment"), so a small table never reached the model. It now joins
  the chunk next to it, whole. Because of this, some books get a few more chunks on re-import.
- **Short prose beside them is no longer dropped either** (2026-12-10). A heading, lead-in or
  caption under 75 words that sat between two tables or lists had no prose to join, so it was
  discarded: 42 pieces, about 1,300 words, over the four sample books. It now joins the table or
  list of its own section. Divider lines are skipped; they used to reach the model as JSON. Only
  a text of plain prose that is under 75 words in total still gives no chunk.
- **A joined chunk knows where its text came from** (2026-12-10). Short pieces join a chunk of
  their own chapter, never an appendix or front matter unless they are that too, and the chunk's
  `canonicalBlock` lists the source blocks of everything in it. Before, the joined piece's block
  was lost and the last lines of a chapter could be filed under the next, so **Open in original
  text** could open the wrong chapter or highlight the wrong paragraph. A chapter under 75 words
  in all (a short poem) still shares a chunk with its neighbour, filed under the longer one.
- **A shared chunk names every chapter it covers** (2026-12-11, `semantic/chunkChapters.js`).
  `GET /api/chunks/:id` and the expanded provenance add `chapters` (`id`, `title` or null,
  `firstLine`, `blockIds`), only when there is more than one. The source card lists them, each
  with its own link (`/research/:id?highlight=<chunks>&chapter=<id>`), and exports give one
  link per chapter. It is worked out from the stored block ids when asked, so books already
  imported have it too.
- Books imported before these changes need importing again to get them. Test:
  `chunk_no_lost_text_test.js`.
- **The prompt** (`synthesis/synthesisService.js`, `MATH_NOTATION_RULE`). When the source has
  maths, and only then, the compression prompt and its retry prompts ask the model to copy
  every formula exactly, with the same delimiters, never in Unicode or words, and never left
  unclosed. Books without maths get exactly the prompt they had before.
- **The retry guard** (`ai/aiRetryGuard.js`). A formula counts as one word for the "placeholder
  text" check, and a display formula ends a statement like a full stop, so dense maths is no
  longer mistaken for filler. With `mathCheck` (synthesis turns it on when the source has
  maths), an unclosed `$$`, `\(` or `\[` is a violation (`math_unbalanced`): the model is asked
  once more, and if it still fails, the output is kept and the violation is recorded on the
  chapter like any other.
- **Cleaning the model's output** (`ai/aiNormalizer.js`). Inside a formula, `<`, `>`, `*`, `_`
  and line breaks are no longer read as HTML or Markdown, and a multi-line `$$ … $$` is one
  paragraph, never a list, quote or heading.
- **Sentences** (`semantic/provenanceResolver.js` and the Reader's `types/domain.ts`). The
  splitters look for boundaries with maths masked, so `$$P(A). P(B)$$` stays in one sentence
  and the Reader no longer shows raw `$` text where a formula used to be cut in two.
  - Stored sentence indices depend on the splitter, so `sentence_splitter_version` is now `3`.
    Rows written by an older splitter keep their Source links wherever the two splitters agree
    on the paragraph, which is every paragraph without sentence punctuation inside a formula
    (`protectLegacySegments`).
- **The Markdown fallback cleaner** (`markdownParser.cleanInlineMarkdown`) and **Lens quoting**
  (`lensEditService.shown`) no longer strip `_` and `*` inside a formula, so `$a_i$` stays `$a_i$`.

**Unchanged on purpose:** word counts (`utils/wordCount.js`): the corpus bands depend on them,
so a formula still counts by its spaces.

**Tests:** `backend/tests/math_synthesis_test.js` (helpers, normaliser, every splitter, chunker,
retry guard, cleaners, prompt switch), and the corpus fixture
`backend/tests/fixtures/corpus/08-edge-cases/maths-sample.md` under guard **C6**: every formula
in the imported chapters reaches a chunk verbatim, and no chunk holds a half formula.

## 5b: tables found in PDFs

PDF text comes from pdfjs in Node (`ingestion/parsers/pdfjsParser.js`), which sees words and
their positions but no tables, so a table used to arrive as one-line paragraphs. Now the sidecar
finds tables and Node puts them in place.

**How a table travels:**

1. **Finding it** (sidecar, `parse/pdf_tables.py`, `POST /v1/parse/pdf-tables`). PyMuPDF's
   `page.find_tables()` with its default "lines" strategy: tables drawn with ruling lines or
   cell borders. Each table comes back with its page, its box in PDF user space (origin bottom
   left, the space pdfjs reports text in) and its cells. A quality filter drops grids that are
   not tables: fewer than 2 rows or 2 columns, under 60 % of cells filled, long prose cells, or
   cells holding several separate numbers (a sign that PyMuPDF merged columns). A first row of
   numbers or hex bytes stays a data row, not a header. The scan has a time budget of 0.5 s a
   page (60 s to 900 s); past it the answer says `truncated`.
   - **Tables with only a few rules** (`parse/pdf_table_rows.py`). Many books rule only the head
     and foot of a table. PyMuPDF then squeezes the rows between two rules into one, and the
     filter above drops the grid. Its rows and columns are read again from the places of the
     words inside the same box. A heading over two columns names both: FIPS 197 Table 3 has
     "Key length Nk" (4) and "Key length (in bits)" (128). Before this, the table reached the
     model as "AES-128 4 128 4 128 10", and it wrote "Nk = 128".
   - Any doubt leaves the lines as text, because a wrong grid ties figures to wrong names: a line
     with one cell (a wrapped cell, a section title, a diagram), two cells of a line in one
     column, a heading not clearly above a column or holding figures other than years, a first
     column that does not name its rows, or no column of figures.
   - **Tables with rules only under their headings** (`parse/pdf_figure_tables.py`), such as
     financial statements. `find_tables()` sees nothing there. The rows are lines of the form
     "label, figures", at least two of them with two or more figures. Each column's heading is
     what stands on the thin rule above it, and a group title ("Years ended") belongs to every
     column under its wider rule. The headings are never guessed from their places alone: tried
     on a report the code had not seen, that put group titles over the wrong columns.
   - **Tables with a rule between their rows** (`parse/pdf_row_tables.py`) and none between their
     columns, such as the tables of policy reports. Rules of one width that follow each other a row
     apart are one table, so two tables side by side are two. Between two rules stands one row: a
     label, then figures. A block of titles above the headings, set off by a wider space
     ("Scenario One"), goes to every column under it, but only if the titles together cover all
     columns of figures once. Rows without rules after the last one, or two columns with one name,
     leave text.
   - **Tables of ticks.** Most cells of such a table are empty, so the 60 % rule does not apply if
     every row and column has a name and the cells hold only ticks and crosses (`✓ ✔ ✗ ✘ ✕ ✖`).
   - **Tables printed sideways** are found with their rows as columns; the grid is turned the way
     its text runs.
   - Here too any doubt leaves text: a column without a heading on a rule, a figure in a heading,
     two figures of a line in one column, words between the headings and the figures, or a word
     beside the headings that belongs to no column.
   - Measured in December 2026: 36 tables in Apple's 10-K, 44 in Amazon's 2023 report and 91 in
     Berkshire's (0 before), and none in 980 pages of prose, papers and standards.
2. **Placing it** (Node, `ingestion/parsers/pdfTables.js`). The words inside the box leave the
   text flow, and one table block takes their place on the page, before the first line below
   the table's top edge. The block is `{type: 'table', headers, rows, detected: 'pdf',
   sourceText}`; `sourceText` is the page's lines inside the box, verbatim.
3. **Never hiding a word.** A table is used only if its cells hold every character of the text
   inside its box (spacing and ligatures aside). Otherwise its lines stay text. PyMuPDF can
   leave a cell empty: on FIPS 197 page 15 it misses the corner cell of all three matrices, so
   that page keeps its text.
4. **Research view** (`CanonicalBlock.tsx`, `DetectedTable`). A detected table shows a
   **Detected table** badge, because the grid is DunneLens's reading of the page, and
   **Show as text**, which shows `sourceText` exactly as the page has it.
5. **Synthesis.** The table goes to the model as a Markdown table, with its caption if it has
   one (`semantic/preprocessor.js`). A chunk that is only a table is exempt from the 75-word
   source floor (`synthesisService`), since a 4 × 4 matrix is 16 "words".

**Setting:** Settings → Imports → **Find tables in PDFs** (`pdfTableDetection`, on by default).
It applies to the next import. Turn it off if a PDF's tables come out wrong; re-importing then
gives the old one-line paragraphs.

**When it does not help:**

- Tables laid out with spaces only, with no rules, are not found, nor are those with a single
  column of figures (unless a rule stands between their rows) or two columns of labels. PyMuPDF's
  "text" strategy would find them, but it also cuts ordinary prose into false tables, so it is
  not used.
- A table with few rules stays text when a cell wraps onto a second line, or when section titles
  stand between its rows.
- A statement with subtotals that carry no label can be cut there: the first part is a table, and
  the rest stays text.
- A table split over two pages becomes two tables.
- If the sidecar does not answer, the import goes on without tables, and the book's
  `integrity_warning` says "Table detection incomplete (…)".

**Tests:** `backend/tests/pdf_tables_test.js` (placement, the no-hidden-words rule, the client,
the setting, the caption; no sidecar), `backend/tests/pdf_tables_sidecar_test.js` (FIPS 197 and
the 10-K end to end; needs the sidecar), `sidecars/python/tests/test_pdf_tables.py` (the
detector on generated tables and on both fixtures, FIPS 197 Table 3 cell by cell, the grids that
must stay text, the quality filter, the endpoint).

## 5c: formulas read from PDFs, kept as a layer

A PDF's text layer has no maths: pdfjs gives a formula as scattered glyphs (`a 15 = { r 120 r
121 . . . r 127 }` for a₁₅ = {r₁₂₀ r₁₂₁ … r₁₂₇}). The vendored pdfmath (`sidecars/python/pdfmath/`)
reads formulas from the glyphs' fonts and positions and writes them as LaTeX. Its reading is a
derivation, not the page's text, so it never replaces the text: it is kept beside it.

**How a formula travels:**

1. **Reading it** (sidecar, `pdfmath_sidecar/extract.py`, `POST /v1/math/extract`). For each
   formula pdfmath finds: its page (from 1), the glyph text it read (no spaces) and the LaTeX
   in `\(…\)` or `\[…\]`. It is slow, about 8 s a page on an 8 GB M1, so it has a time budget of
   12 s a page (60 s to 30 min) and runs off the sidecar's event loop. Past the budget the
   answer says `truncated` and how many pages were read.
   Node calls it with `postJsonLong` (`ai/sidecarBase.js`), not `fetch`: Node's fetch gives up
   on any answer that takes over 5 minutes to start, which a long run does. The table client
   (5b) uses it too, for long books.
2. **Placing it** (Node, `ingestion/parsers/pdfMath.js`). Each formula is looked for in the text
   of a paragraph or quote **on the same page**, with white space ignored and NFKC applied, and
   recorded on that block as `mathOverlay: [{start, end, latex, display}]`, offsets into
   `block.text`. **`block.text` is never changed.** pdfmath also "finds" much that is not
   worth typesetting, so a formula is used only when it is at least 3 characters long (or
   display maths), balanced in its brackets and not starting or ending on an operator (not a
   fragment), not prose (no 4-letter word other than a function name), more than plain digits
   and letters, not a piece of a matrix, and found whole: no letter or digit right outside it,
   and not over another formula or maths already in the text. pdfmath's spacing noise
   (`\mathrm{ }`, `\mskip 3.1mu`) is removed. On FIPS 197 (`fixtures/stress/math-heavy.pdf`)
   this keeps 16 or 17 of 595 (16 when 5b's tables are found first): subscripted state bytes like s₀,₁, a₁₅ = {…} and the ⊕ sums; the rest
   are lone symbols, fragments, table cells and prose.
3. **Synthesis** (`semantic/preprocessor.js`, `utils/mathOverlay.js` `applyMathOverlay`). The
   model gets the block's text with each formula in place, so 5a's rules carry it through to
   the Lens Reading as a formula.
4. **Research view.** The page's text, word for word, by default. When a chapter has formulas,
   the Research bar (the sticky "Original text · word for word…" line) shows **Show typeset
   formulas** on its right, next to **Delete source**. It is a quiet text button, there only
   while the open chapter has a usable layer, and pressed it reads **Show the page's text**
   (device-only, remembered; `useLayoutStore`
   `researchTypeset`). Each typeset formula is marked as derived with a dotted underline, says
   "Formula as DunneLens read it. The page has: …" on hover, and the header line reads "word for
   word, with formulas typeset by DunneLens". `frontend/src/lib/mathOverlay.ts` copies the
   backend helper; an overlay that does not fit its block's text is ignored whole.
   **Add to Lens Reading** with formulas typeset quotes the page's text, never the typeset
   formula: each formula the selection touches is taken whole as its `data-page-text`
   (`lib/formulaPageText.ts`, used by `AddToLensPopover.tsx`), since the server accepts only text
   found verbatim in the block. Plain **Copy** (Cmd+C / Ctrl+C) does the same: a selection that
   touches a typeset formula puts the page's text on the clipboard (paragraphs separated by a
   blank line), not KaTeX's text or the screen-reader label; other selections copy as usual.

**Setting:** Settings → Imports → **Read formulas in PDFs** (`pdfMathExtraction`, off by
default; `ENABLE_MATH_EXTRACTION=true` in `.env` turns the default on). It applies to the next
import. If the sidecar fails or runs out of time, import goes on and the book's
`integrity_warning` says "Formula reading incomplete (…)".

**Why it is off by default:** it adds minutes to an import (six on the 45-page FIPS 197), and
pdfmath reads many tables, diagrams and code listings as maths. The filters drop most of that,
but what is kept is still a machine's reading; the Lens Reading inherits it.

**Tests:** `backend/tests/f31_math_extractor_test.js` (the client and its budget, the matcher's
page scoping and filters, repeats, `$&` safety, the preprocessor, the setting; no sidecar) and
`sidecars/python/tests/test_pdf_math.py` (every formula has its page; the time budget).
