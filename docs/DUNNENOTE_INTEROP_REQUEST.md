# DunneLens → DunneNote: exporting a book as a notebook

**From:** the DunneLens project. **To:** whoever maintains DunneNote and `dunnenote-format`.
**About:** DunneNote Format 0.18 (draft), `dunnenote-format` v0.1.2. **Date:** 2026-12-01.

## What DunneLens wants to do

DunneLens is a DunneCorp reading app. It turns a book (PDF, EPUB, DOCX, …) into a **Lens Reading**,
a compressed version. Every sentence keeps a link to the source passages it came from.
DunneLens will add **Export as DunneNote notebook**, which writes one `.dunnenote` notebook per book:

```
<Book title>                      notebook root   item_meta: author, generator; tag "DunneLens"
├── Lens Reading                  section
│   └── <one page per Lens chapter>   one Rich Text canvas; each passage links to its source
└── Original text                 section
    └── <one page per source chapter> one Rich Text canvas: the book's text, unaltered
```

It is one-way. DunneLens never reads DunneNote notebooks, and it writes only new notebooks
(`Notebook::create`), never existing ones. Its native format stays `.dunnelens`, and the export is
an extra output.

**Answered:** DunneNote replied on 2026-12-01 (`../DunneNote/docs/DUNNELENS_INTEROP_REPLY.md`). All five requests are accepted, math and code as new canvas kinds; issues ISS-223–230. What changes for DunneLens is in `docs/DUNNENOTE_EXPORT.md`, "Keeping up with DunneNote".

**Status:** DunneLens ships this export (`docs/DUNNENOTE_EXPORT.md`) on `dunnenote-format` v0.1.2,
with the workarounds below. Each request, when it lands, replaces a workaround.

**This already works with v0.1.2 and no changes.** A prototype using the unmodified library
converted a real book (*Metamorphosis*: 15 pages, 15 Rich Text canvases, 34 `notebook_link`s,
`item_meta` with `source = "enrich:dunnelens"`, two tags). `dnfmt verify --full` reported
`ok — 9 checks (full)`. Its only "info" line was the expected empty search index (§12), and
`dnfmt export --md` read back what was written. So nothing below blocks a first release. The
requests make the result better: what the reader sees, and how faithful it is to DunneLens's
central rule.

## The DunneLens rule that matters here

> A Lens Reading is **loss-bounded compression, not summarisation**. Derived text must never be
> shown as if it were the source text, and every sentence must be traceable to the passage it
> came from.

The current format can say *which canvas* a passage came from, but not *which paragraph in it*.
It can label derived text only with ordinary text, which the reader can delete. Requests 2 and 3
are about these two gaps.

## Requests, in priority order

