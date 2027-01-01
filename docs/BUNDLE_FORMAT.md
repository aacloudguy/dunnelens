# .dunnelens bundle format (version 1)

Phase 5.1. A bundle carries one book from the desktop app to the DunneLens reader companion on iPad and iPhone. The companion cannot run the import and synthesis pipeline: that needs Node, a Python sidecar and local models. It reads, shows provenance, opens the original text, and reads aloud with the system voice.

## Making one

`POST /api/books/:id/export` returns `application/zip` with `Content-Disposition: attachment; filename*=UTF-8''<title>.dunnelens`. Implementation: `backend/services/export/bundleService.js`. Tests: `backend/tests/phase5_1_bundle_export_test.js`.

On the desktop, **Send to tablet or phone** (Book page → Share and export; `hooks/useSendToDevice.ts`, `lib/bundles.ts`) downloads it:
- The page is cross-origin to the backend, so the server's CORS setup exposes `Content-Disposition` (`exposedHeaders` in `backend/server.js`). Without it every bundle was saved as `book.dunnelens`.
- The shell's download handler (`handle_download` in `src-tauri/src/desktop.rs`) saves it to Downloads without overwriting.
- On macOS the shell then opens the system share picker under the pointer, so AirDrop to an iPad or iPhone is one click. On Windows and Linux, or if the picker cannot be shown, the file is shown in Explorer or the file manager instead.

**Several books at once:** Library → Select → **Send to tablet or phone** (`hooks/useBatchExport.ts`, `exportBundles` in `lib/bundles.ts`):
- Books without a Lens Reading are skipped and named in the result.
- The backend builds the bundles one at a time, to keep memory low. "Stop" takes effect between books, and after a stop nothing is saved.
- Then the page saves them all together. The shell collects saves that finish within 1.5 s of each other (`SaveBatch`, `offer_saved_file` in `desktop.rs`) and offers them in one share picker, so one AirDrop sends them all. A single book waits the same 1.5 s and is a batch of one. Finder selects every file of the batch; Explorer and the Linux file manager show the first one.

## Contents

```
manifest.json
api/00001.json
api/00002.json
…
```

Each `api/NNNNN.json` is a **snapshot of one read endpoint**: the exact JSON the desktop API returned when the bundle was made. The service collects them by calling its own server over loopback. The companion serves the snapshots back at the same paths, so the Reader runs unchanged against either backend, and there is a single contract (the API) instead of a second schema.

`manifest.json`:

| Field | Meaning |
|---|---|
| `format` | always `"dunnelens-bundle"` |
| `formatVersion` | `1`; a reader rejects any other value |
| `appVersion` | the desktop version that made the bundle |
| `createdAt` | ISO 8601 |
| `book` | `{ id, title, author }`, for the companion's import list |
| `paths` | `{ "/api/…": "api/NNNNN.json" }`, the path each snapshot answers |
| `files` | `[{ name, bytes, sha256 }]`, one per snapshot |

### Paths included

| Path | |
|---|---|
| `/api/books` | `{ books: [book] }`; the companion merges these across bundles. The book row carries `folder_id` and `folder_name` (Library folders, schema v4; `null` when unfiled); the companion's Library filters on `folder_name` and has no folder list of its own |
| `/api/books/:id` | always |
| `/api/books/:id/summary`, `/synopsis` | when they exist |
| `/api/books/:id/chapters`, `/api/chapters/:chapterId` | the original text |
| `/api/smart-chapters/book/:id`, `/api/smart-chapters/:id` | the Lens Reading |
| `/api/smart-chapters/:id/provenance?expand=chunks` | provenance links, and each paragraph's `anchors`: the sentence links Compare follows (`null` when they had not been made; the device cannot make them) |
| `/api/smart-chapters/:id/source-coverage` | which original passages the chapter links to, for Compare's "Not linked from this chapter"; optional. A bundle without it is answered with `{available: false, checked: false, passages: []}` on the device, and the pane says to send the book again |
| `/api/smart-chapters/:id/key-items` | the original's key terms and figures under the chapter; optional. The passages they open are carried too. A bundle without it is answered with `{available: false, terms: [], figures: []}` on the device, and the list is not shown |
| `/api/smart-chapters/:id/distilled` | the chapter's distilled version (`state` `none` when it has none); optional. `running` and `error` are always `false` and `null`: what the computer was doing is not part of the book. A bundle without it is answered with `{available: false, state: "none", distilled: null, …}` on the device, and the column says to make it on the computer and send the book again |
| `/api/chunks/:chunkId` | every chunk the provenance, the key terms, the glossary, the names or the references mention. Here and in the provenance, `chapters` lists the chapters of a passage that short chapters share; it is absent otherwise, and in older bundles |
| `/api/books/:id/annotations` | the reader's highlights and notes, already resolved (`status`); optional. A bundle without it is answered with `{annotations: []}` on the device |
| `/api/books/:id/glossary` | the book's abbreviations with their full names; optional. The passages its entries link to are carried too. A bundle without it is answered with `{available: false, entries: []}` on the device, and the Glossary is not shown |
| `/api/books/:id/names` | the people, organizations, places, laws and works the chapters tell about, with who or what they are, and those it only mentions (`mentioned: true`, no statements) if they were collected; optional. The passages its entries link to are carried too. A bundle without it is answered with `{available: false, entries: []}` on the device, and Names is not shown |
| `/api/books/:id/references` | the works, laws and court cases the book cites, with the passages that cite them; optional. Those passages are carried too. A bundle without it is answered with `{available: false, entries: []}` on the device, and References is not shown |
| `/api/books/:id/licenses/:licenseId` | the license text a source came with; optional, one per entry of the book's `metadata.licenses` with `hasText` |

