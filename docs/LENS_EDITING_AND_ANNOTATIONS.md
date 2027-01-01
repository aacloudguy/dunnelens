# Your own Lens Reading: editing, highlights and notes

Roadmap chunk 4. The reader can make the Lens Reading their own: change it, add to it, and copy
passages of the original text into it (chunk 4a), and highlight it and write notes on it (chunk 4b,
[Highlights and notes](#highlights-and-notes-chunk-4b) below).

The two-view rule still holds. Every Lens block says who wrote it, so derived text is never shown as
if it were the source, and the reader's words are never shown as if DunneLens wrote or sourced them.

## Who wrote a block (`origin`)

A Lens block (`smart_chapters.metadata_json.canonicalBlocks[]`) may carry `origin`:

| origin | Meaning | Reader | Provenance | Exports |
|---|---|---|---|---|
| missing (`ai`) | written by DunneLens | as before | as before | as before |
| `edited` | AI text the reader changed; `ai: {block, row}` is what DunneLens wrote | a dashed rule, the changed words underlined, "Edited by you · Show changes · Undo my edit" | the paragraph keeps its sources, not its per-sentence links | "(edited)" after it, the changed words underlined, one Source link |
| `quoted` | original text the reader copied in; `source: {chapterId, blockId}` | italic with a rule, Source chip | exact row, method `quoted` | set as a quotation, with its Source link |
| `yours` | the reader's own words | a coloured rule, never the "unsourced" style | none | ‡ after it (the notice explains it) |

Each block also has an `id`. Synthesis now writes `lp-<8 hex>`. A block written before ids existed
reads back as `lp-i<position>` (`smartChapterRepository.formatRow`); the first save stores that id.

The server decides `origin` on save (`backend/services/lens/lensEditService.js`):
- an unchanged block keeps what it had (origin, source, sentence offsets);
- a changed AI or edited block becomes `edited`; a new block is `yours`;
- **paste detection:** a changed or new paragraph whose text is in one of the book's original
  paragraphs (whitespace ignored, at least 40 characters) becomes `quoted` with that source. A
  block that names its source is believed only if its text really is in that paragraph.

Provenance rows (`paragraph_attributions`) are keyed by paragraph index, so a save re-indexes them
by block id. Nothing in a save calls a model or the LLM. "Re-check sources" stays a separate
action (`provenanceResolver.verifyRepresentation`, which can use the LLM).

## Seeing and undoing edits

An edited block carries `ai: {block, row}`: the block as DunneLens wrote it (no id, origin or
source) and its provenance row then (or null). Only the server sets it (`cleanBlock` drops one sent
by a client); a second edit keeps the first original. For blocks edited before `ai` existed,
`withAiOriginals` (used by `GET /api/smart-chapters/:id`) finds it, read only, in the newest version
DunneLens wrote, which `prune` always keeps; a block whose id is not there has no `ai`, and only
History can restore it.

- **In place:** the Reader diffs the two plain texts word by word (`lib/lensBlocks.ts` `wordDiff`;
  a formula is one word) and draws the added or changed words as `<ins class="lens-ins">`, through
  the highlight renderer (a `Highlight` of `kind: 'edit'`), so highlights and maths still work.
- **Show changes** (per passage) or **Show all changes** (the line under "Lens Reading" when a
  chapter has edits) swaps the passage for the full diff: removed words struck through.
- **Undo my edit** (`POST /api/smart-chapters/:id/blocks/:blockId/revert`, `revertEdit`) puts the
  block back with its provenance row, per-sentence links included, in one save (History reason
  `undo-edit`). In the editor the same button puts DunneLens's words in the draft; on Save, a
  paragraph whose words equal what DunneLens wrote becomes DunneLens's again, with its row.

## API

| Route | Does |
|---|---|
| `PUT /api/smart-chapters/:id/blocks` `{baseVersion, blocks}` | Replaces the chapter's blocks. `baseVersion` is the `updated_at` the editor loaded; a different one is refused (409, `code: 'stale'`). 400 for unknown block types, bad ids, too much text. |
| `POST /api/smart-chapters/:id/quote` `{sourceChapterId, blockId, text?, afterBlockId?}` | Inserts original text as a `quoted` paragraph: after `afterBlockId`, else near its source (below), else at the end. `text` must be in the paragraph. |
| `POST /api/books/:id/quote-into-lens` `{sourceChapterId, blockId, text?, smartChapterId?}` | The same, into the Lens chapter written from that passage (409 `no_lens_chapter` when none is). |
| `POST /api/smart-chapters/:id/blocks/:blockId/revert` | Undo my edit: the block as DunneLens wrote it, with its provenance (409 `not_edited`, `no_original`). |
| `GET /api/smart-chapters/:id/versions` | The chapter's history, newest first. |
| `POST /api/smart-chapters/:id/versions/:vid/restore` | Puts a version back; the current state is kept first, so a restore can be undone. |

## Where copied text lands

Setting **placeQuotesNearSource** (Settings → Editing → "Place copied text near its source", on by
default, `settings.json`). Off: at the end of the chapter. On (`lensEditService.placeNearSource`):

1. **Below the paragraph most specifically about it:** of the Lens paragraphs whose sources include
   the passage's chunk, the one citing the fewest chunks, earliest on a tie. A paragraph citing 4
   chunks or more (`OVERVIEW_CITES`) is an overview, such as a closing summary, and is skipped:
   picking the *last* citing paragraph, as before, put nearly every copy under the summary at the
   end. Quotes already below that paragraph stay in source order with the new one.
2. **Else by its place in the original:** each block takes the earliest source position it cites
   (chapter number, chunk sequence; a quote, its own block's; a block citing nothing, the one
   before it). The copy goes before the first block that comes later in the original, and before
   the headings that open that block's section (never above the chapter's first block).
3. **Else** (nothing later) at the end.

The copy can be moved afterwards in Edit (below). Copies made in the editor by pasting stay where
they are pasted.

**Copied text: Below · Beside** (Settings → Appearance; device-only, `dl.layout`
`copiedTextLayout`, default Below). Beside puts the quotes that follow a paragraph in a margin
column next to it, like an annotated edition (`lib/lensBlocks.ts` `groupCopiedText`; CSS in
`styles/canonical.css`, a container query on `.reader-canvas`, so with no room, such as a narrow
window or the Notes panel open, they show below). Only the Reader's layout changes: the stored
blocks, exports and bundles keep the quotes below their paragraph.

## History (schema v5)

`smart_chapter_versions` keeps the state before every save, restore and re-synthesis of an edited
chapter, and before a new chapter plan replaces the chapters (`reason`: `edit`, `restore`,
`resynthesis`, `replan`). It keeps the newest 20 per chapter, plus always the newest version as
written by DunneLens (`kind: 'ai'`). Rows belong to the book (deleted with it), not to the smart
chapter row, because a new chapter plan deletes and recreates those rows (F52).

## Re-synthesis never replaces edits silently

Compressing an edited chapter again is refused with 409 `code: 'has_edits'` unless the request has
`confirmReplaceEdits: true` (`POST /api/smart-chapters/:id/resynthesize`,
`POST /api/books/:id/chapters/:cid/resynthesize`, and the whole book's `POST /api/books/:id/resynthesize`,
which also reports `editedChapters`). The Reader and the Book page ask first; the edited version
goes to History (Reader → More → **Earlier versions**). "Compress all remaining" only writes pending chapters, so it never meets an edit.

## In the app

- **Reader → More (`···`, right end of the top row) → Edit this chapter** (desktop): click a passage to change it (Cmd-Enter or "Done with this
  passage"), add a paragraph or heading below, move or delete. Tables and callouts can be moved or
  deleted, not edited. Save stores everything at once (one History entry); Discard drops the draft.
- **Moving and deleting passages in Edit** (quotes, your own text, any block): drag a passage by
  its grip (the dotted handle at its left) to a gap, shown by a line, or onto the bin that replaces
  the hint in the editor bar while dragging, to delete it. Near the window's top or bottom edge
  the page scrolls; Esc cancels. Or **Cut** (scissors, right-hand column, or Cmd/Ctrl+X on a
  passage) and choose **Paste here** in a gap (or Cmd/Ctrl+V on a passage to paste below it); a cut
  passage never pasted is deleted when you save, and **Put back** in the bar undoes the cut. Move up,
  Move down and Delete stay for the keyboard. Dragging uses pointer events, not HTML drag and drop,
  which the shell's file-drop handling blocks on Windows.
- **Edited passages** stand out in the Reader: a dashed rule, the words you added or changed
  underlined, and under the passage "Edited by you · Show changes · Undo my edit". Under "Lens
  Reading" a line counts the chapter's edits, with **Show all changes**. In Edit, an edited
  passage's badge has **Undo my edit** too.
- **Reader → More → Earlier versions:** earlier versions with their reason; Restore.
- **Research view:** select text in one paragraph → **Add to Lens Reading** → it is added as a
  quotation to the Lens chapter written from it, with a button to open that chapter.
- **iPad, iPhone, Android:** edits arrive in the bundle's snapshots and show as on the desktop; the
  companion has no editing.

## Highlights and notes (chunk 4b)

Highlights go on the **Lens Reading only** (the original text stays untouched, as the two-view rule
requires). Each highlight has a colour, a typeface and an optional note. They are stored apart
from the Lens text, so editing a chapter or compressing it again never deletes one.

### What is stored (schema v6, `annotations`)

| Column | |
|---|---|
| `id` | `ann-<uuid>` |
| `book_id` | the book; deleted with it (lifecycle operation D only) |
| `smart_chapter_id` | the Lens chapter. No foreign key: an annotation outlives a new chapter plan |
| `ranges_json` | `[{blockId, start, end, text}]`, one per unit the highlight covers, in reading order |
| `quote_exact`, `quote_prefix`, `quote_suffix` | the words (ranges joined by a line break) and up to 32 characters either side |
| `colour` | `yellow`, `green`, `blue`, `pink`, `purple` |
| `font` | `reading` (Literata), `italic`, `sans` (Manrope, the UI face), `display` (Montserrat), `mono` |
| `note` | plain text, any number of lines, at most 10,000 characters |

Lifecycle operations A, B and C leave annotations in place; their words may be gone, and then
they show as "couldn't find" (below). Operation D, which erases the book, deletes them.

### Where a highlight is: plain text offsets

Offsets count characters of a **unit's plain text**: the words the Reader shows, without inline
markup (`**`, `*`, `` ` ``, `~~`, link syntax), with `\$` as `$`, figures left out, and each piece of
mathematics kept whole in its source form (`$x^2$`). A unit is a Lens paragraph (its sentences as
shown, joined by one space), a heading, a quote, a callout's text, or one plain list item (key
`<block id>/<item index>`). Tables and code carry no highlights.

Two copies build this text and must agree: `frontend/src/lib/inlineLeaves.ts` (the Reader's own
inline parsing, as leaves) and `backend/services/annotations/anchor.js`. A paragraph's sentences
are mended first, where the splitter cut a link or emphasis, by `frontend/src/lib/sentenceMend.ts`
and its copy `backend/utils/sentenceMend.js` (the exports use it too);
`annotations_exports_safety_test.js` runs both copies on the same cases.
`backend/tests/annotation_ranges_test.js` runs both on the same cases. Raw Markdown offsets were
the first plan; they were dropped because the Reader shows cleaned sentences (Source tags removed,
split links mended), which do not line up with the stored Markdown.

### Anchoring: anchored, moved, orphaned

`GET /api/books/:id/annotations` resolves every annotation against the current Lens text, at read
time, so the Reader, bundles and exports always agree:

- **anchored**: every range still holds its words.
- **moved**: the words were found again, in the same chapter first, then anywhere in the book;
  ties are broken by the remembered prefix and suffix, the same block, and the nearest offset.
  Words are found only as whole words ("art" never lands in "start"), unless the remembered
  prefix or suffix shows the highlight began or ended inside a word; scripts written without
  spaces (Chinese, Japanese, Thai) have no word edges to keep.
  The new place is written back, so the next read finds it anchored.
- **orphaned**: the words are gone (all ranges must be found; never half a highlight). Kept, with
  its note, until the reader deletes it.

Moving a paragraph in Edit (dragging, Move up/down, Cut and Paste here) keeps its block id and
its words, so its highlights stay **anchored** and go with it (`annotations_test.js` T8). Only
changing the words themselves can make a highlight moved or orphaned.

The Reader then places each range in what it actually renders (`resolveLocal`: at its offsets,
else the nearest occurrence of its words), so a small difference between the two copies never
puts a highlight on the wrong words.

### API

| Route | Does |
|---|---|
| `GET /api/books/:id/annotations` | Every annotation, resolved, in reading order (orphans last). Bundles carry this path. |
| `POST /api/annotations` `{bookId, smartChapterId, ranges, prefix, suffix, colour, font, note}` | Creates one (201). 400 for bad ranges, colours or fonts; 404 for an unknown book or a chapter of another book. |
| `PATCH /api/annotations/:id` `{colour?, font?, note?, ranges?, prefix?, suffix?, smartChapterId?}` | Changes its style or note, and/or its words ("Change words": new ranges, checked as on create, in a chapter of the same book; colour, typeface and note stay). |
| `DELETE /api/annotations/:id` | Deletes it. |

### In the app

- **Select words in the Lens Reading** (desktop): a popover offers the five colours (a click
  highlights), the typeface, how far to snap the selection (Exact, Words, Sentence, Paragraph;
  Words by default) and **Add note**. The choices are remembered on this device (`dl.annotate`).
  A selection may cross paragraphs. Mathematics is never cut.
- **Click a highlight** to change its colour or typeface, write or change its note
  (Cmd-Enter saves), or delete it. A highlight with a note is underlined.
- **Change words** (same card, beside Delete highlight): the highlight's words are selected;
  widen or narrow the selection with Shift-click or Shift (+ Option) and the arrow keys, or
  select other words, snapped as chosen, then **Use these words** (Cancel or Esc leaves it as it
  was). It keeps its colour, typeface and note. While choosing, clicks in the text only select.
  The Reader's arrow-key chapter navigation ignores arrows with Shift, Option, Cmd or Ctrl, and
  is off while editing, so extending a selection never turns the page.
- **In Edit** the same popover works (`useLensAnnotator.tsx`, shared by `ReaderView` and
  `LensEditor`): a drag across a passage's words selects them to highlight, and only a click
  (an empty selection) opens the passage for typing. Highlights are drawn in Edit, and a click on
  one opens it. Only passages unchanged since the last save are highlightable (`data-ann-unit`),
  because ranges are offsets in the saved text; selecting in a changed or new passage shows "To
  highlight words in a passage you changed or added, save first." in the editor bar.
- A click that ends a selection, or lands on a highlight, does not start reading aloud there.
- **Reader → Notes** (top row, left of More) opens a panel with this chapter's or the whole book's highlights in reading
  order; choose one to go to it (another chapter opens first). Orphaned ones are listed under
  "Couldn't find in the current text", to read, copy or delete.
- **iPad, iPhone, Android:** highlights and notes come in the bundle and show as on the desktop;
  tapping a highlight shows its note, and the panel is read-only. A bundle made before chunk 4b
  answers with no annotations (`optional_snapshot` in `src-tauri/src/bundle_store.rs`).
- **Exports** (`docs/LENS_EXPORT.md`): "Include highlights and notes", on by default.
  The DunneNote export does not carry them yet.

Colours are the `--hl-*` tokens in `styles/tokens.css`, one set per theme; `check:contrast`
checks ink and muted ink on each.

## Tests

`backend/tests/lens_edit_test.js` (ids, save and re-index, paste detection, both quote routes,
history and restore, the re-synthesis guard, the bundle, migration v5). `quote_placement_test.js`
(where a copy lands: most specific paragraph over the summary, source order under one paragraph,
by position at the top, middle, before a section heading and at the end, the setting off).
`lens_blocks_layout_test.js` (`groupCopiedText` for Beside, `moveToGap` for dragging, `wordDiff`).
`lens_undo_edit_test.js` (the original kept on edit and from history, Undo my edit with its
provenance, typing the original back, refusals, a client cannot set `ai`). `lens_export_test.js` L7
covers the three origins in Markdown and EPUB, and checks unedited output is unchanged.

`annotations_test.js` (plain text, create/change/delete and validation, anchored/moved/orphaned
with write-back, a highlight across paragraphs, the bundle snapshot, lifecycle A/B keep and D
erases, migration v6); `annotations_exports_safety_test.js` (the mended sentences, whole-word
search, a change of words with a bad colour saves nothing); `annotation_ranges_test.js` (the two plain texts agree; snapping; cutting
rendered text at highlight edges; local resolution); `lens_export_test.js` L8 (highlights, notes and
unplaced notes in Markdown, EPUB and the PDF's HTML); Rust `bundle_store` tests (the fixture's
annotations, the fallback for older bundles).
