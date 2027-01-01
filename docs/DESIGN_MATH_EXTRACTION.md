# F31: Formulas read from PDFs (pdfmath)

**Current design: roadmap 5c, "PDF maths as a layer". The full account, with the filters,
settings and tests, is in [`MATHS_AND_TABLES.md`](MATHS_AND_TABLES.md#5c-formulas-read-from-pdfs-kept-as-a-layer).**

## Problem
A PDF's text layer has no maths. pdfjs (`backend/services/ingestion/parsers/pdfjsParser.js`,
where all PDF text comes from) gives a formula as scattered glyphs, so neither the reader nor
the model sees its structure.

## Pieces
1. **Sidecar** (`sidecars/python/pdfmath_sidecar/extract.py`, `POST /v1/math/extract`): the
   vendored, unmodified pdfmath (`sidecars/python/pdfmath/`, `VENDORED.md`) finds formulas
   (`find_equations`, `parse_region`, `to_latex`) and returns, per formula, its 1-based
   `page`, `text_original` (the glyphs, no spaces) and `latex` in `\( \)` or `\[ \]`. Pages
   are read one at a time under a time budget (12 s a page, 60 s to 30 min), off the event
   loop; past the budget the answer says `truncated`.
2. **Node client** (`backend/services/ai/mathExtractor.js`): `extractMath(pdf, {pageCount})`
   sends the budget and waits a minute longer; `null` when the sidecar is down or errs.
3. **Matcher** (`backend/services/ingestion/parsers/pdfMath.js`): `attachMathOverlays` finds
   each usable formula in a paragraph or quote on the same page and records
   `block.mathOverlay = [{start, end, latex, display}]`. **`block.text` is never changed**:
   Research shows the source word for word.
4. **Use**: `semantic/preprocessor.js` applies the layer to synthesis input
   (`utils/mathOverlay.js`); Research typesets it only on request ("Show typeset formulas"),
   marked as derived (`CanonicalBlock.tsx` `FormulaLayerText`).

## Setting
`pdfMathExtraction` (Settings → Imports → Read formulas in PDFs), off by default. The old
`ENABLE_MATH_EXTRACTION` environment variable only sets that default.

## History
Before 5c, an `ENABLE_MATH_EXTRACTION` hook in `ingestionService.js` replaced
`text_original` with the LaTeX in chapter content and blocks with `replaceAll`, across every
page. That broke the rule that Research is the verbatim source, matched short strings
anywhere (a `≤` on page 8 rewrote every `≤` in the book), and missed nearly all formulas
because pdfjs text has spaces where pdfmath's has none. It was removed in 5c.