Each request says whether it changes the **format** (and so needs a schema step under the "only
adds" rule of §14) or only the **library** or the **app**. Each also gives what DunneLens does
until it ships.

### 1. Let the creator set `created_by` (library only; no format change)

§2 already defines `created_by` as "the software that created it, `<name>/<version>`". So
`dunnelens/1.2.0` conforms as it stands. But `Notebook::create` hard-codes
`format!("dunnenote-format/{}", env!("CARGO_PKG_VERSION"))`, and `format.json` is write-once, so
no caller can set it. The prototype's notebook says `created by dunnenote-format/0.1.2`.

**Proposal:**
- Add a constructor such as `Notebook::create_with(root, CreateOptions { name, created_by })`, and
  keep `create` as it is.
- Validate `created_by` as `<name>/<version>`, for example
  `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}/[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$`.
- Add `dnfmt new --created-by=<name>/<version>`.
- Optionally, add one sentence to §2: "`created_by` is informational. Readers MUST NOT change
  behaviour because of it." This makes coexistence explicit, so DunneNote treats a DunneLens
  notebook like any other.

**Until then:** DunneLens records itself in `item_meta` on the root node instead
(`generator = "DunneLens 1.2.0"`, `source = "enrich:dunnelens"`), which works today.

**Question:** would DunneNote show `created_by` anywhere (for example "Made with DunneLens
1.2.0" in notebook info)? Not required, but it is the natural place for the origin.

### 2. Paragraph anchors for `notebook_link` (format: additive)

**Problem.** `notebook_link` points at a canvas. A Lens passage comes from particular paragraphs
of a source chapter, and one Rich Text canvas holds the whole chapter (thousands of words). Today a
link can only open the top of that chapter. Using one canvas per source paragraph would avoid
this, but even the short *Metamorphosis* has about 100 paragraphs, and a long book has thousands. Laying those out as a column of canvases
would need text measurement that only DunneNote can do (see question 5).

**Proposal**, additive in the §14 sense:
- `paragraph` and `heading` gain an optional attribute `blockId`: a string matching
  `^[A-Za-z0-9_-]{1,64}$`, unique within its document.
- `notebook_link` gains an optional attribute `blockId`. When present, DunneNote opens the canvas
  scrolled to that block and briefly highlights it. When the block no longer exists, it opens the
  canvas as today.
- Editor behaviour DunneNote would need to define:
  - splitting a paragraph keeps `blockId` on the first half only;
  - pasting or duplicating drops a `blockId` that already exists in the document;
  - joining two paragraphs keeps the first one's `blockId`.
- Example:

```json
{"type":"paragraph","attrs":{"blockId":"blk-42"},"content":[{"type":"text","text":"One morning, as Gregor Samsa…"}]}
{"type":"notebook_link","attrs":{"canvasId":"<source canvas id>","blockId":"blk-42","labelSnapshot":"Source: I ¶3","notebookId":"","notebookLabelSnapshot":""}}
```

- **Compatibility:** §8 says DunneNote *refuses* documents with unknown attributes. A writer may
  therefore use `blockId` only in notebooks at the schema step that introduces it. DunneLens would
  create notebooks at that schema once a DunneNote release reads it, and keep writing 18 until
  then.

**Until then:** after each run of Lens sentences, a link opens the source chapter canvas. The
label names the paragraph and quotes its first words, so the reader can find it with search:
`Source: I ¶23 “Gregor, in contrast, had become much…”`.

### 3. A visible "derived content" marker (format: additive reserved canvas key)

**Problem.** In DunneNote, a Lens page and an Original page are both ordinary Rich Text. DunneLens
can only label the Lens text with a sentence at the top ("Lens Reading: written by DunneLens from
the original, not the original text"), which the reader can delete or edit away. DunneLens's rule
is that derived text is never presented as source.

**Proposal:** a reserved canvas settings key (§7) that DunneNote displays and keeps:

```json
"derived": {"by": "dunnelens/1.2.0", "label": "Lens Reading: written from the original, not the original text"}
```

- **Display:** DunneNote shows `label` as a small, non-editable banner or badge on the canvas
  (truncated to, say, 120 characters, plain text, escaped). A value of the wrong shape is ignored,
  as for the other reserved keys.
- **Editing:** the key stays when the text is edited, because the text is still derived.
  DunneNote MAY offer "Remove label", which deletes the key (a merge removing one key by name, §7).
- **Templates:** add `derived` to the keys a cleared canvas keeps (§9), or decide that clearing
  drops it. DunneLens does not mind which.
- **Compatibility:** an older DunneNote treats it as an unknown key, which §7 already requires
  writers to preserve. So this needs no schema step for safety, only for display.

**Until then:** the leading italic, muted sentence, the tag `DunneLens/Lens Reading` on every Lens
page, and `item_meta generator` on every Lens page.

### 4. Rich text nodes DunneLens cannot represent (format: additive; lower priority)

Source books contain things the 0.18 rich text schema has no node for. Here is what DunneLens
does without them:

| Source content | Without a node | Requested node |
| --- | --- | --- |
| Mathematics (DunneLens extracts LaTeX from PDFs) | LaTeX source in `font_family: jetbrains-mono` | `math_inline` and `math_block`, attr `tex` (required string) |
| Block quotations | paragraph with `em` | `blockquote` (blocks) |
| Code and preformatted text | one `jetbrains-mono` paragraph per line, since there is no hard break | `code_block` (text), or `hard_break` |
| Section separators | a centred paragraph `* * *` | `horizontal_rule` |
| Tables inside a chapter | rendered as text lines (a separate Data Table canvas would need a layout position) | none; DunneLens can ask again later |

Any of these would follow the same rule as request 2: written only at a schema that reads them.

### 5. Questions, so that DunneLens lays notebooks out the way DunneNote expects

1. **Text box height.** Does a Rich Text canvas grow to fit its content, or scroll inside its frame
   (`scrollTopPx` suggests scrolling)? DunneLens currently estimates a height from the word count
   (`120 + 26 × ⌈words / 11⌉` px at width 720). One frame can be a 15,000-word chapter. If DunneNote
   has, or would accept, an "auto height" behaviour or setting, DunneLens would use it.
   - **Upper limit?** Is there a maximum frame height, or a practical upper bound DunneLens
     should respect?
2. **Opening an exported notebook.** DunneLens will save `<Title>.dunnenote` (a folder).
   - Is `.dunnenote` registered as a package type on macOS (shown and opened as one item)?
   - On Windows and Linux, how should a user open it: "Open notebook…" on the folder?
   - Would DunneNote accept a zipped notebook (`.dunnenote.zip`), which is easier to send?
3. **Sibling page names.** Lens chapters can share a title, and DunneLens creates such pages as
   given (names need not be unique). Is that fine, or would DunneNote prefer them disambiguated?
4. **`enrich:dunnelens` as a metadata `source`.** Is this the intended use of `enrich:<name>`?
5. **Format drift.** DunneLens will pin a `dunnenote-format` tag and create notebooks at that
   schema, relying on DunneNote upgrading older notebooks when it opens them (§14). Is that
   upgrade path guaranteed for every 0.x schema (for example, will DunneNote at schema 25 still
   open a notebook created at 18)?

## What DunneLens does on its side (for information)

- Builds the export with the `dunnenote-format` library at a pinned tag (MIT, compatible with
  DunneLens's AGPL), as a small Rust program the desktop app runs. It never writes SQLite itself.
- Builds that program with the toolchain in `rust-toolchain.toml` (1.95.0), because fold v1
  depends on the Rust version's Unicode tables (§11).
- Includes in its own test suite: export a fixture book, then `dnfmt verify --full` with no
  findings, then read back through `dnfmt export --json`.
- Leaves the search index empty, never writes `.state/`, `.settings/` or `attachments/`, and does
  not set `hidden`, form, caption or template keys.

## Summary of asks

| # | Ask | Kind | Blocks a first release? |
| --- | --- | --- | --- |
| 1 | `created_by` settable via the library and `dnfmt new` | library | no (workaround: `item_meta`) |
| 2 | `blockId` on paragraph/heading and on `notebook_link` | format, additive | no, but it is the biggest quality gap |
| 3 | Reserved `derived` canvas key, shown by DunneNote | format, additive key | no (workaround: a text line) |
| 4 | Math, blockquote, code, rule nodes | format, additive | no |
| 5 | Answers to the five questions | answers | partly (1 and 2 shape the layout) |
