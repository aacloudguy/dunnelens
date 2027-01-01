# Export as DunneNote notebook

Book details → **Export to DunneNote** saves the book as a DunneNote notebook (`<Title>.dunnenote`, a
folder) in Downloads. It is an **export**: a one-way copy for DunneNote users. DunneLens never reads a
notebook back, and its own format stays the `.dunnelens` bundle (`docs/BUNDLE_FORMAT.md`).

For several books, use Library → Select → **Export to DunneNote** (`hooks/useBatchExport.ts`). It
exports one book at a time, each to its own notebook. Books without a Lens Reading are skipped and
named, and "Stop" takes effect between books.

- Format: DunneNote Format 0.18 (schema 18), written with the MIT
  [`dunnenote-format`](https://github.com/aacloudguy/dunnenote-format) library at tag `v0.1.2`.
- What DunneLens has asked DunneNote to add, and what it does meanwhile:
  `docs/DUNNENOTE_INTEROP_REQUEST.md`.

## What the notebook holds

```
<book title>                 item_meta author, generator ("DunneLens <version>"); tag "DunneLens"
├── Lens Reading             one page per written Lens chapter
│                            meta generator, dunnelens-kind = lens-reading; tag "DunneLens/Lens Reading"
└── Original text            one page per source chapter: the text as imported
```

Each page has one Rich Text box. All metadata has `source = "enrich:dunnelens"`.

A **Lens page** has:
- the chapter title;
- a muted notice: "Lens Reading: written by DunneLens from the original, not the original text…".
  This keeps the rule that derived text is never shown as source;
- the fallback note when the chapter fell back, as the Reader shows it;
- the text.

Its sentences are counted exactly as the Reader counts them: `p.sentences`, or
`provenanceResolver.splitIntoSentences` after the Reader's `[Source N]` cleanup. After the last
sentence of each provenance run there is a `notebook_link` to the source chapter's page, placed
where the Reader puts a Source chip. Its label is short, `Source ¶23`, because DunneNote draws a link
as one piece that never wraps: a long label runs past the text box and is clipped. The chapter and
the paragraph's first words follow in italics as ordinary text, which wraps:
`Source ¶23 (I: “Gregor, in contrast, had become much…”)`. In DunneNote a link is followed with
⌘-click (Ctrl-click on Windows and Linux) or ⌘-Enter; a plain click only places the caret, and the
notice says so. A passage shared by very short chapters (poems) gets one link, with its chapter and
first words, for each of them. A sentence that no run covers, or any sentence in an ungrounded paragraph, is muted
(`#6b7280`). `[Source N]` tags, and lists such as `[Source 5, Source 6]`, are removed.

An **Original page** maps canonical blocks as follows:

| Block | In the notebook |
| --- | --- |
| headings | headings (levels 1–3) |
| paragraphs | paragraphs |
| quotes | italic paragraphs |
| code | one monospace paragraph per line |
| separators | `* * *`, centred |
| lists | lists; an ordered list's `start` becomes `order`. A nested Markdown run (`depth`) is nested in the last item of the list one level up, and the parent list continues after it as one list (`nestLists`); a run with no parent stays a list of its own |
| callouts | the title in bold, then the text |
| tables | the caption, then the rows as `a \| b` lines |

The Reader's inline markup becomes marks: `**bold**`, `*italic*`, `` `code` ``, `~~strike~~`.
In a paragraph the reader edited ("(edited)"), the words they added or changed are underlined
(`underline`), as the Reader underlines them; the notice at the top of each Lens page then says so.
They nest as written (`**bold *and italic***`); the Reader and the export find the same spans
(`frontend/src/lib/emphasis.ts` and its copy `backend/utils/emphasis.js`, kept in step by
`f_nested_emphasis_test.js`).
Mathematics keeps its delimiters in a monospace font, because the format has no math node yet.

Imported Markdown keeps its links and pictures as text, and the export turns them into:
- `[text](https://…)`: a real link (a `link` mark). Only `http`, `https` and `mailto` targets are
  kept; the exporter refuses any other.
- `[text](chapter2.md)`, a link to a file of the original book: its text only, since nothing in the
  notebook can open it.
- `![alt](assets/fig.png)`: the italic placeholder `[Figure: alt, image not included]`. An import
  keeps the reference, never the picture file, so there is nothing to put in the notebook.

## How it is built

```
POST /api/books/:id/export/dunnenote          backend/routes/bookRoutes.js
  └─ notebookExportService.exportNotebook      backend/services/export/notebookExportService.js
       ├─ bundleService.collectSnapshots        the same API snapshots as a bundle (loopback GETs)
       ├─ buildNotebookDoc                       snapshots -> the exporter's document (below), drawn
       │                                         from lensModel.js, the model the Markdown, PDF and
       │                                         EPUB exports share (docs/LENS_EXPORT.md)
       └─ runExporter                            spawns dunnelens-notebook --out <path>, doc on stdin
            └─ tools/dunnenote-export            Rust, dunnenote-format v0.1.2: write, then verify
```

- **Where it goes** (`exportPaths.js`, shared with the Lens Reading files). The notebook goes to `DUNNELENS_EXPORT_DIR` if it is set (the tests use this),
  else `~/Downloads`, else the home folder. It takes a free name (`Title.dunnenote`,
  `Title (2).dunnenote`, …), so an existing notebook is never overwritten. The response gives the
  name and `~`-relative folder only.
- **Checked before it is reported.** The exporter runs the library's full `verify`. It treats any
  warning or error as a failure, and on failure it deletes the folder it created.
- **Finding the program.** The backend looks for `DUNNELENS_NOTEBOOK_BIN`, then
  `backend/bin/dunnelens-notebook` (release builds), then
  `tools/dunnenote-export/target/{release,debug}/`. If none exists, the export answers 503
  `NOTEBOOK_EXPORTER_MISSING`.
- **Build.** Run `npm run build:notebook-exporter` (cargo, run from the crate folder). The release
  build's `notebook` stage does the same, copies the binary into the staged `backend/bin`, checks
  that it runs, and signs it on macOS. On Windows it travels inside `backend.7z`.
- **Toolchain.** The crate pins Rust 1.95.0 (`rust-toolchain.toml`), the toolchain of
  `dunnenote-format` and DunneNote. Fold v1, used for tags and metadata values, depends on the Rust
  version's Unicode tables.
- **Tests:**
  - `backend/tests/dunnenote_export_test.js` (in `npm test`) builds the exporter if needed, exports
    a seeded book through the route, and checks the notebook's database;
  - `cargo test` in `tools/dunnenote-export` covers writing and the format rules.

## The exporter's document (version 1)

JSON on stdin. Unknown fields are refused.

```json
{
  "version": 1,
  "metaSource": "enrich:dunnelens",
  "notebook": { "name": "…", "meta": [["author", "…"], ["generator", "DunneLens 1.2.0"]], "tags": ["DunneLens"] },
  "sections": [
    { "name": "Lens Reading", "pages": [
      { "key": "lens:<id>", "name": "…", "meta": [["generator", "…"]], "tags": ["DunneLens/Lens Reading"],
        "blocks": [
          { "type": "heading", "level": 1, "spans": [{ "text": "…" }] },
          { "type": "paragraph", "align": "center", "spans": [
            { "text": "…", "marks": ["strong", "em", "strike", "mono", "muted"], "href": "https://…" },
            { "link": { "page": "src:<chapter id>" }, "label": "Source ¶3" }, { "text": " " }, { "text": "(I: “…”)", "marks": ["em"] } ] },
          { "type": "list", "ordered": false, "items": [[{ "text": "…" }],
            { "spans": [{ "text": "…" }], "lists": [{ "type": "list", "items": [[{ "text": "…" }]] }] }] },
          { "type": "list", "ordered": true, "start": 2, "items": [[{ "text": "…" }]] } ] } ] }
  ]
}
```

- **Pages and links.** Pages are created in document order. A link names another page by `key`,
  and a key that no page has fails the export.
- **Names.** Names follow the format's rules (1–255 bytes, no line breaks); longer names are cut.
- **Text boxes.** Each box is 720 px wide, and its height is estimated from its text, because
  DunneNote does not size boxes to their content.
- **Output.** On success the program prints one JSON line,
  `{"ok":true,"notebook_id","sections","pages","links","checks_run","findings"}`. On failure it
  prints `{"ok":false,"error"}` and exits 1.

## Keeping up with DunneNote (from DunneNote's reply)

DunneNote's reply is `../DunneNote/docs/DUNNELENS_INTEROP_REPLY.md` (2026-12-01).

- **Move the pin forward with DunneNote's releases.** DunneNote opens notebooks only one or two
  schema versions behind its own. Older ones need its separate migration tool, and a DunneNote at
  schema 25 will not open a notebook created at 18. So when a DunneNote release raises the schema,
  raise the `dunnenote-format` tag in `tools/dunnenote-export/Cargo.toml`. Each step only adds, so
  the document should not need to change. Then run `cargo test` and `dunnenote_export_test.js`.
- **Never use a new node, attribute or key before its schema.** §8 refuses unknown attributes, so a
  notebook that uses one early is refused by every released DunneNote. Write each feature only
  from the schema that introduces it, and only once a DunneNote release reads that schema.
- **Accepted on DunneNote's side, none of it dated yet:**

  | Issue | What | Replaces |
  | --- | --- | --- |
  | ISS-224 | `Notebook::create_with(… created_by …)` (library only, `0.1.x`) | the `generator` metadata as the only origin; DunneNote will show "Made with DunneLens …" |
  | ISS-223 | `blockId` on paragraphs and headings, and on `notebook_link` | the paragraph number and opening words after each link |
  | ISS-225 | reserved canvas key `derived: {by, label}`, shown as a badge; templates drop it | the notice paragraph |
  | ISS-227 | `blockquote`, `horizontal_rule`, `hard_break` nodes | `em` quotes, a centred `* * *`, one paragraph per code line |
  | ISS-226 | a Math canvas kind (LaTeX source); inline math anchored with `canvas_anchor` (schema 19, design to be agreed with us) | LaTeX in a monospace font |
  | ISS-230 | a Code canvas kind | monospace paragraphs |
  | ISS-228, ISS-229 | `.dunnenote` registered as a macOS package; `.dunnenote.zip` opened by extracting | "Open notebook…" on a folder |

- **Text boxes:** they are fixed frames that scroll inside, with no maximum height (a
  720 × 502,568 px frame is a case DunneNote tests), so the height estimate is safe at any size.
  Duplicate page names are fine.

## Known limits (until DunneNote adds what `DUNNENOTE_INTEROP_REQUEST.md` asks for)

- **Links reach the chapter, not the paragraph.** The paragraph number and opening words after each
  link let the reader find the passage with search.
- **`created_by` in `format.json` reads `dunnenote-format/0.1.2`.** The library does not let the
  caller set it yet. The notebook's `generator` metadata names DunneLens.
- **The "derived text" notice is ordinary text,** which the user can edit or delete in DunneNote.
- **No math, quote or code nodes yet,** so these use the fallbacks above.
