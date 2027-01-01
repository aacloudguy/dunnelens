# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

DunneLens is a local-first desktop reading app. It is an AGPL fork; `NOTICE.md` holds the upstream attribution. The port from Windows-only to macOS-first, Windows and Linux is in progress. It turns imported books (PDF, EPUB, DOCX, RTF, Markdown, TXT, web pages) into a "Lens Reading": a compressed version where every sentence links back to the source paragraph it came from. The project's central rule is that this is **loss-bounded compression, not summarization**.

## Commands

Node 22.23 is required (`.nvmrc`; release builds enforce it, because better-sqlite3's prebuilt Windows addon crashes older Node 22). Root `package.json` holds the backend; `frontend/` has its own `package.json`.

```bash
npm start                      # Node orchestrator (backend/server.js) on :3000
npm --prefix frontend run dev  # Vite dev server on :5173, proxies /api -> :3000
npm run tauri:dev              # Full desktop shell (runs the frontend dev server itself)
npm run build:release          # Release build: sidecar, backend, notebook, node, sign, bundle (scripts/build/build.mjs)
                               #   --mas: sandboxed Mac App Store .pkg; --mas-local: sandbox test (docs/APP_STORE.md)
                               #   --arch x64: Intel Mac .app/.dmg from Apple silicon under Rosetta, ONNX engine;
                               #     needs DUNNELENS_NODE_X64 + DUNNELENS_SIDECAR_VENV (docs/INTEL_MAC.md)
                               #   Windows (NSIS) and Linux (.deb, processor-only torch): docs/BUILDING_WINDOWS_LINUX.md
npm run build:notebook-exporter # The DunneNote exporter (tools/dunnenote-export; pins Rust 1.95.0)
npm run tauri:build            # Bare Tauri build without bundled runtimes

npm test                       # All backend suites in order, then the corpus release gate (~4 min on an 8 GB M1)
npm run test:fast              # Everyday loop (~30 s): no sidecar, no network; skips MODEL_SUITES. Run npm test before committing
npm run typecheck              # Frontend tsc --noEmit (backend is plain CommonJS JS, no typecheck)
npm run build                  # Frontend tsc + vite build

npm run db:reset               # Reset and seed the dev DB (storage/data.db)
```

**Running a single test:** each backend suite is a standalone Node script, not a test-framework file:
```bash
DB_PATH=storage/test-data.db node backend/tests/f63_settings_service_test.js
```
Set `DB_PATH` the way `scripts/run-all-tests.js` does. Otherwise a test runs against the dev DB and can wipe the user's library. A few suites use `node --test` (for example `npm run test:provenance`).

**Test runner behavior (`scripts/run-all-tests.js`):**
- Suites run in a fixed order taken from the `SUITES` array. A new test file is not run by `npm test` until you add it to that array; some files in `backend/tests/` are intentionally left out.
- The runner stops at the first failure.
- If no Python sidecar is listening on `127.0.0.1:8765`, the runner starts one from `sidecars/python/.venv`.
- `NETWORK_SUITES` are skipped when offline. Set `OFFLINE=1` to force skipping them.
- `MODEL_SUITES` need the sidecar's models; `--fast` skips them. A new suite that needs the sidecar fails or runs slowly under `npm run test:fast`; add it to that list.
- The last step is `scripts/run-corpus-tests.js`, a fixture gate checked against the bands in `scripts/corpus-baselines.json`. Use `--dry-run` to check invariants only. Use `--update-baseline` only when a baseline change is intentional.

**Other test suites:**
- Rust unit tests are in `src-tauri/src/desktop.rs` and `src-tauri/src/bundle_store.rs`. Run them with `cargo test --manifest-path src-tauri/Cargo.toml`.
- To type-check the Windows-only code from macOS, run `rustup target add x86_64-pc-windows-msvc` once, then `PATH="/opt/homebrew/opt/llvm/bin:$PATH" cargo check --tests --target x86_64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml`. The `PATH` change is there because tauri-build needs `llvm-rc`.
- Python tests are in `sidecars/python/tests/`.

**iPad/iPhone reader companion (Phase 5):**
- What it is: a reader only. Books are made on the desktop and carried over as `.dunnelens` bundles (`docs/BUNDLE_FORMAT.md`; `POST /api/books/:id/export`; Book details → Send to tablet or phone).
- One-time setup: `rustup target add aarch64-apple-ios aarch64-apple-ios-sim`, then `npx tauri ios init --ci`. This generates `src-tauri/gen/apple`, which is gitignored. CocoaPods and xcodegen come from Homebrew.
- Simulator build: `npx tauri ios build --debug --target aarch64-sim`. Install with `xcrun simctl install booted <app>` and launch the app as `com.dunnecorp.dunnelens`.
- Type-check only: `cargo check --lib --target aarch64-apple-ios-sim --manifest-path src-tauri/Cargo.toml`.
- Reading state stays on the device: `src-tauri/src/reading_progress.rs` answers `POST /api/smart-chapters/:id/progress` and `GET /api/books/:id/resume-target`, and lays the device's opened/read marks over the bundle's snapshots (unit-tested on the desktop with `cargo test`).
- Web UI: the shell sets `window.__DUNNELENS__.readerOnly`, and `lib/shell.ts` `isReaderOnly()` hides desktop-only features. Check with the headless harness by injecting that global (see `src-tauri/src/mobile/mod.rs`, `bootstrap_script`).
- After changing the bundle format, regenerate the cross-check fixture with `node tools/fixtures/make-sample-bundle.js`.
- iOS `Info.plist` additions (the `.dunnelens` document type) go in `src-tauri/Info.ios.plist`, which the CLI merges into the generated, gitignored `gen/apple` plist. Test "Open in DunneLens" with `xcrun simctl openurl booted file:///…/Book.dunnelens`.

**Android reader companion (Phase 6):** the same reader as iOS, from the same `src-tauri/src/mobile/mod.rs`.
- Set these for every Android command: `ANDROID_HOME`, `NDK_HOME=$ANDROID_HOME/ndk/27.1.12297006`, `JAVA_HOME` (JDK 21; on macOS `$(/usr/libexec/java_home -v 21)`) and, to keep Gradle's files elsewhere, `GRADLE_USER_HOME`.
- One-time setup: `npm run android:init`. It runs `tauri android init --ci` (generates the gitignored `src-tauri/gen/android`; installs the Rust Android targets), then `tools/mobile/patch-android.mjs` (copies in `src-tauri/mobile/android/MainActivity.kt` and adds the "Open with" intent filters) and the icon render. A bare `tauri android init` leaves Tauri's logo, dark status-bar icons and no "Open with".
- Build: `npx tauri android build --debug --target aarch64 --apk`; the APK is `src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`. Run `./gradlew --stop` in `gen/android` afterwards to free the daemon's RAM.
- Emulator: AVD `dunnelens-tablet` (Pixel Tablet, android-37 arm64, 2 GB RAM) (`ANDROID_AVD_HOME` when it is not in the default place); start headless with `emulator -avd dunnelens-tablet -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect`. Install with `adb install -r`, launch with `adb shell am start -n com.dunnecorp.dunnelens/.MainActivity`. Debug builds expose WebView DevTools: `adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>`, then drive it with puppeteer `connect({ browserURL })`. In the headless emulator the screen often stays blank until an in-app navigation, although the page has rendered (CDP screenshots show it).
- Differences from iOS: the scheme is served as `http://dlapi.localhost` (`tauri.android.conf.json` CSP). **The Android WebView drops request bodies on custom schemes**, so `api/client.ts` sends every request with a body over IPC (`dlapi_request`, base64) into the same `handle()`. The picker also accepts `application/octet-stream`, because Android has no MIME type for `.dunnelens` (`lib/bundles.ts`, `bundleAccept`; iOS needs the same). "Open with DunneLens" (Files or a Share sheet, filtered on `application/octet-stream` and `application/zip`): `MainActivity.kt` copies the `content://` stream to `<app data>/inbox/*.dunnelens`, and `GET /api/bundles/opened`, which the page sends at start-up and whenever it becomes visible, imports the inbox. Test with `adb push x.dunnelens /sdcard/Download/` and open it from Files.
- Read aloud: the Android WebView has no `speechSynthesis`, so `MainActivity.kt` exposes Android's TextToSpeech as `window.DunneLensSpeech` (events back through `window.__dunnelensSpeech`), and `lib/systemVoice.ts` picks it or the Web Speech API for `useSystemSpeech`. Android's engine cannot pause: Pause stops, Play restarts the sentence. The manifest's `TTS_SERVICE` `<queries>` entry (added by `patch-android.mjs`) is required on Android 11+. The first sentence can take ~10 s on the emulator while the engine warms up.

**Python sidecar (dev):**
```bash
cd sidecars/python && python3.11 -m venv .venv
.venv/bin/pip install -r requirements/macos.txt   # or intel-mac.txt / cuda.txt / cpu.txt
.venv/bin/python main.py --port 8765   # --port 0 picks an ephemeral port
```
- Use Python 3.11 or 3.12. FastAPI needs at least 3.11; `kokoro` and `rapidocr_onnxruntime` don't support 3.13.
- `requirements/base.txt` holds the shared pins. Each platform file adds the model runtime; the torch files also add `kokoro` and RapidOCR (with onnxruntime 1.32.0):
  - `macos.txt`: Apple silicon. PyPI torch with MPS, plus pyobjc for Apple Vision.
  - `intel-mac.txt`: Intel Macs. No torch (no Intel Mac wheels after 2.2.2): onnxruntime 1.23.2 (the last with Intel Mac wheels, needs macOS 13), misaki without kokoro, pyobjc for Vision; no RapidOCR.
  - `cuda.txt`: CUDA 12.6.
  - `cpu.txt`: CPU only.
- `common.engine()` is `onnx` when torch is not installed (or `DUNNELENS_ENGINE=onnx`), else `torch`. Under `onnx`, BGE-M3 and the reranker run through `onnxmodels.py` and Kokoro through `tts/kokoro_onnx.py`, on the CPU in fp32, from `<models>/onnx/…`. `backend/config/models.json` tags entries `"engine": "torch"|"onnx"`, and `resourceManager.activeEngine()` (darwin x64, or the same env var) chooses which set to download. Details, parity tests and the Intel build: `docs/INTEL_MAC.md`.
- Models load offline (`HF_HUB_OFFLINE=1`) from `DUNNELENS_MODEL_DIR`.
- Without that variable, the sidecar uses `<data dir>/models` (see `common.py`, `data_dir()`/`model_dir()`). This is the same default as the shell and the backend (`backend/utils/appPaths.js`).
- `common.pick_device()` picks CUDA, then MPS, then CPU. Set `DUNNELENS_DEVICE` to force a device.
- Models load on first need, BGE-M3 included (`DUNNELENS_WARM_EMBED_AT_BOOT=1` warms it at start). `textmodels.py` loads BGE-M3 and the reranker with `transformers` directly; `sentence-transformers` (and with it scikit-learn and scipy) is no longer a dependency.
- fp16 is used on CUDA, and on MPS for the models in `common.MPS_FP16_VERIFIED` (reranker and BGE-M3, checked against fp32 on 2026-11-30). `DUNNELENS_MPS_FP16=1` or `=0` forces it on or off for every model.

## Architecture

The app runs as three processes under a Rust supervisor:

1. **Tauri v2 shell (`src-tauri/src/desktop.rs`; `lib.rs` dispatches to it on desktop and to `mobile/` on iOS/Android)**
   - Spawns the Python sidecar, then the Node backend.
   - Reads `__DUNNELENS_BOOT__ <name> port=<n>` lines from each child's stdout to learn its ephemeral port.
   - Passes the sidecar port to Node as `DUNNELENS_SIDECAR_PORT`.
   - Injects `window.__DUNNELENS__ = { nodePort, sidecarPort }` into the webview and fires an `dunnelens:ready` event.
   - `DUNNELENS_DATA_DIR` and `DUNNELENS_MODEL_DIR` in the shell's own environment override the data dir and the model dir. Only absolute paths count.
   - Otherwise the model dir is the user's choice from Settings → Models (or the start page), saved in `<data dir>/model-folder.json` with a macOS security-scoped bookmark, else `<data dir>/models` (`src-tauri/src/model_folder.rs`, `docs/MODEL_FOLDER.md`). Choosing a folder moves the models and needs a restart. A saved folder that is missing at launch is never created: the shell asks first. Node reaches the shell for this over the keychain stdio channel (`__DUNNELENS_SHELL__`, `backend/services/settings/shellClient.js`). `npm run tauri:dev` finds a chosen folder through `model-folder.json`; `npm test` does not, so run it as `DUNNELENS_MODEL_DIR="<that folder>" npm test`, or the model suites fail with `MODELS_NOT_INSTALLED`.
   - Passes `DUNNELENS_DATA_DIR`, `STORAGE_DIR`, `DB_PATH`, `SETTINGS_FILE_PATH` and `DUNNELENS_MODEL_DIR` to both children, in dev and release. They all point into Tauri's `app_local_data_dir()` (`~/Library/Application Support/com.dunnecorp.dunnelens` on macOS, `%LOCALAPPDATA%\com.dunnecorp.dunnelens` on Windows, `~/.local/share/com.dunnecorp.dunnelens` on Linux). So `npm run tauri:dev` does **not** use the repo's `storage/`.
   - **API keys live in the OS keychain** (macOS Keychain, Windows Credential Manager, Secret Service on Linux) via the `keyring` crate. Node reaches it over its own stdio and nothing else:
     - Node writes a `__DUNNELENS_KEYCHAIN__ {json}` request line to stdout; the shell answers on Node's stdin.
     - The shell consumes request lines, so they never reach `node.log`.
     - The protocol is `handle_keychain_request`; the Node client is `backend/services/settings/keychainClient.js`.
     - Only the accounts `openrouter.apiKey`, `local.apiKey` and `turnstile.token` are allowed.
     - At startup, `settingsService.loadSecrets()` moves any key still in `settings.json` into the keychain and strips it from the file.
     - Without the shell, or when the keychain fails, keys stay in the 0600 `settings.json`, so a key is never lost.
   - Single instance comes from `tauri-plugin-single-instance`, and native error dialogs from `tauri-plugin-dialog`.
   - Shutdown sends SIGTERM to each child's process group on Unix (children are spawned with `process_group(0)`), waits 2 s, then sends SIGKILL. On Windows it uses `taskkill /F /T`.
   - Bundled runtimes are read from `app.path().resource_dir()`:
     - On Windows, `sidecar.7z`, `backend.7z` and `node.7z` are extracted into the data dir and hash-verified (this works around the NSIS 2 GB limit). A std file lock serialises extraction.
     - On macOS and Linux, the sidecar, `node` and the backend run straight from the bundle. Nothing is extracted, and nothing is ever deleted from the bundle.
   - Platform config lives in `tauri.{macos,windows,linux}.conf.json`, merged over `tauri.conf.json`. Bundled runtime resources are **not** listed in any of these files; the build script adds them with `tauri build --config`. This means `cargo test` needs no extra setup.
2. **Node orchestrator (`backend/`, Express 5, CommonJS)**
   - Handles API routing, the import queue, the ingestion and synthesis pipeline, and LLM provider routing.
   - **Node is the only process that writes to SQLite** (`storage/data.db`, WAL mode, via better-sqlite3). The Python sidecar never touches the DB; it returns results over REST.
   - `server.js` exports `app`, and tests `require` it directly. It only calls `listen` when run as the main module.
3. **Python sidecar (`sidecars/python/`, FastAPI)**
   - Runs the neural models on the best available device (CUDA, MPS or CPU): BGE-M3 embeddings, BGE reranker v2 and Kokoro-82M TTS. It also runs OCR and PyMuPDF structure/math extraction.
   - OCR (`ocr/engine.py`) sits behind one interface:
     - On macOS the default is Apple Vision (`ocr/vision_backend.py`).
     - Elsewhere it is RapidOCR on ONNX Runtime, using the PP-OCRv4 models from the pinned wheel. These are SHA-256 checked against `ocr/pinned_models.json`.
     - `DUNNELENS_OCR_BACKEND=rapidocr|vision` overrides the default.
   - `pdfmath/` is an unmodified, MIT-licensed copy of PyPI `pdfmath` 0.1.0; `pdfmath/VENDORED.md` records its provenance and sha256. `/v1/math` uses it. The copy is excluded from ruff and mypy (`ruff.toml`, `mypy.ini`). Do not edit it in place: to update, replace the whole directory.
   - Each capability is a router package (`embed/`, `nlp/`, `ocr/`, `parse/`, `tts/`, `pdfmath_sidecar/`).
   - `lifecycle.py` unloads idle models on a TTL so the app fits in about 4 GB of VRAM. It also releases the CUDA or MPS cache.

### Backend layout
- `routes/` → `services/` → `repositories/` → `db/database.js`.
- The schema is migrated in place with `PRAGMA user_version` (currently v13: v4 folders, v5 `smart_chapter_versions`, v6 `annotations`, v7 `compression_batches`, timings for the Compress menu's estimates; v8 a data repair, books in neither list marked `archived`; v9 a data repair, untitled poems named by their first line; v10 `paragraph_attributions.anchors_json`; v11 clears `compression_batches`, timed when chapters had a word limit; v12 `name_mentions`, the names a book only mentions, `services/lens/nameMentions.js`; v13 `distillations`, `services/lens/distill.js`). Add new migrations as further version steps in `database.js`.
- `config.js` resolves `DB_PATH`, `PYTHON_SIDECAR_URL` and other settings. Runtime settings come from `services/settings/settingsService.js`; these are user overrides stored in `settings.json` on top of `.env` defaults.
- `services/ai/`
  - Pluggable LLM providers (`openrouterProvider`, `geminiProvider`, `ollamaProvider`), selected by `AI_PROVIDER`.
  - Every local-model request goes through one queue (`modelCallQueue.js`, in `aiService`'s wrapped `provider.summarize()`). A caller that needs its own time limit uses `withCallTimeout()`, which does not count time in the queue; don't race a model call against a plain `setTimeout`.
  - `modelActivity.js` lists every call and source check for the indicator on every page (`ModelActivity.tsx`). Calls are recorded in the wrapped `provider.summarize()`; never call a provider around it.
  - When the model runs on this computer (`aiService.sharesGraphicsCard()`), it and the sidecar take turns on the graphics card: chapters are written first, then their sources are checked together. Put sidecar-only work that follows model calls inside `aiService.withoutModelCalls()`, and never call the model from inside it.
  - `turnstile.js` takes turns on shared computers through DunneTurnstile (`docs/FEATURES.md`, "Turns on shared computers"). `aiService` wraps local model calls in it; a new sidecar request that uses a model goes in `turnstile.forReading()`, one request at a time and never nested. A loop with its own time budget measures it with `turnstile.stopwatch()`, so waiting in line is not counted. Another computer's service (DunneTurnstile 0.2 or later) is asked over https, with its certificate's fingerprint checked before anything is sent; only `turnstileLink.js` opens such a connection. Its token comes from a 12-digit code (`turnstile.pair`, `POST /api/ai/turns/pair`), never from a field, and goes to no page.
  - Thin HTTP clients for the sidecar (`embedClient`, `ttsClient`, `ocrClient`, `parseClient`, …), built on `sidecarBase.js`.
- **Ingestion pipeline:** `importQueueService` is a single-worker FIFO queue. It runs these stages strictly in sequence:
  1. Parse (`services/ingestion/`)
  2. Semantic chunking and embedding (`services/semantic/`)
  3. Section classification (`services/ai/sectionClassifier`, `services/structure/`)
  4. Editorial planning (`services/synthesis/editorialPlanner`)
  5. Synthesis and provenance (`synthesisService`, `semantic/provenanceResolver`, `attributionArbiter`)

  The stages use a sequential await barrier ("F65"). An earlier unbounded `Promise` fan-out pushed peak RAM to 14.6 GB, so don't reintroduce unbounded parallelism. Use `synthesis/promisePool.js` when you need bounded concurrency.
- **Book lifecycle ("F52"):** `services/lifecycle/bookLifecycleService.js` is a state machine (active / library-only / research-only / archived). Satellite audit tables record history: chapter-name history, synopsis history, the dossier append log, and the `llm_usage` cost ledger.
- **Length and completeness of a chapter:** there is no word limit, and none may come back (user decision 2026-12-27): shortness comes from leaving out setup, prattle and repetition, never terms, lists, names or figures. Stories have their own rule (`STORY_RULE`). `synthesis/fidelity.js` finds terms and figures, `synthesis/sourceLists.js` lists, `synthesis/names.js` names with their role (one model question, each answer proven by a sentence of the source), `synthesis/completeness.js` asks for the missing ones once more. Notes that only cite, and author's notes that only thank, are not content: take a chapter's passages through `synthesis/sourceNotes.js` (`withoutCitations`, `contentText`), never straight from its plan. Long answers use `longAnswer: true` (streamed by Ollama: the time limit is for the wait between pieces).
- **Distilled version** (`services/lens/distill.js`): short facts made from the Lens Reading, only when the user asks, at most half its length. That limit is for this version alone; the Lens Reading keeps having none. Every fact names its Lens sentences by block id and sentence number (`k`; items in a list, null for a table). The number of facts is capped and code removes the least important ones, because a model does not keep to a word limit. A changed Lens text makes it `stale`; nothing is remade by itself. The Reader shows it left of the Lens Reading or, where there is no room, in its place (`components/reader/DistilledPane.tsx`, `pickColumns` in `lib/compareLayout.ts`), fixed like the Compare pane; going to a sentence from a fact must not mark the chapter as read. Bundles carry it (shown there, never made there); the file exports take `includeDistilled` (off by default), the DunneNote export never has it.
- **Export to DunneNote** (`docs/DUNNENOTE_EXPORT.md`): `notebookExportService` builds a small document from the same API snapshots as a bundle, and the Rust program `tools/dunnenote-export` (the MIT `dunnenote-format` library, tag v0.1.2) writes and verifies the `.dunnenote` notebook in Downloads. It is an export only; `.dunnelens` stays the app's own format. What DunneLens has asked DunneNote for: `docs/DUNNENOTE_INTEROP_REQUEST.md`.
- **Export the Lens Reading as Markdown, PDF or EPUB** (`docs/LENS_EXPORT.md`): `lensModel.js` turns the snapshots into one format-neutral model, which the DunneNote export also uses (its output must stay byte-identical); `lensFiles/` renders it, and the sidecar's `/v1/export/pdf` (PyMuPDF) lays out the PDF.
- **Editing the Lens Reading** (`docs/LENS_EDITING_AND_ANNOTATIONS.md`): `services/lens/lensEditService.js`. Lens blocks carry `id` and `origin` (`edited` | `quoted` + `source` | `yours`; missing = AI). Saves re-index `paragraph_attributions` by block id, keep history in `smart_chapter_versions`, and never call a model. Re-synthesis of an edited chapter needs `confirmReplaceEdits: true` (409 `has_edits` otherwise).
- **Highlights and notes on the Lens Reading** (same doc, chunk 4b): `services/annotations/` (`anchor.js`, `annotationService.js`), table `annotations` (v6, no FK to `smart_chapters`; only operation D deletes them). Ranges are offsets in a unit's *plain text* (shown words, no inline markup, maths whole); `frontend/src/lib/inlineLeaves.ts` and `anchor.js` build it and must agree (`annotation_ranges_test.js`). `GET /api/books/:id/annotations` resolves each as anchored, moved (written back) or orphaned; bundles carry it, and exports take `includeAnnotations`.
- **Compare** (Reader; `docs/FEATURES.md`): `components/reader/ComparePane.tsx` shows the original beside or below the Lens Reading. The Lens Reading must stay the page scroll (`window.scrollY`); the pane is fixed. The original, there and in Research, is the whole book as one text (`components/research/OriginalBook.tsx`): only pieces near the view are in the DOM, so ask its handle (`boxOf`, `goTo`) for positions, never `querySelector`. "Not linked from this chapter" comes from `GET /api/smart-chapters/:id/source-coverage` (`services/lens/sourceCoverage.js`), which bundles carry. It speaks of links to passages, never of words "removed".
- **References of a book** (`services/lens/references.js`, read-only, no model): works, laws and cases it cites. What is not certain keeps its printed text (`split: false`); never guess an author. Try changes on a long report with endnotes, not only on the test. Its export (`services/export/referencesExportService.js`, `referenceFiles/`) follows the same rule: BibTeX names are split only when their form leaves no doubt.
- **Which blocks carry links:** `paragraph_index` counts paragraphs *and* the lists DunneLens wrote (`utils/linkedBlocks.js` `carriesLinks`, copy in `frontend/src/lib/linkedBlocks.ts`); in a list one item is one sentence. Never count `type === 'paragraph'` to find a row. In a chapter's text, take them with `aiNormalizer.linkedParagraphs(content)`, never by splitting at empty lines: tables and headings are not counted.
- **Sentence links** (`docs/SENTENCE_LINKS.md`): `services/semantic/sentenceAnchors.js` finds the sentence of the original each Lens sentence is closest to, inside the source check's reading-model turn (never as a step after it: that costs a model swap on a shared graphics card). Offsets are plain-text, as for annotations. Compare follows them (`lib/compareSentences.ts`, `components/reader/useSentenceFollow.tsx`).
- **Maths in text** (`docs/MATHS_AND_TABLES.md`): LaTeX inside ordinary text, found by `findMathSpans` (`utils/mathSpans.js`, copy of `frontend/src/lib/mathSpans.ts`). Code that cleans or splits text must keep formulas whole: `maskMath` (same length) for splitters, `protectMath` for cleaners. Stored sentence indices are `sentence_splitter_version` 4 (4 keeps "H.R. 5" whole); change the splitter in `provenanceResolver.js` and `types/domain.ts` together.
- **Text of PDFs** (`docs/PDF_IMPORT.md`): the sidecar's `/v1/parse/pdf-text` gives every line with place, size and style (and repairs wrong ligature entries); `ingestion/parsers/pdfLayout.js` makes paragraphs, columns, headings and lists of them, and accounts for every character (`importReport` in the book's metadata, `integrity_warning`). Nothing may leave the text by height or size alone. `pdfFigures.js` chooses the figures, `/v1/parse/pdf-figures` draws them (`figure` blocks; pictures in the book's `figures/` folder, served as data URLs). pdfjs lines are the fallback, through the same layout. The imported file is kept in `STORAGE_DIR/books/<id>/source.<ext>` (`services/bookFiles.js`).
- **Tables in PDFs** (same doc as maths, 5b): the sidecar's `/v1/parse/pdf-tables` (PyMuPDF `find_tables`, ruled tables only) gives boxes in PDF user space; `ingestion/parsers/pdfTables.js` swaps the lines inside for a `{type:'table', detected:'pdf', sourceText}` block, and only if the cells hold all of that text. Setting `pdfTableDetection` (default on).
- **Formulas in PDFs** (same doc, 5c): pdfmath (`/v1/math/extract`, slow, time-budgeted) reads formulas; `ingestion/parsers/pdfMath.js` matches them per page to block text as `block.mathOverlay` `[{start,end,latex,display}]`. `block.text` is never changed: the preprocessor applies the layer for synthesis (`utils/mathOverlay.js`, copy in `frontend/src/lib/mathOverlay.ts`), and Research typesets it only with "Show typeset formulas". Setting `pdfMathExtraction` (default off).
- **Word counting:** use `utils/wordCount.js` (`countWords`), which weights CJK glyphs at 0.70. Many tests and corpus bands depend on it.

### Frontend (`frontend/src/`)
- Built with React 18, Vite, Tailwind, TanStack Query (`api/`, `hooks/`), Zustand stores (`store/`), and KaTeX for math.
- The `@` path alias maps to `src/`.
- There are two views, and their difference is a product rule:
  - **Research view:** the original source, verbatim and never modified.
  - **Library/Reader view:** the derived Lens Reading. Sentences with no provenance are shown with a muted, dotted-underline style.

  Derived text must never be presented as if it were source text.
- **House style (Phase 4):** DunneLens follows the DunneCorp UI standard (`../dunnecorp-standards/ui.md`, not part of this repository). `docs/DESIGN_HOUSE_STYLE.md` records what this app adopts, adds and departs from. Read both before UI work.
- **Icons:** drawn in `tools/icon/ui/shapes.mjs` and generated into `components/ui/icons` (`npm run icons:build`; `icons:check` is in `npm test`). Import them from `@/components/ui/icons`; never add an icon package. Guide: `SOURCES.md` there.
- **Themes (Phase 3):** `styles/tokens.css` is the only source of colours: Day and Night (emir), Sepia, each with a `[data-contrast='more']` variant. Appearance settings live in `store/useThemeStore.ts` (device-only, `localStorage` `dl.appearance`). `npm run check:contrast` (also the first step of `npm test`) enforces AA, or AAA with contrast on; Sepia exceptions go in `scripts/contrast-allowlist.json` and `docs/ACCESSIBILITY.md`. Use token colours, not Tailwind palette or hex values. Build screens from the primitives in `components/ui/` (`Button`, `IconButton`, `Field`/`Input`/`Select`/`Textarea`, `Switch`, `Segmented`, `Card`, `Tile`, `Badge`; recipes in `styles/ui.css`, guide in `docs/UI_PRIMITIVES.md`); `/dev/ui` shows them in dev builds.
- **Window shell (Phase 3):** `components/layout/Layout.tsx` renders a fixed, resizable `Sidebar` (nav, recent books, import queue status, Settings/Help/theme) beside the main pane, with a sticky `Toolbar`; styles are in `styles/shell.css`. The document still scrolls (the Reader relies on `window.scrollY`), so sticky elements inside pages use `top-[var(--shell-toolbar-h,0px)]`. Layout state (sidebar width, visibility and names, Reader focus mode, recent book ids) is device-only, in `store/useLayoutStore.ts` (`localStorage` `dl.layout`). With names off (`sidebarNames`, or `sidebarNamesContrast` in high contrast) the sidebar is an icon strip, `data-sidebar='strip'`. The window's size and place are kept by `src-tauri/src/window_frame.rs` in `<data dir>/window-state.json`. The shell publishes `platform` and `vibrancy` in `window.__DUNNELENS__`; `lib/shell.ts` turns them into `<html>` classes (`platform-macos`, `is-tauri`, `has-vibrancy`). On macOS the window uses an overlay title bar with Sidebar vibrancy, and Windows uses Mica (`apply_window_material` in `lib.rs`). Dragging needs `data-tauri-drag-region`, which works through the only IPC grant the webview has (`src-tauri/capabilities/main-window.json`: window drag, zoom, set-theme).

### Naming conventions
- Feature and fix IDs (`F43`, `F52`, `F65`, `S13`, `build4_2a`, `phase5_7`) appear in code comments, test filenames and `docs/`.
- To find the design history behind a mechanism, grep for its ID in `docs/` (`ARCHITECTURE.md`, `FEATURES.md`, `DESIGN_*.md`).

## Repo rules
- **User documentation lives in three places; change all three in the same commit** when a feature or a label changes: the in-app Help (`frontend/src/content/help.json`, starting with the "Start here" tutorial), `docs/FEATURES.md` (reference, with where each control is), and the website pages in `docs/site/dunnelens/` (DunneCorp site MDX, not yet published; `docs/site/README.md`). `npm run check:site-docs` (also in `npm test`) applies the site's rules; the site pages leave out the tablet and phone reader.
- **Naming:** the product is DunneLens. The derived representation is the "Lens Reading" (DB columns `lens_*`). Never reintroduce the upstream product names or the old "O-m-n-i" prefix; they may appear only in the attribution in `NOTICE.md`.
- **No PII or secrets** in code, tests, fixtures, logs or commits.
  - Use dummy keys such as `sk-test-0000` and temp directories.
  - Real-world input files come from env vars and are skipped when unset (for example `AOZORA_CHIJIN_PATH`, `SWEBOK_PDF_PATH`, `JUNCTURE_DOCS_DIR`).
- **Third-party notices:** after a dependency change run `node scripts/build/notices.mjs` (rewrites `THIRD_PARTY_NOTICES.md`). The release build writes the full licence texts into the installer.
- **Changes a user can see** get a line in `CHANGELOG.md`.
- **Secret scanning:** `.gitleaks.toml` adds rules for home-directory paths, emails and OpenRouter keys. The pre-commit hook in `.githooks/` needs `git config core.hooksPath .githooks` once per clone. The hook also blocks names listed in `.private-terms` (gitignored, one per line), when that file exists. There is no GitHub CI (by choice); run `gitleaks git --config .gitleaks.toml` locally before pushing.
- **Logging:** `backend/utils/redact.js` (Node) and `sidecars/python/security/redact.py` (sidecar) mask keys, Bearer tokens, credential pairs, emails and the home directory. The server installs them at start. Use `scrubSecret`/`registerSecret` from `utils/redact.js` for error messages that may echo a key.
- **App icon:** one of the DunneCorp icon family (`../dunnecorp-standards/ui.md` §1, `icons.md`); its home is `../dunnecorp-standards/app-icons/dunnelens/`.
  - `tools/icon/build-icon-svg.mjs` draws the master (`assets/app-icon.svg`) and every platform variant: full-bleed iOS light, dark and tinted; Android adaptive background, foreground and a drawn monochrome layer.
  - `tools/icon/render-icons.sh` renders all of it (desktop set, favicons, 180 px apple-touch-icon, `src-tauri/icons/ios/AppIcon.appiconset`, `src-tauri/icons/android`), copies it into `src-tauri/gen/{apple,android}` and exports to the standards folder. macOS only: needs `rsvg-convert` and Baskerville, and refuses a substituted font.
  - **Re-run it after `tauri ios init` or `tauri android init`**, which install Tauri's own logo. `render-icons.sh --check` fails if any committed icon is not the current render.
- **Local API security (Phase 1):**
  - The Tauri shell generates a per-launch token and passes it to both children as `DUNNELENS_TOKEN`, and to the webview as `window.__DUNNELENS__.token`.
  - Node (`backend/middleware/security.js`) and the sidecar (`sidecars/python/security/auth.py`) require `Authorization: Bearer <token>` (health endpoints exempt), a loopback `Host`, and, in Node, an allowed `Origin` and JSON-only bodies (multipart only on the upload routes). With no token set (tests, `npm start`) auth is off but the other guards stay on.
  - Frontend calls go through `apiClient`/`apiFetch` in `frontend/src/api/client.ts`; EventSource URLs go through `sseUrl()` (token as `?t=`). Node's calls to the sidecar get the token from `backend/utils/sidecarAuth.js`.
  - API keys are masked in every settings response (`sk-o…abcd`); sending the mask back means "keep the stored key". A saved key is only ever sent to the URL it was saved for.
  - Models come only from `backend/config/models.json`: Hugging Face URLs at pinned commits with per-file SHA-256, verified on download (`resourceManager.js`) and again before loading (`sidecars/python/security/integrity.py`). Never add a model without its hashes.
  - The server always binds `127.0.0.1`.
- `backend/tests/fixtures/corpus/08-edge-cases/chat_11-slice.md` is generated by `tools/fixtures/generate-synthetic-chat.mjs`. Edit the generator, not the fixture.

## Environment

Copy `.env.example` to `.env`. The keys:
- `AI_PROVIDER`: `openrouter`, `gemini` or `ollama`, plus that provider's key or model settings.
- `IMPORT_MAX_SIZE_MB`: clamped to the 50–200 range.
- `EMBED_MAX_SEQ_LENGTH` and `EMBED_GPU_BATCH_SIZE`: GPU tuning for the embedding sidecar.
