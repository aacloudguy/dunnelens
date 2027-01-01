# DunneLens features

What DunneLens does, where each control is, and where the design is written down. This is
the reference for people working on DunneLens. Readers get the same material in plain
words in the in-app Help (`frontend/src/content/help.json`) and in the website docs
(`docs/site/dunnelens/`, see [docs/site/README.md](site/README.md)). When a feature changes,
change all three in the same commit.

Locations are given as **Screen → bar or menu → control**, using the labels on screen.

## The rule: compression, not summary

DunneLens turns an imported book into a **Lens Reading**: often about half the length (there is no
word limit; it depends on how much of the text is setup and repetition), with every sentence linked to the
source paragraph it came from. It is loss-bounded compression: it keeps the argument, evidence, steps and conclusions, rather than the gist.

Each book is kept in two forms, and derived text never passes for source text:

| Form | Where | What it is |
| :--- | :--- | :--- |
| **Original text** | Research view | The text recovered from the file, word for word, never changed. Formulas read from a PDF are a separate layer, typeset only on request and marked as derived ([MATHS_AND_TABLES.md](MATHS_AND_TABLES.md)). |
| **Lens Reading** | Reader | The compressed text. No word limit: its length follows from what the source says; every sentence carries source links. |

The two are told apart in words, not only by style ([DESIGN_HOUSE_STYLE.md](DESIGN_HOUSE_STYLE.md), "Derived vs source"):

1. Each view has its own label and icon: "Lens Reading" above the Reader's chapter title,
   "Original text · word for word, never changed" in the Research view's top bar.
2. Text with no source paragraph is muted with a dotted underline, and its source card says
   "No source paragraph".
3. A paragraph whose links were never checked says "Sources not checked yet."
4. When the language model does not answer, the chapter is marked **Failed** with the reason
   (Reader: the reason above **Try compressing again**) and nothing is written in its place;
   a batch then starts no more chapters, and **Compress again…** on a chapter that has a Lens
   Reading keeps it. Chapters made by earlier versions may still say "Fallback text" or
   "Structured extract" under the Lens Reading label (`compression_honesty_test.js`).