Not included: settings, keys, usage, the import queue, jobs, embeddings and audio. Reading progress is kept on the device by the companion.

## Verifying (companion side)

Before a bundle is copied into the app's storage, the companion checks it in this order. Any failure rejects the whole bundle.

1. `manifest.json` exists, `format` matches, and `formatVersion` is supported.
2. Every `files[].name` matches `api/\d{5}.json`, exists in the zip, and has the listed SHA-256.
3. Every `paths` key starts with `/api/` and maps to a listed file.
4. No other entries are read. In particular, zip entry names are never used as file-system paths.

`verifyBundle()` in the service does the same checks on the desktop. The tests use it.

## Opening one on the device

- **Add a book** in the companion opens the system file picker. Neither mobile web view honours `.dunnelens` in `accept` (on iOS an AirDropped bundle in Downloads was greyed out), so on iOS and Android the picker also takes `application/octet-stream` (`bundleAccept()` in `lib/bundles.ts`); the importer rejects anything that is not a bundle.
- **"Open in DunneLens"** from Files, AirDrop or a Share sheet also works:
  - `src-tauri/Info.ios.plist` exports the type `com.dunnecorp.dunnelens.bundle` for `.dunnelens`, with DunneLens as its owner.
  - In-place opening is off, so iOS copies the file into `Documents/Inbox`.
  - The shell imports it on `RunEvent::Opened` and deletes the copy (`src-tauri/src/mobile/mod.rs`).
  - At start-up the shell also sweeps the inbox. This covers a launch URL that arrives before the store exists.
  - A running page gets a `dunnelens:bundle-opened` event. At a cold start the page fetches the result from `GET /api/bundles/opened` once it is listening.
- To test in the simulator: `xcrun simctl openurl booted "file:///path/to/Book.dunnelens"`.
- **"Open with DunneLens" on Android** (Files or a Share sheet):
  - Android has no type for `.dunnelens`, so the intent filters take `application/octet-stream` and `application/zip`; the importer rejects anything that is not a bundle.
  - `MainActivity.kt` (`src-tauri/mobile/android/`, copied in by `tools/mobile/patch-android.mjs`) copies the `content://` stream to `<app data>/inbox/` as `.part`, then renames it to `.dunnelens`.
  - `GET /api/bundles/opened` imports the inbox before answering. The page asks at start-up and each time it becomes visible, which is when Android hands it back after the copy.

## Reading state on the device

Snapshots are read-only. The companion keeps the device's own marks (`<app data>/progress/chapters.json`, `src-tauri/src/reading_progress.rs`):
- `POST /api/smart-chapters/:id/progress` (`opened`, `read`, `unread`) answers as the desktop does.
- The marks are laid over `/api/smart-chapters/book/:id` and `/api/smart-chapters/:id` as they are served, in both spellings (`read_at`, `readAt`). Only fields the device has set are laid over, so a chapter read on the desktop before the bundle was made stays read until it is marked unread on the device.
- `GET /api/books/:id/resume-target` is computed from the overlaid list: the generated chapter read or opened most recently.

## The reader's edits

Lens chapters edited on the desktop (`docs/LENS_EDITING_AND_ANNOTATIONS.md`) travel as they are
served: blocks carry `id` and, when not written by DunneLens, `origin` (`edited`, `quoted` with
`source`, `yours`). The companion shows them as the desktop does and cannot edit them. The format
version does not change: older companions ignore the extra fields.

## Highlights and notes

Highlights and notes made on the desktop (`docs/LENS_EDITING_AND_ANNOTATIONS.md`, chunk 4b) travel
as `GET /api/books/:id/annotations` returns them, each with its `status`. The companion shows them
and their notes and cannot change them. Older bundles lack the path; the companion answers it with
none (`optional_snapshot` in `src-tauri/src/bundle_store.rs`). The format version does not change.

## Compare

The Reader's Compare pane reads the original from the chapter snapshots, so it works with any
bundle. The unlinked marks need `/source-coverage`, which bundles carry since Compare was added
(`optional_snapshot` answers for older ones). The format version does not change: older companions
never ask for the path.

It follows sentence by sentence where the provenance has sentence links ([SENTENCE_LINKS.md](SENTENCE_LINKS.md)),
else passage by passage. Making a bundle does not make missing links: that needs the reading models
and a few seconds a chapter. **Check sources again** on the desktop makes them for the whole book.

## Privacy

Snapshots go through `scrubValue()`, which:
- drops fields whose names mark a local path (`cover_path`, `filePath`, `…Dir`, …);
- replaces the user's home directory with `~` in every string.

The test asserts that no home path and no path field survive. Book text itself is not altered: a bundle is the user's own book, for the user's own device.