5. A chapter has no word limit (since 2026-12-27; before that 250 to 360 words, 500 at most). What
   is checked is that it is not a stub (12% of its source's words, between 30 and 150), does not
   say the same sentences over and over, and is ordinary prose; a chapter that fails is asked for
   again (`aiRetryGuard.js`). When the model does not answer the request for a fuller text, the
   short draft is kept and marked: under the Lens Reading label the Reader says "Shorter than it
   should be: the model wrote only N words, then stopped answering when asked for more." On the
   desktop it adds "To try again, choose Compress again… in the More menu."; the tablet and phone
   reader leave that out (metadata `short_draft`, `short_draft_words`;
   `compression_honesty_test.js` T2c). Chapters written before may still say "Longer than usual"
   (`over_limit`). Nothing is rewritten by itself.
6. **Figures** are checked when a chapter is written (`synthesis/figureCheck.js`). A number that is
   in no source passage, or that the original gives for something else, sends its sentence back
   to be written once more; the new sentence is used only if it passes the same check. Otherwise
   the sentence stays, with a wavy underline, and a line under its paragraph says "Check the
   figure in the underlined sentence" with the original's own words when they were found. The
   model must quote the original, and the quote is looked up in the text, so a figure the book
   itself prints is never "corrected". When the sentence names a row and a column of a table in
   the original, its figure is compared with that cell, without the model
   (`synthesis/tableFigures.js`); the line then names the row, the column and the cell's figure.
   Anything unclear (a name two rows share, a range, a comparison) is left to the model.
   A sentence with 3 to 12 different figures is also asked about figure by figure, and one counts
   as wrong only when a second question, with that figure left out, finds another in the original.
   Decimals the original spells out ("nine-point-two") are read as figures.
   Reference numbers such as "[7, 8]" are not figures. The check is not a guarantee: the model can miss a wrong
   figure. It is skipped when the model stops answering and ends after 3 minutes for a chapter
   of 360 words, longer for a longer one (`FIGURE_CHECK_MAX_MS`; 0 turns it off). Editing the sentence removes its mark. Exports do not
   carry it. Metadata `figure_check`; `figure_check_test.js`,
   `table_figures_test.js`.

**What is left out, and what never is.** The model is told to leave out introductions, previews and
recaps, scene-setting, background the point does not need, filler, and anything said before; and to
keep every term with its meaning, every claim, figure, condition and piece of evidence, and the
people, organizations, places, laws and works named, with their role (`synthesisService.js`). A
guess, opinion or recommendation keeps its owner. In the trial of 2026-12-27 (6 chapters) a chapter
came to 36 to 60% of its source, 44% together.

**Names.** A person, organization, place, law or work comes with what the original says of it: a title,
position, field or relationship, or for a person what they found or did. Before a chapter is written,
`synthesis/names.js` finds the names in code and asks the model one question about all of them. An
answer counts only when the original has a sentence with that name and that role, so nothing the
model knows from elsewhere gets in. Names that are only mentioned, or stand only in a reference such
as "(Perfetti, 2007)", are not forced into the chapter. The model gets the list with the source; a
name that is then missing, or stands there without its role, is asked for once more, as a missing
term is. In a story only the characters' titles and relationships are given to the model, and
nothing is asked for afterwards. The chapter keeps the list in its metadata (`names`); `names_test.js`.

**Footnotes and reference lists.** Under a heading such as "Endnotes", "Notes" or "References", a note
that only says where something comes from is not compressed; it stays in the original, in Research and
**Compare**. A note that explains something keeps its explaining sentences and counts as content.
An author's note that only thanks helpers or says whose views these are is left out as well, wherever it
stands. `synthesis/sourceNotes.js` decides this in code, note by note, whenever a chapter is planned or
written, and for its source links, "Not linked from this chapter" and **Key terms and figures**.
Nothing stored is changed. A chapter planned earlier from such notes only is not written: it says
that there is nothing to compress, and a reading it already had stays (`source_notes_test.js`).

In a story other things matter: a novel's chapter in which people speak (`hasDialogue`) keeps what
happens and why, who says or thinks it, and every turning point, and leaves out gestures, doses,
readings and the like unless the story turns on them. It is not asked for missing terms afterwards.
A book that could not be classified counts as a novel too, so without dialogue it gets both rules.

**Key terms and figures.** Before a chapter is written, DunneLens lists the terms its source sets in
bold or defines in plain words ("a sequence of bits called the key", "X is defined as", "A block
cipher is a family of"), and its bold or measured figures, and gives the model all of them
(`synthesis/fidelity.js`). A term marked in one sentence and explained in another comes with the
explanation. After writing, the terms and bold figures that are missing are looked up in code and
asked for once more, passage by passage; a new sentence is used only if it has the missing item,
and goes after the last sentence from the same passage (`synthesis/completeness.js`, metadata
`completeness`; `completeness_test.js`). It ends after 3 minutes a chapter, and is skipped when the
model stops answering. What is still missing is under **Not found in this chapter**, in **Key terms
and figures** below the chapter. The search is for words: a term the text sets in italics or
quotation marks counts only when its sentence says what it means.

**Lists.** A list of the original stays a list, complete and in its order; only its items get shorter.
`synthesis/sourceLists.js` finds them in code: lines with a bullet or number (also when a list goes on
in the next passage), "1) …; 2) …" inside a sentence, "First, … Second, …", and "three kinds: a, b and
c" when the count agrees. Notes, references, contents pages and exercises are not counted, nor are
lists in a story. The model gets every list with its opening sentence and items, and a missing item
is asked for once more, as a missing term is. A list the
model wrote without marks, one item a line, gets them (`markLists`), so it doesn't run together in one
paragraph. In the chapter a list is one `list` block; an item
counts as one sentence: it has its own **Source** chip, is read aloud and followed in **Compare**, and
is exported with its link (`utils/linkedBlocks.js`, `source_lists_test.js`). Only real HTML tags are taken
out of a chapter's text, so a "<" in a formula and a later ">" never cost the text between them.

**What is compressed.** The chapters, and a foreword, preface or introduction of about a page or
more (250 words; `sectionFilter.js`, `front_essay_test.js`). Shorter ones, the contents, copyright
page, dedication, acknowledgments, appendices, glossary, references and index are not in the Lens
Reading. The rule applies when the Lens chapters are planned, so a book imported before it keeps
its chapters.

## Starting up: the splash screen

While DunneLens starts, a splash screen lists each start-up stage and marks the one that failed
(`frontend/public/splashscreen.*`, `src-tauri/src/desktop.rs`). On Windows the first launch
first unpacks the helper programs into the data folder, which takes a few minutes. Closing the
splash while DunneLens starts (Alt+F4 or the taskbar on Windows, ⌘Q on a Mac) quits DunneLens and
stops whatever it had started; an unpacking cut short is checked and done again at the next
launch.

## First run: the start page

Shown on first run and whenever the reading models are missing; later launches open the
Library. `components/start/`.

1. **Download the reading models** (required). About 5 GB: BGE-M3 (search), the BGE
   reranker v2 (source checking) and Kokoro-82M (voices). Each file is checked against a
   pinned SHA-256 (`backend/config/models.json`, `resourceManager.js`). Handles no
   connection ("Check again"), too little disk space, and a stopped download ("Try the
   download again"). **Choose a folder…** puts the models on another disk before
   downloading ([MODEL_FOLDER.md](MODEL_FOLDER.md)).
2. **Choose a look**: System, Day, Night or Sepia.
3. **Connect a language model**: Cloud (OpenRouter) with a key, or Local (Ollama / LM
   Studio, or Other), with **Test connection**. The key note says the key is kept in the
   system keychain and sent only to OpenRouter. **Do this later in Settings** skips it. The
   step reads "saved" only when the settings response has `aiConfigured` (set when the user
   saves a connection, or an OpenRouter key exists), not because the defaults hold an address.
4. **Add the sample books** (optional): **Install starter library** imports four short
   Markdown books from `frontend/public/samples/md/`, one card each.

**Help** (top right of the band) opens the in-app Help inside the start page
(`StartHelp.tsx`, its own in-memory router); **Back to setup** returns, and a Help link to
another screen returns to the steps.

**Open the library** finishes, once the models are installed. Settings → Setup and reset →
**Run setup again** shows the page again.

## Importing

Import page (**Import** at the right of the top band, filled on the Library and Research,
outlined elsewhere; or the sidebar). One import runs at a time in a FIFO queue (`importQueueService`); stages run in strict sequence
(the "F65" barrier, see CLAUDE.md).

**Tabs:** **File** (Choose files…, or drag and drop), **Web page**, **Pasted text**, **Queue**.

| Source | How it is read |
| :--- | :--- |
| PDF with a text layer | lines read by PyMuPDF, put back into the book's paragraphs, headings, lists and columns ([PDF_IMPORT.md](PDF_IMPORT.md)); embedded table of contents; ruled tables (Settings → Imports → **Find tables in PDFs**, on); optional formula layer (**Read formulas in PDFs**, off) |
| Scanned PDF pages | OCR in the sidecar: Apple Vision on macOS, RapidOCR (ONNX) on Windows and Linux |
| EPUB | Spine parser, one chapter per spine item (titled from its heading; the TOC is not read; near-empty items skipped). Every page is walked whole (`parsers/htmlBlocks.js`): text in any tag is kept, and line breaks in verse. If more than 1% of the text could not be placed, the book's page says so (**About this book** → **Import**) |
| DOCX, RTF | Sidecar parsers (python-docx, striprtf); DOCX opens content controls (`w:sdt`); RTF title and author from the balanced `{\info}` group |
| Markdown, plain text | CommonMark parser; charset detection (BOM, then UTF-16 without a BOM by its zero bytes, then UTF-8 fast path, then jschardet for Shift-JIS, GB18030, Big5, CP1251, KOI8-R, Windows-1252 and others); Aozora heading rules for Japanese |
| HTML file, web page | Readability extraction; a fetched page is decoded in the charset of its `Content-Type`, else its `<meta charset>`, else UTF-8 (`webFetcher.decodeBody`); 12 s idle and 60 s total limits |
| Web search | arXiv, Open Library, Wikipedia, IETF RFCs (Web page → Search); a source that does not answer is named above the results, with **Try again** and a link to its own search; Project Gutenberg is only linked (**Search Project Gutenberg**, opens the browser), because it does not want programs to search it (`webSearchService.searchSources`, `elsewhere`); or Web page → Web address → **Fetch page** |
| Pasted text | Three steps: Text and details, Dossier, Review and add. At least 100 characters, up to 50 MB |

- **Title:** an EPUB is called by the title it states (`dc:title`); without a usable one, and for
  every other file, by the file's name. A title given with the import wins, and the sample books keep
  theirs. A source added to a dossier follows the same rule. The queue takes the same name once the
  file is read. `epub_title_test.js`.
- **License** (`ingestion/sourceLicense.js`): the header and license Project Gutenberg puts around a
  book (EPUB, plain text, Markdown) are taken out of the text, so they are never compressed, and
  kept word for word. Other EPUBs give their license from `dc:rights` or their own Creative Commons
  statement, and keep all their text. It is shown under the synopsis (see the book's page below). A
  version is shown only when the file states one; Project Gutenberg's license has none, so the
  eBook number and date are shown. PDF, DOCX, RTF and web pages are not read for a license.
- **Size limit:** Settings → Imports → **Largest file**, 50 MB by default, 50 to 200 MB. Read on each upload (`middleware/upload.js`), so a change applies without a restart.
- **Duplicates:** a file whose SHA-256 matches an existing book opens the dialog **Book
  already in your library** (`modals/DuplicateBookContent.tsx`, `askReplaceDuplicate` in
  `useModalStore.ts`): **Replace** or **Cancel** (Esc and × cancel). The dialog names what
  Replace also deletes (the old copy's highlights, notes and edited chapters; 409
  `existingBookDetails` from `bookService.describeReplacement`) and the folder the new copy
  goes into. The old copy stays until the new import succeeds, then goes the way **Delete…**
  erases a book (cover file and all; the cost ledger is kept;
  `bookLifecycleService.removeReplacedBook`). If the import fails or you cancel it, the old
  copy stays (the queue removes it only after its last cancel check). A cancelled import's
  half-made book is erased the same way, not left in Research.
- **A file that is one of a dossier's sources:** when the matching book also holds other
  sources (`bookRepository.holdsOtherSources`; 409 `existingBookDetails.inDossier`), Replace is
  not offered, because it would delete the whole dossier. The dialog offers **Import as its
  own book** or **Cancel**; the first makes a separate book and deletes nothing.
- **Progress** ([DESIGN_HOUSE_STYLE.md](DESIGN_HOUSE_STYLE.md) §13): the Import page, the
  Queue tab and the sidebar all name the step running now (Reading the source, Indexing
  passages, Sorting sections, Planning chapters, Writing the Lens Reading), the time since
  the last activity, and an estimate from earlier imports on this computer
  (`lib/importProgress.ts`, `services/ingestion/importProgress.js`). Silence beyond 3
  minutes shows **No progress**. When the language model does not answer during an import, the
  book is still added and its chapters wait to be compressed; the import's synthesis stage is
  recorded as failed, not done (`bookService.js` `modelUnavailable`; a dossier update likewise
  stops starting chapters, `dossier_lens_update_test.js`).
- **The language model at work** (`components/layout/ModelActivity.tsx`, `lib/modelActivity.ts`,
  `services/ai/modelActivity.js`, `GET /api/ai/activity`, `model_activity_test.js`): at the bottom
  of the sidebar, above Settings, on every page and for every feature that asks the model:
  imports, **Compress next N**, **Compress again**, synopses, questions, source checks. It says
  where the model runs ("Language model on 10.1.2.3", "on OpenRouter", "on this computer"), what
  it is doing and for which book, how long the request has waited, and how many more are next in
  line. A request that has just ended shows for up to 8 seconds, so a short one is seen too.
  Between a source check's model calls it says "Checking sources", and source checks left from an earlier
  session show as **Source check waiting** with the reason (starting soon, something else is
  running, or the models did not answer). With the sidebar hidden (its edge, a window under
  1024 px, **Focus mode**) it is in the top band, left of the text size button. It opens the
  book, or Settings → Language model when there is no single book. Calls are recorded in
  `aiService`'s wrapped `provider.summarize()`, so a new feature shows without doing anything.
- **Queue tab:** Running now, Waiting, Finished; **Cancel import**, **Move up/down in
  queue**, **Retry**, **Open book**, **Show log**, **Clear finished**. A cancelled file
  import keeps its uploaded copy until it is removed or cleared, so **Retry** can run it again.
  **Clear finished** removes done and cancelled imports; failed and interrupted ones stay, with
  their uploaded copy, for **Retry** (`library_data_fixes_test.js`).
  **Cancel import** removes the unfinished book, for files and web pages alike. **Retry** goes on
  with a book whose text was already saved (the app was closed, or a later step failed) and keeps
  its chapters, highlights and notes; otherwise it starts again without the unfinished copy.
  Cancelling an import that went on this way keeps the book (`import_retry_test.js`).
  If a source going into a dossier was already added when you cancelled, the dossier keeps it
  and **Retry** does not add it twice (`dossier_retry_test.js`).
  A failed queue action (cancel, retry, reorder, remove, clear) says so in a message.
  A finished import is marked **Done**, or **Sources incomplete** with "1 of 3 chapters has no
  source links yet" when some chapters' source check failed; read live, so it turns to **Done**
  once a later check has made up for it.
- **Taking turns on one graphics card** (`aiService.sharesGraphicsCard`, `shared_card_turns_test.js`):
  when the language model runs on this computer, the chapters asked for are written first; then
  Ollama is asked to unload its model, all their sources are embedded and reranked, and last the
  reranker is unloaded and the model answers the close calls. **All remaining** does this every
  10 chapters. A new chapter says "Sources not checked yet." until its turn comes. With OpenRouter, or a model on another
  computer, each chapter's sources are checked as soon as it is written.
- **Source checks on a slow or busy computer** (`semantic/chapterRerank.js`, `rerank_recovery_test.js`):
  the ranking model gets a few paragraphs first, and then as many at a time as the measured speed
  allows. A request that runs out of time is sent once more in smaller parts; only after that is the
  source chosen by the simpler comparison.
- **Missed source checks are tried again** (`provenanceResolver.js`, `source_check_retry_test.js`):
  a chapter's check that fails gets two more tries, one chapter at a time. If the reading
  models did not answer, the app waits for them first, up to 15 minutes in all per book (the
  import then shows "Waiting for the reading models, then checking sources again"; **Cancel
  import** works). What is still missing is checked about two minutes after the next start
  (`sourceCheckCatchUp.js`), older books included, when no import or compression is running and
  the language model answers. Edited chapters are left to **Check sources again**, and a book is
  given up on after three failed passes. With OpenRouter, close calls in such a check are paid
  model calls, counted in the book's cost.
- **What an import writes:** the original text, the search index, section classification,
  a chapter plan, a synopsis, and the first **three** Lens chapters
  (`bookService.importBook`). The rest are written on request.
- **Two at once:** Settings → Performance → **Make two Lens Readings at once** (off; best
  with 16 GB of RAM or more).

## The pipeline

1. **Parse** (`services/ingestion/`).
2. **Semantic chunking and embedding** (`services/semantic/`): editorial units of 1,500 to
   2,500 words, a 75-word merge-back threshold and an 8,000-character ceiling; BGE-M3 dense
   vectors (1024 dimensions). A passage under 75 words joins a neighbour in its own chapter,
   and none is dropped; a chapter under 75 words in all shares a passage with the one beside it.
3. **Section classification** (`services/ai/sectionClassifier`, `services/structure/`).
4. **Editorial planning** (`synthesis/editorialPlanner`).
5. **Synthesis and provenance** (`synthesisService`, `semantic/provenanceResolver`,
   `attributionArbiter`): each chapter compressed without a word limit, then what is missing
   asked for and the figures checked, then each sentence attributed to its source paragraphs,
   with the BGE reranker confirming candidates.

Formulas survive every step whole: `maskMath` for splitters, `protectMath` for cleaners
([MATHS_AND_TABLES.md](MATHS_AND_TABLES.md)). Word counts use `utils/wordCount.js`, which
weights CJK glyphs at 0.70.

## Library

`routes/LibraryRoute.tsx`, `components/library/`.

- **Continue reading** at the top reopens the chapter last read.
- One row: search (title, author, description), **Show** (All books, Novels, Web and
  articles, Documents), the folder filter (once folders exist), and **More library
  options** (`···`): **Select books**, **Covers** / **List**, **Filter by tag**.
- Each title once, on its generated cover, with a progress line and status words
  (`lib/bookProgress.ts`): "4 of 8 chapters read", "3 of 9 chapters ready", "Original only".
- A filter line counts hidden books, with **Show all books**.
- **Empty Library:** "No books in your Library" says how many items are in Research only
  (`GET /api/books/sources`) and how many are archived; "No books yet" when nothing has been
  imported on this computer.
- **Select books:** click, Shift-click for a range; then **Send to tablet or phone**,
  **Export to DunneNote**, **Export…**, **Move to folder…**, **Delete selected**; **Done
  selecting** ends it. Long runs show "Preparing 2 of 5…" with **Stop**.
- **Folders:** a book is in one folder at a time. Sidebar → Folders → **New folder** /
  **Manage folders** (rename, delete; deleting keeps the books). Folders travel in
  `.dunnelens` bundles.
- **Covers:** a drawing plate chosen from a hash of the book id
  ([DESIGN_HOUSE_STYLE.md](DESIGN_HOUSE_STYLE.md), "Generated book covers").

## Book page

`routes/BookDetailsRoute.tsx`.

- Title, "author · kind", and one line of facts ("11 chapters · Lens Reading, 3 of 11 ready
  · about 1/2 the length · 6 min"). The length compares the chapters written so far with the text
  they were written from (`bookService.getLensLength`), never with the whole book.
- One raised button: **Start reading** or **Continue: chapter N**.
- A text under 75 words is too short to compress; Compress says so (422 `too_short`,
  `editorialService.planChapters`) and the text stays readable in Research.
- **Compress next N** (`book/ChapterSynthesisButton.tsx`) while chapters remain: the arrow
  offers Next 1, 3, 5, 10 or All remaining; **Stop** finishes the chapters in progress.
  Runs of **All remaining** / **Compress now** also show in the sidebar ("Compressing 2 of 5
  chapters", `GET /api/books/compression-runs`); **Compress next N** has its count only on its
  button, and shows in the sidebar as the language model at work (see Importing).
  Each menu item shows how long it will likely take ("about 6 min"), and a running **All
  remaining** shows "about X left" in the sidebar. The times are measured on this computer:
  every compression batch (the import's first chapters, **Next N**, each batch of 10 in **All
  remaining**) that finishes with no failure, Stop or fallback is timed in the
  `compression_batches` table (schema v7), and the estimate is the median seconds per chapter
  over the last 30 batches with the model synthesis would use now, apart for one-chapter
  batches and larger ones (`services/synthesis/compressionEstimate.js`; the `estimate` field
  of `GET /api/books/:id/editorial/progress` and `/compression-runs`; words in
  `lib/compressionEstimate.ts`). No times until a batch with that model has been timed; a note
  at the bottom of the menu says what the times are based on.
- **Original text** opens the Research view.
- **Share and export** (once a Lens Reading exists): **Send to tablet or phone…**, **Export
  to DunneNote**, **Export Lens Reading…**.
- `···` (More for this book): **Rename…** (`PATCH /api/books/:id`; the title only, the synopsis
  and chapters keep their words), **Move to a folder…**, **Attach a source…** (dossiers),
  **Write a synopsis** / **Write the synopsis again**, **Check sources again** (unchecked chapters,
  then passages left out and sentence links for chapters checked before), **Compress
  failed chapters again** (only after a failure or fallback), **Delete…**.
- **Synopsis** card, labelled "Derived text, written from the original". At its foot, **License**:
  the license the source came with; its name is a link that opens the license text from the file.
- **About this book:** details guessed from the text (says so) and the Lens Reading length.
  The **Compression** row shows what the book has cost so far: "$0.42 (310,000 tokens via
  OpenRouter)", or "N tokens via Ollama (local), no cost". It counts every language-model
  request made for the book (stages classify, outline, synopsis, synthesis, attribution,
  bibliography, question, summary), a source check or re-planned outline included, recorded
  in the `llm_usage` ledger by `services/ai/usageContext.js`; the price is the one OpenRouter
  reports (`usage.cost`). Hidden until the first request.
- **Lens chapters:** read and opened times, **Filter chapters…**, a source-check card (coverage, whether
  the next start tries again, **Check sources again**), and
  waiting chapters folded into one line, "N more chapters waiting to be compressed", with
  **Compress now** and **Show them**. Failed chapters say **Failed** with **Try again**.
- **Search index** card: whether the original is indexed.
- **Distilled version** card, below **Search index** (hidden until a chapter is long enough to distill; not in the
  tablet and phone reader): makes the distilled version of every chapter that has none or an old one, with
  **Distill the book** (or **Distill 9 chapters** when some have one). It shows how many are done and about how
  long is left; **Stop** keeps what was made. See "Distilled version" under Reader.
- **Glossary** card, below **Distilled version** (hidden when the book has no entries): abbreviations the
  book spells out, such as "Visual Word Form Area (VWFA)", and uses more than four times in the
  whole text. Each full name opens the original where the book gives it; from 12 entries there is a
  search box. An abbreviation with two meanings lists both. `GET /api/books/:id/glossary`
  (`services/lens/glossary.js`) works it out from the stored passages, with no model, so books
  imported earlier have one too, and it is the same for every chapter. An abbreviation the book
  never spells out is not listed. Bundles carry it. In the Reader, the first use of one in a
  paragraph has a dashed underline; choosing it shows the full name. The writing step is given the
  names of those a chapter uses, as help and not as things to cover. `glossary_test.js`.
- **Names** card, below **Glossary** (hidden when the book has no entries and none can be collected): the people, organizations,
  places, laws and works the chapters' sources tell about, alphabetical, each with up to four
  short descriptions of who or what it is. They are derived text (the model's words, each proven by
  a sentence of the source), and the card says so. A description opens the original where the book says it; a name without a clear one has "See it in the original". From 12 names there
  is a search box (it also finds other spellings and the statements) and a list to show one kind; the first
  100 are drawn, **Show all** draws the rest. `GET /api/books/:id/names`
  (`services/lens/nameIndex.js`) works it out, with no model, from the proven names each chapter
  keeps when it is compressed, so chapters compressed before 2026-12-27 add none until they are
  compressed again. Two names become one entry only when the book leaves no doubt: "Reagan" is
  Ronald Reagan, "OPM" the Office of Personnel Management; Jerry Smith and Bradley Smith stay two,
  and so does a last name that could be either's. Bundles carry it. `name_index_test.js`.
- **Collect names** (button in the **Names** card): adds the names the book only mentions. Code finds the
  capitalised phrases the list does not have; most are not names, so the language model sorts them, 40 a
  request, into the five kinds or "no", and can add none of its own. Each phrase is asked once for the whole
  book; every answer is stored (`name_mentions`, schema v12), so **Stop**, an error or quitting loses nothing
  and **Collect the rest** goes on from there. Such a name has no description but "Only mentioned: see it in
  the original"; the **Only mentioned** switch hides them. A described name always wins over a mentioned
  one. Chapters never change. It takes turns like every model request; about 0.08 s a phrase on an RTX 3080 Ti
  with gemma4:12b (4,100 phrases, about 6 min, for a 900-page report). In a trial about 94% of the names kept
  were right, so a wrong one can appear. Not in the tablet and phone reader, which shows what was collected.
  `/api/books/:id/names/collect` (GET, POST, DELETE), `services/lens/nameMentions.js`, `name_mentions_test.js`.
- **References** card, below **Names** (hidden when the book cites nothing DunneLens can read): the works, laws and
  court cases the book itself cites, alphabetical (those that begin with a number last), with authors, year, title, where published and links. The
  numbers after **Cited** open the original at each passage that cites the entry, **In the book's list** opens
  the entry itself, and a link's name opens its web address. From 12 entries there is a search box and a list
  to show only works, only laws and court cases, or only works the text cites but the book's own list lacks;
  the first 100 are drawn, **Show all** draws the rest. `GET /api/books/:id/references`
  (`services/lens/references.js`) works it out from the stored passages, with no model and nothing looked up
  online, so books imported earlier have it too. Read are lists of works ("Name, A. (2000). Title …",
  "[3] Name. Title. …"), endnotes and their marks in the text, and "(Name & Name, 1987)". "Ibid." and "See
  note 41" count as citations of the earlier work; notes that only explain are left out. An entry whose parts
  are not certain keeps its printed text. Two entries become one only when the address, the DOI, the law's
  number or the full title agrees. Bundles carry it. `references_test.js`.
  **Export**, at the top right of the card, is a menu: **Markdown** (a list with a heading for works, for laws
  and court cases, and for works missing from the book's own list) or **BibTeX** (for Zotero, JabRef or LaTeX).
  It saves the entries the card shows, so a search or the filter narrows it, to Downloads as "<Title>
  (References)". In BibTeX a work is an `@article` or `@book` only when the printed place of publication has
  that form, everything else is a `@misc`, and an entry that keeps its printed text has it as its `note`.
  Authors are split into names only when their form leaves no doubt; otherwise the printed string stays whole,
  in braces. An entry has the same key in every export; with several links, BibTeX gets the first. Not in the
  tablet and phone reader. `POST /api/books/:id/export/references`, `services/export/referencesExportService.js`,
  `references_export_test.js`.
- **Delete…** offers: remove from the Library and keep the original in Research; remove and
  delete the original (default); delete the original only and keep the Lens Reading; and,
  for archived books, delete everything including history (operation D, the only one that
  deletes annotations). All but the first need the exact title typed. An archived book
  (after operation B, or after the original and then the Library copy were deleted) has only D, which keeps the `llm_usage` rows without the book.
- **Archived books** (foot of the Library, folded, shown only when there are some;
  `components/library/ArchivedBooksSection.tsx`, `GET /api/books/archived`): books deleted
  from Library and Research, with **Delete everything…** for each. Book lifecycle states
  ("F52"): `services/lifecycle/bookLifecycleService.js`.

## Reader

`routes/ReaderRoute.tsx`, `components/reader/`. Page-first layout (ui.md §15): the first
line of the chapter starts within 300 px of the window's top at 1440×900.

- **Top row:** **Book** (back), the chapter picker ("Chapter 3 of 12"; type a number to
  jump; unwritten chapters say "Not compressed yet"; "3 of 12" where the row is narrow), **Listen**, **Distilled**, **Compare**, **Notes**, **More** (`···`):
  **Original text**, **Edit this chapter**, **Earlier versions**, **Compress again…**,
  **Chapter read** (set on its own at the end), **Full screen** (F11).
- **Bottom:** **Previous** / **Next**, and the picker. ← and → also move between chapters.
- **Top band:** **Focus mode** hides the sidebar while reading.
- **Lens Reading label** above the title: word count and reading time; click for an
  explanation and an **Original text** button.
- **Source chips** after sentences (**Source (2)** for two passages) appear only while the
  paragraph is hovered or a sentence has focus (`.segment-source-chip`, `canonical.css`); a
  click on the sentence itself starts read aloud, or marks where it starts (Settings → Read aloud). A chip opens a card, "From the original
  text", quoting each passage with its section (and page, for PDFs); **Open in original text**
  opens the Compare pane (below) at the passage. Very short chapters, such as
  poems, can share one passage: the card then lists each (**Title:**, or **First line:** when it
  has no title) with its own **Open in original text**, because the source may be any of them.
  A poem without a title is named by its first line in Research's chapter list too
  (`utils/firstLine.js` at import; schema v9 renames books imported before).
- **Sentence links** (`semantic/sentenceSources.js`, `sentence_sources_test.js`): the source check
  links each sentence, not only each paragraph. The reranker scores the paragraph; embeddings then
  find sentences closer to another passage, and the reranker scores just those (at most four
  passages each); a sentence moves only when it agrees (score at least 0.25). A chapter's
  sentence and paragraph vectors go to the sidecar in one batched request each
  (`embeddingService.embedTexts`). About 3.5 s more per chapter on an 8 GB M1. So a paragraph can have several chips. **Check sources again**
  (book page, `···`) also does this for chapters checked before. First it scores the passages an
  earlier check left out (`semantic/missedPassages.js`; until 2125c31 only a chapter's first five
  were scored) and decides the paragraph's links from all the scores: a link is kept and passages
  that fit as well or better are added, but a link under 0.25 gives way to one above it. It uses
  only the reading models, never changes the text, and leaves edited chapters alone. If the
  reranker does not answer it stops, and the remaining chapters keep their links. New chapters
  are scored against up to 20 passages (`RERANK_MAX_CANDIDATES`), at most 100 pairs a request.
- **Compress again…** takes optional **Instructions** about style or focus; the chapter is
  rewritten from the same source paragraphs, and every passage keeps its links. An edited
  chapter asks first (**Replace my edits**; 409 `has_edits` from the API).
- A chapter not written yet shows **Compress the next chapter** / **Compress the next N**.

### Key terms and figures

- Below the last paragraph of a Lens chapter, above **Previous** and **Next**: a closed line,
  **Key terms and figures**, with how many there are and how many were not found in the chapter.
  It is absent when the original has none, and on a tablet or phone when the book was sent before
  the list was added.
- Open, it lists the terms and figures the original sets in bold, and the first measured figure of
  a passage without a bold one. Each has the original's own sentence and **Show in the original**,
  which opens Compare at that passage. **Not found in this chapter** comes first.
- "Not found" is a search for the same words or number. A term said another way is listed as not
  found, and a number used for something else counts as found, so nothing is ever marked "covered".
- `GET /api/smart-chapters/:id/key-items` (`services/lens/keyItemList.js`), read-only, no model: it
  covers chapters already written, and an edit changes the answer. It uses the writing checklist's
  items (`synthesis/fidelity.js`) without the names of table rows, words in bold only for stress,
  headings that come back, and the same figure written twice. Those are left out of the list only,
  not of the checklist. The file exports leave the list out. `key_items_test.js`.

### Distilled version

`components/reader/DistilledPane.tsx`, `hooks/useDistilled.ts`, `services/lens/distill.js`. **Distilled** (Reader's
top row, between Listen and Compare) opens the chapter's main points as short facts under topic lines, at most
half as long as the Lens Reading. It is made only when asked, by the language model from the Lens Reading, which
never changes: **Distill this chapter** in the column, or **Distill the book** on the book's page. While it is
made the column says so, or that it waits for a turn on a shared computer, with **Stop**.

- **A fact leads to its source:** choosing one takes the Lens Reading to the sentences it was made from and
  marks them. With Compare and Follow on, the original comes level with them. Facts can be selected and copied.
- **Place** (`pickColumns`, `lib/compareLayout.ts`): a column left of the Lens Reading, with the original right of
  or below that when Compare is open. With less than 30rem left beside it, it takes the Lens Reading's place;
  **Lens Reading** (←, top left) or choosing a fact goes back. It has a fixed width and scrolls by itself, and
  stays open from chapter to chapter. **Distilled** again, × or Escape (with the focus in it) closes it.
- **Old versions:** after an edit, a restore or compressing again, the column says "The Lens Reading has changed
  since this was made", with **Distill again**. Nothing is remade by itself.
- **Not distilled:** chapters under 80 words, and your own added words. Hidden while editing. Reading it, or going
  to a sentence from it, does not mark the chapter as read.
- **Mistakes:** in a trial 3 or 4 of 267 facts were wrong, and a few lost a condition such as "unless". Follow a fact
  to its sentence when it matters.
- **Tablet and phone:** the same column, for the chapters that had one when the book was sent. It cannot be made
  there: a chapter without one says to make it on the computer and send the book again.
- **Exports:** Markdown, PDF and EPUB take it with **Include the distilled version** (off by default); the
  DunneNote notebook does not have it.
- `distill_test.js`, `compare_layout_test.js` (C14), `lens_export_test.js` (L11), `phase5_1_bundle_export_test.js`.

### Compare: the original with the Lens Reading

`components/reader/ComparePane.tsx`, `lib/compareLayout.ts`, `lib/compareSources.ts`. Opened with
**Compare** (Reader's top row, between Distilled and Notes) or **Open in original text** on a source
card. The Lens Reading stays the page's own scroll; the original is a fixed pane that scrolls by
itself, so opening, resizing or closing it keeps the reader's place. It stays open from chapter to
chapter. **Compare** again, **Close the original text** (×) or Escape closes it.

- **Pane header:** "Original text · word for word, never changed", **Hide the Lens Reading**,
  **Options for the original text** (`···`) and close; under them the original's chapter list,
  **Follow** and **Next unlinked**.
- **Options:** **Automatic** (side by side when the reading area is at least 56rem wide and wider
  than tall), **Side by side** (stacks below 40rem), **Above and below**; **Mark unlinked
  passages**; **Show typeset formulas**; **Open on its own page** (the Research view, with **Back
  to the Lens Reading**).
- **Resize:** drag the divider, or focus it and use the arrow keys, Home and End. Each arrangement
  keeps its own size. Double-click, or Enter, hides the Lens Reading behind a strip. All
  device-only (`dl.layout`).
- **Follow:** the two texts scroll together, whichever one is scrolled, sentence by sentence: the Lens
  sentence in the middle of the view and the sentence of the original it is closest to are level and
  marked, with an arrow between them (`components/reader/useSentenceFollow.tsx`,
  `lib/compareSentences.ts`; [SENTENCE_LINKS.md](SENTENCE_LINKS.md)). Where no sentence is linked the
  Lens Reading waits. The bar at the bottom of the original says so, offers **Source is earlier** or
  **Source is later** for a source out of order, and says **Matching sentences…** while links are being
  made (**Match sentences again** if that failed). Chapters from before the links existed are matched
  in the background, one at a time, the book read last first, while nothing else runs
  (`semantic/sentenceLinkCatchUp.js`, `sentence_link_catch_up_test.js`; Settings → Performance →
  **Match sentences in the background**, on; the sidebar says **Matching sentences**).
  Without sentence links the texts go passage by passage: the top and bottom of the two are level, the
  source links lead in between, and the passages linked from the paragraph being read are highlighted
  (`lib/compareFollow.ts`). Books sent to a tablet before the original's passages were included go
  from passage to passage.
  **The ends:** scrolled by hand, the original stops at the first and last passage of the stretch it is
  in (chapters of it that follow one another), and the bar says **Choose Next to go on** or **Choose
  Previous to go back**. With Follow off or paused it scrolls through the whole book, and the bar says
  **Not in this Lens chapter** outside the chapters this one was made from. Scrolling the original
  never changes the Lens chapter or marks it as read, and holds back read aloud's own scrolling as
  scrolling the page does. **Next unlinked** and the chapter list show **Follow: paused**; choosing it
  brings the original back. Off while editing. A source opened from its chip stays on show until
  either text is scrolled by hand; the two then come back level.
- **Previous** and **Next**, in the bar at the bottom of the original, are jumps in that text. While the two texts scroll
  together the bar says **Both texts**: they go to the chapter of the original before or after this
  one that the Lens chapter draws on, and when there is none, to the Lens chapter before or after,
  as the Reader's own bar does. Otherwise (Follow off or paused, the Lens Reading hidden or being
  edited) it says **Original only**, and they step through the original's chapter list.
- **"Not linked from this chapter":** a side bar and those words mark passages the chapter was
  planned from but does not link to; **Next unlinked** steps through them. A block is marked only if
  no passage it belongs to is linked. Links name passages, not words, so words dropped inside a
  linked passage are not shown. No marks until every paragraph's sources are checked; the pane says
  so. `GET /api/smart-chapters/:id/source-coverage` (`services/lens/sourceCoverage.js`), read-only,
  no model.
- **Add to Lens Reading** works on text selected in the pane (desktop only).
- **Tablet and phone:** the same pane, without copying. Bundles carry the coverage, and the
  sentence links that had been made; chapters without them follow passage by passage. With an older
  bundle the pane says to send the book again ([BUNDLE_FORMAT.md](BUNDLE_FORMAT.md)).

### Read aloud

Kokoro-82M on this computer (`sidecars/python/tts/`, design in
[DESIGN_KOKORO_TTS.md](DESIGN_KOKORO_TTS.md)). Starts on demand: **Listen**, Space, a
click on any sentence or the chapter title, or **Read aloud** in the card that opens on selected
text. Leaving the Reader, or opening another chapter
yourself, stops it (`useTtsPlayer` unmount cleanup); **Auto-advance** carries on into the next
chapter.

- Bar (under the Reader's top row): play/pause (Space), previous/next sentence (`[` `]`), "Sentence X of Y" and time
  left, **Auto-advance** into the next chapter, speed 0.75× to 2×, voice (Heart, Adam,
  Alice, George), close.
- **A click that only marks the place:** Settings → Read aloud → **Start reading when I click the
  text** (on by default; device-only, `dl.layout` `readOnClick`). Off, a click on a sentence or the
  title marks it (a bar before it and a line under it; a second click takes the mark away) and
  Play, **Listen** or Space starts there. With text selected they read the selection. A click while
  the voice is reading marks the next place and the voice carries on. Enter on the title still reads.
- **Selected text:** select words → **Read aloud** in the card, with the setting on or off. Reads
  every sentence the selection touches, whole, then stops, also with **Auto-advance** on; Play then
  goes on from the next sentence (`lib/selectedSentences.ts`, `playRange`). The sentences asked for
  are marked until the voice starts on them; the next one is marked when they have been read.
- **The voice comes first:** the background catch-up of missing source links gives way after the
  chapter it is on, until read aloud has been quiet for two minutes (`services/ai/voiceUse.js`).
- Follows the spoken sentence; scrolling away pauses that, and the player shows
  **Auto-scroll paused. Resume** to catch up.
- The next sentence is prepared while the current one plays; a citation-only sentence plays
  250 ms of silence.
- The first sentence waits for the voice to load, up to 10 minutes (a cold load from a slow external
  disk); the 30 s synthesis limit starts only once it is loaded (`ttsClient.waitForVoice`).
- While it waits, the bar's start (where Play sits) shows **Loading the voice**, and the place where
  "Sentence 1 of N" will appear (on a phone, a line under the controls) shows the time so far
  and "about N left", from the median of the voice's last ten loads on this computer
  (`model-load-times.json`); "first load on this computer; no estimate yet" without one, and
  "longer than the usual N" past it. The tooltip says the usual time. Before the load starts, or
  once the voice is loaded and the sentence is being made: **Preparing the voice…**. The bar asks
  `GET /api/tts/status?cache=0` every 2 s (`loadingSeconds`, `typicalLoadSeconds`;
  `useVoiceLoad`, `lib/voiceLoad.ts`). Stop or leaving the Reader ends the wait. Past 10 minutes: "Read aloud
  stopped: the voice took longer than 10 minutes to load". When the voice helper answers no
  status request for 2 minutes in a row (after one attempt to start the load): "Read aloud
  stopped: the speech service stopped answering. Restart DunneLens, then choose Listen to try
  again" (`ttsClient.js`, `TTS_SIDECAR_UNRESPONSIVE`).
- The voice gets the words the page shows, not the Markdown and LaTeX behind them: link labels
  without addresses, no emphasis marks or backticks, and formulas of any length in words ("R
  squared", "beta", "a over b", "the sum from i equals 1 to n of"). `spokenText()` in
  `lib/titleText.ts`, for the chapter title and every sentence; sentence numbers stay the page's.
- Settings → Read aloud: **Read aloud** (off hides Listen and stops clicks and Space from reading),
  **Start reading when I click the text**, **Voice**, **Speed**, **Follow the
  spoken sentence**, **Keep the voice model loaded** (about 450 MB; starts 1.5 to 2 s
  sooner), **Audio cache limit** (100 to 5,000 MB, 500 by default; LRU), **Clear the audio
  cache**. The sidecar unloads the voice after 5 minutes idle unless kept loaded.
- On iPad, iPhone and Android the reader uses the system voice (`lib/systemVoice.ts`). Settings →
  Read aloud there has only **Start reading when I click the text**; selected text opens a card with
  **Read aloud**.
  On iPad and iPhone, Speed is converted for Apple's voices, which speed up much faster than
  the Web Speech rate says (2× used to sound like 4×); measured table in `lib/speechRate.ts`,
  `system_voice_speed_test.js`. Android's engine takes the setting as it is.

## Your own Lens Reading

Details: [LENS_EDITING_AND_ANNOTATIONS.md](LENS_EDITING_AND_ANNOTATIONS.md).

- **Edit:** Reader → More → **Edit this chapter**. Click a passage to change it; **Paragraph
  below** / **Heading below** add one; **Save** or **Discard changes**. Saves never call a
  model; they re-index `paragraph_attributions` by block id and keep history in
  `smart_chapter_versions`.
- **Who wrote it:** each passage's origin is DunneLens, **Edited by you**, **Your words** or
  **Quoted from the original**. Your words never show as sourced text.
- **See and undo:** a changed passage has a dashed rule at its left and the changed words
  underlined, with "Edited by you · **Show changes** · **Undo my edit**". Under the Lens
  Reading label, a line counts the chapter's edits, with **Show all changes**.
- **Move or delete:** drag by the dotted grip, or onto the bin in the editor bar; or cut
  (scissors, Cmd/Ctrl+X) and **Paste here**; **Put back** undoes a cut; **Move up** / **Move
  down** for the keyboard. A cut passage never pasted is deleted on save.
- **Earlier versions:** Reader → More → **Earlier versions** ("History of this chapter"),
  each with its reason and **Restore**.
- **Copy the original in:** in Research, select text within one paragraph → **Add to Lens
  Reading**; it becomes a quotation linked to its paragraph. Placement: Settings → Editing →
  **Place copied text near its source** (on). Display: Settings → Appearance → **Copied text
  in the Lens Reading**, **Below** or **Beside** (margin; needs a wide window).
- **Highlights and notes:** select words (mouse, or Shift with the arrow keys) → five
  colours, five typefaces (reading, italic, sans, display, monospace), reach **Exact**,
  **Words**, **Sentence** or **Paragraph**, **Add note**. Click a highlight for **Change
  words** and **Delete highlight**. Reader → **Notes** lists them for **This chapter** or the
  **Whole book**. Ranges are offsets in a unit's plain text (`anchor.js`,
  `inlineLeaves.ts`); a highlight whose words are gone is kept under "Couldn't find in the
  current text" with **Copy** and **Delete**, never dropped.

## Research view and dossiers

`routes/ResearchRoute.tsx`, `routes/ResearchViewerRoute.tsx`.

- **Research** (sidebar) lists **Dossiers** and **Sources**, with search and filters (format:
  PDF, EPUB, Web, Pasted or text; type: Dossiers, Single sources).
- **Empty Research:** "No sources in Research" says how many books are in the Library without
  their original text and how many are archived; "No sources yet" when nothing has been
  imported.
- The viewer shows the original word for word as **one continuous text**, front matter, appendices
  and back matter included. The chapter list marks the chapter on show and jumps to others.
  `components/research/OriginalBook.tsx` (also the Compare pane's text) keeps only the pieces near the
  view on the page (`lib/originalPieces.ts`, about 6,000 characters each); the rest are empty boxes of
  their measured or estimated height, and the scroll position is corrected when an estimate was
  wrong. Pieces with a selection or the focus stay. So Select All, and a browser's own Find, reach
  only the text near the view. A chapter's title is shown, as a small grey label, only where the
  text does not open with it. Its bar: back,
  "Original text · word for word, never changed", **Show typeset formulas** (PDFs with a
  formula layer), **Book details**, **Add a source** (dossiers), **Make the Lens Reading**
  (sources not yet in the Library).
- **Tables:** "Detected table" badge with **Show as text**.
- **Dossiers** gather several sources into one book with one Lens Reading. Made from Import
  → Pasted text → **New dossier**, or Web page → pick several → **Add N as one dossier**.
  **Add a source** / **Attach a source…** appends a file, web page or pasted text and indexes
  it; nothing is written into the Lens Reading until you choose (adding only indexes the new
  source's own chapters, so chapters already written keep their links).
- **Sources not in the Lens Reading yet:** once a dossier has a Lens Reading, a later source
  shows a notice, "A source added to this dossier isn't in the Lens Reading yet: …", on the
  dossier's Research page (under the bar) and on the Lens Reading's Book page (above **Lens
  chapters**' chapter list). Its buttons:
  - **Add chapters for it / them** plans chapters from the new sources alone, adds them after
    the last chapter and writes the first three (the rest with **Compress next N**); chapters
    already written, your edits and reading progress don't change. Not offered when the new
    sources together are too short for a chapter (under 75 words, `tooShort` in `pending`; 409
    `too_short` from `apply`): the notice says so. A short source added with a longer one shares
    its chapters.
  - **Re-make the whole reading…** (asks first) plans and writes every chapter again from all
    the sources, in the same book; with edited chapters it asks **Replace your edits?**.

  Both run in the import queue (sidebar). Any other plan of the whole book from all its
  sources also takes in the new sources, so the notice goes away: Book page → `···` →
  **Compress failed chapters again**, or `POST /api/books/:id/editorial/generate` with no
  topic (`editorialService.generateOutline` moves the coverage marker). `services/lens/dossierLensService.js`,
  `GET /api/books/:id/dossier-sources/pending`, `POST /api/books/:id/dossier-sources/apply`.
- When a dossier has a Lens Reading, its Research bar shows **Open the Lens Reading** instead
  of **Make the Lens Reading**.

## Sharing and export

- **Tablet or phone:** Book page → Share and export → **Send to tablet or phone…**, or the
  Library selection bar. Saves a `.dunnelens` bundle per book with a Lens Reading
  ([BUNDLE_FORMAT.md](BUNDLE_FORMAT.md)); on macOS one share sheet offers them all. The
  iPad, iPhone and Android reader opens them read-only, with edits, folders and highlights.
  It has no Import or Research list (`Sidebar.tsx`; `/research` goes to the Library) and
  cannot compress: an uncompressed or failed chapter says to compress it on the computer and
  send the book again (`READER_ONLY_HINT` in `SmartEmptyState.tsx`), with no Compress buttons.
- **Markdown, PDF, EPUB:** Book page → Share and export → **Export Lens Reading…**, or the
  selection bar's **Export…**. Switches **Include the original text** (on; Source links
  then open the paragraph), **Include highlights and notes** (on) and **Include the distilled
  version** (off; the short facts come first, each with a link to its Lens paragraph, for the
  chapters that have them). Every file says it is
  derived text, and † marks sentences with no source. Chapter titles keep their italics
  and bold; in the PDF and EPUB a formula in a title is written in ordinary characters
  (L₂, R²), and contents lists and bookmarks show titles as plain text. Saved to Downloads
  ([LENS_EXPORT.md](LENS_EXPORT.md)).
- **DunneNote:** Book page → Share and export → **Export to DunneNote**: a notebook with a
  Lens Reading section and an Original text section, in Downloads. Export only
  ([DUNNENOTE_EXPORT.md](DUNNENOTE_EXPORT.md)).

## Maths and tables

- **Formulas stay whole:** LaTeX (`$…$`, `$$…$$`, `\(…\)`, `\[…\]`) in imported text reaches the
  Lens Reading intact and is typeset with KaTeX. Wide display formulas scroll in their own
  box. Bold and other letter styles from the unicode-math package (`\symbfit`, `\symbf`,
  `\symcal`, …) are typeset too (`frontend/src/lib/mathMacros.ts`).
- **The text of a PDF** ([PDF_IMPORT.md](PDF_IMPORT.md)): paragraphs are whole across lines,
  columns and pages; endnotes, footnotes and small print stay. Only running heads and page
  numbers are taken out, and only when they come back on pages close by. Every character of the
  PDF's text is counted against the book's: Book page → About this book → **Import** says what did
  not arrive, which pages are pictures without text, and how many characters could not be read, with
  their pages. Those stand in the text as `⟨?⟩`.
- **Figures in PDFs** are shown in the original text (Research, and the Reader's Compare), with their
  captions. Below a figure, **Show the words in the figure** lists the words inside it. The Lens
  Reading and the exports have the caption only.
- **The imported file** is kept with the book, in the app's own data folder, and goes when its
  original text is deleted.
- **Tables in PDFs:** ruled tables only (PyMuPDF `find_tables`), accepted only when the cells
  hold all of the words. A table with rules only at its head and foot is read from the places of
  its words, and stays text when its columns are in doubt. A table of figures with rules only
  under its headings, such as a financial statement, is found as well.
- **Formulas in PDFs:** pdfmath, off by default (several seconds a page), as an overlay; the
  original text is never changed.
- Details, limits and the reasons for each default: [MATHS_AND_TABLES.md](MATHS_AND_TABLES.md).

## Settings

One category per page at `/settings/<category>`; every change applies at once and the
header says "Saved", except the language model's connection, saved with **Save connection**
([DESIGN_HOUSE_STYLE.md](DESIGN_HOUSE_STYLE.md), "Settings, one category per page").

| Category | Controls |
| :--- | :--- |
| Appearance | Theme (System, Day, Night, Sepia), Contrast (Automatic, Standard, More), Text size (×1, ×1.15, ×1.3), Names in the sidebar, Names in the sidebar with more contrast (both `dl.layout`; not in the tablet and phone reader), Copied text in the Lens Reading, Reduce motion, Reduce transparency. Device-only (`dl.appearance`). |
| Language model | Provider: OpenRouter (key in the system keychain, model id with suggestions) or Local (Program: Ollama, LM Studio, Other; Address; Model; optional API key). **Test connection**, **Save connection**. Local only, below Test the connection: **Wait for an answer** (1, 2, 3 (recommended), 5, 10, 30 minutes; saved at once; help topic `local-model-wait`). A local model gets one request at a time, of any kind: chapters, source checks, synopsis, questions (`services/ai/modelCallQueue.js`, `LOCAL_LLM_CONCURRENCY`); time in that queue does not count towards the wait. A chapter is streamed, and the wait is for its next piece. A chapter whose local request times out is asked for once more before it is marked Failed. Cloud models write two chapters at once. |
| Imports | Largest file, Find tables in PDFs, Read formulas in PDFs |
| Editing | Place copied text near its source |
| Performance | Make two Lens Readings at once; Match sentences in the background (on); Unload search models after (Automatic, 2, 10, 30 minutes, Only when DunneLens quits), with this computer's measured reload time (ui.md §14) |
| Sharing computers | Take turns with other programs (on); what was found on this computer and on the language model's; Length of a turn (2, 5 (recommended), 10, 20, 30, 60 minutes); with a local model, Address on the language model's computer; with one on another computer that asks for it, Code (12 digits) with **Add this computer**, and **Remove** once added; **Resume** after the owner stopped DunneLens. Help topic `sharing-computers`. See Turns on shared computers. |
| Models | Model folder: **Choose…**, **Use default**, moving with progress, **Restart now** ([MODEL_FOLDER.md](MODEL_FOLDER.md)); refused while a model downloads (409 `DOWNLOADING`), and downloads wait (409 `MODELS_MOVING`) until the restart |
| Read aloud | See Read aloud above |
| Sounds | Interface sounds, Volume (24%), Sound on theme change, Play motif |
| Accessibility | Guarantees, known limits, every key ([ACCESSIBILITY.md](ACCESSIBILITY.md)) |
| Privacy | What stays on this computer and what leaves it |
| Setup and reset | Run setup again; Reset to defaults (language model, imports, performance, read aloud, sounds; books kept) |

The top band also has quick buttons for text size and look.

## Turns on shared computers

`services/ai/turnstile.js`, `turnstile_test.js`; Settings → Sharing computers
(`SharingSection.tsx`), `GET /api/ai/turns`, `POST /api/ai/turns/resume`, `POST /api/ai/turns/pair`.

- Optional. Uses [DunneTurnstile](https://github.com/aacloudguy/dunneturnstile) (version 0.2 or later) where it
  runs, and changes nothing where it does not. This computer's is asked over `http://127.0.0.1`.
  Another computer's is asked over https only, and only on the home network: it shows a certificate
  it made itself, whose SHA-256 fingerprint is checked before anything is sent. All connections are
  opened in `services/ai/turnstileLink.js`; never ask DunneTurnstile from anywhere else. A local model's requests claim the graphics card of
  the model's computer (port 7790 there, or the address in Settings); the sidecar's models claim
  this computer's. A model on this computer shares that one claim. Cloud models claim nothing.
- A claim lasts one turn and covers every call in it. At its end it is extended if nobody waits,
  else the models leave memory and DunneLens goes to the back of the line, always between two
  calls. After 10 s without work it is given back. A search or a question asks for 2 minutes.
- While in line, the notice at the bottom of the sidebar and the import's progress say "Waiting for
  a turn on studio, 2nd in line". Waiting is left out of time limits, estimates and the "No progress"
  note. Cancelling an import that makes its own book, and Stop for **All remaining**, work in line;
  an addition to an existing dossier waits, so that it is never left half done.
- The owner's stop is a pause, not an error, because features fall back to poorer results on
  errors. **Resume** is below the notice in the sidebar and in Settings → Sharing computers.
- Another computer lets in only devices it knows. Its owner makes a code of 12 digits there
  (DunneTurnstile's page, **An app**, **Add a device**; it works once, for 10 minutes), and the user
  types it into **Code** in Settings → Sharing computers and chooses **Add this computer**. The code
  is checked against the computer's certificate first; if it does not fit, nothing is sent. Each
  refusal has its own words under the field (does not fit this computer, wrong, ended, too many
  devices, too many tries, an older DunneTurnstile, no answer). **Remove** forgets the computer.
- A service that does not let DunneLens in stops the work there: going on without a turn would push
  into someone else's. The sidebar says "Stopped: 192.168.1.20 asks for a code" (its name is not
  known before it lets DunneLens in) with **Enter the code**, which opens Settings → Sharing
  computers; an import says the same. The other reasons are "shows another certificate" (than the
  one kept with the token: nothing is sent, and a new code is needed), "has an older DunneTurnstile"
  (before 0.2: it must be updated there) and "got too many wrong codes" (asked again after a
  minute). It goes on by itself once the code is entered, turns are switched off, or the service
  lets it in (tried every 30 s). It counts as waiting, not as a time-out.
- A claim that is refused for now (429 for too many claims, or any answer that is not understood) waits
  and is asked for again every 30 s: nothing runs without a turn. Only a 400, "it can never be granted",
  lets the work go on without one; Settings then says **Can't give a turn** with the service's reason.
- The token that the service gives for the code is this device's alone. It is kept in the keychain
  (`turnstile.token`), never sent to the page, and sent only to the address it was given at, after
  that computer has shown the same certificate again (`turnstile.tokenUrl` and
  `turnstile.tokenFingerprint` in `settings.json`). A token saved before DunneTurnstile 0.2 has no
  fingerprint: it is removed at start, and the Code row says why. Claims never name a book.
- Only the running app takes turns; tests and tools never do (`DUNNELENS_TURNSTILE=off` also turns
  it off). PDF text, tables and formulas are read without a turn.

## Looks and sound

- **Looks:** Day, Night and Sepia, plus System, each with a More-contrast variant.
  `styles/tokens.css` is the only source of colours; `npm run check:contrast` enforces AA
  (AAA with More contrast). More contrast (Settings → Appearance → Contrast) is also a plainer
  look: a plain top band with a hairline, solid icons, and a solid fill on whatever is selected
  (`styles/high-contrast.css`). Manrope for the interface, Literata for reading text and titles.
- **Sidebar:** drag its right edge to resize it (200 to 340 px), double-click the edge to hide it
  to a labelled rail, click the rail to bring it back. With **Names in the sidebar** off (Settings →
  Appearance) it is a strip of icons: Library, Research, Import, any running import or compression,
  Settings and Help, each with its name on hover and keyboard focus. Recent books and folders are
  left out of the strip; the Library has both. The names switch for More contrast is separate. Below
  1024 px the sidebar is an overlay and always has names.
- **Window:** opens at about 85% of the screen's work area the first time, then at the size,
  position and state (maximized, full screen) it was left in, moved back onto a connected screen if
  needed (`src-tauri/src/window_frame.rs`; `window-state.json` in the data folder).
- **Interface sounds:** three generated sound sets, one per look (Day → `spring`, Night →
  `lens`, Sepia → `coffee`; the ids predate the current looks), 18 events each, made by
  `tools/sound-design/generate.mjs`. Preloaded into one shared `AudioContext`, which read
  aloud also uses. Finished-task and import sounds are held back while read aloud speaks.

## Keyboard

Everywhere: ⌘\ / Ctrl+\ sidebar (its edge, focused: ← → Home End resize, Enter hides); Escape closes; Tab / Shift+Tab; ← → Home End in option
sets; menus take ↑ ↓ Home End Enter and letter type-ahead. Reader: ← → chapters (not while a dialog, popup or menu is open); digits in
the chapter picker move to a chapter (Enter opens it); F11; Space read aloud (outside buttons, fields, dialogs and menus); `[` `]` sentences; Shift+arrows to highlight;
⌘/Ctrl+Enter saves a note. Editor: Enter opens a passage, ⌘/Ctrl+Enter finishes it,
⌘/Ctrl+X cuts, ⌘/Ctrl+V pastes below. The in-app list is in Settings → Accessibility
(`AccessibilitySection.tsx`).

## Privacy and local storage

- No telemetry. The library is one SQLite database (WAL) in the app's data folder; Node is
  its only writer.
- Search, source checking, OCR and voices run on this computer. With OpenRouter, the
  passages being compressed are sent to OpenRouter over HTTPS; with a local model, requests
  go only to the address entered.
- API keys live in the system keychain (`keyring` crate), are masked in every settings
  response, and are sent only to the URL they were saved for.
- The local API needs a per-launch token, a loopback Host and an allowed Origin (CLAUDE.md,
  "Local API security").
- Every language-model request is written to the `llm_usage` ledger against its book; see
  Book page above.
