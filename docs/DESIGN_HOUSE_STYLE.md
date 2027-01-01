# DunneLens and the DunneCorp UI standard

DunneLens follows the DunneCorp UI standard (`dunnecorp-standards/ui.md`, version 7, next to this repo). That standard is not part of this repo, so the parts DunneLens depends on are restated briefly below. Phase 4 (2026-11) built DunneLens to it, and version 7 was adopted in 2026-12. This file lists what DunneLens adopts, what it adds, and where it departs.

## Adopted as written

- Looks: Day, Night and Sepia, plus System. Contrast is a separate switch. Text size is Standard, Large or Larger. Reduce motion is a setting. All of these are device-only (`dl.appearance`).
- High contrast (ui.md version 7, §2): a plain band with a hairline, the solid icons and a solid selection, in Day, Night and Sepia. The colours are in the `[data-contrast='more']` blocks of `tokens.css`; `styles/high-contrast.css` holds the rest. A new kind of selected element goes in the two lists there. `--tint` is for pale areas that are not a selection.
- Fonts:
  - Manrope for the UI in every look. Until 2026-12 Night used Inter and Montserrat; that changed the layout when the look changed, so Night now uses Manrope too, and ui.md §3 made that the rule in version 6;
  - **Literata** for reading text (the Lens Reading and the provenance previews; the Research view is a departure, below) and for book and chapter titles (`--font-title`, the `.reader-title` rule). The bundled files carry the optical-size axis, so large titles get Literata's display cut;
  - Montserrat only as the "display" font a reader can pick for a highlight note;
  - the system mono stack.
- Sizing: everything is in rem, under one `--scale` root multiplier.
- The hybrid control grammar:
  - raised for the one main action per view and for tiles that open a book;
  - sunken for fields and tracks;
  - flat for chrome, lists and secondary actions.
- An achromatic focus ring, a selection shown by an accent fill plus a bar (a solid fill in high contrast), and colour never used as the only signal.
- Icons (ui.md version 7, §7): 62 modelled icons and 30 flat marks, all drawn in `tools/icon/ui/shapes.mjs` and generated into `components/ui/icons` (`npm run icons:build`; `icons:check` is part of `npm test`). No icon package is installed.
  - `icons.css` picks the Day, Night or high-contrast file from the theme and the ground (navy band, `.on-cover` for book covers). With contrast on, the band is no longer a dark ground of its own.
  - On filled buttons (main, and danger on hover) the icon is a solid shape in the label's colour: a modelled icon falls to about 2:1 on those mid tones.
- Shell: a navy toolbar band (the look's plain ground in high contrast), a sidebar that collapses to a labelled rail (double-click or Enter on its edge), and an overlay below 1024 px.
  - The icon strip (§8) is the sidebar with **Names in the sidebar** off. Names are on by default in every look; high contrast has its own switch. The strip holds only places to go, so recent books and folders, which have no icons to tell them apart, are left out. The link's own label is what appears on hover and focus (`shell.css`), so the shown name and the accessible name cannot differ.
  - The names stand beside the icons, not under them: the sidebar already had a labelled column.
  - The window opens at 85% of the work area, then where it was left (`src-tauri/src/window_frame.rs`).
- Startup: the splash lists the real boot stages, can be dragged out of the way from anywhere on it, and starts on top but stops being on top once another window is focused; and there is a start page. Every empty state says why it is empty.
- Gates:
  - `npm run check:contrast` is the first step of `npm test`;
  - the forced-colours block;
  - the in-product Accessibility page (Settings → Accessibility).
- **§14 Settings and limits** (ui.md version 3, 2026-11-30). The first setting built to it is Settings → Performance → **Unload search models after** (`models.unloadAfter`): the choices, a one-line description, this computer's measured reload time under the control (`GET /api/settings/model-memory`, the median of the sidecar's last 10 loads), and a **How to choose** link to the Help article `model-memory` (`/help?topic=<item id>` opens any Help item). Older settings get the same treatment as they are touched.
- **§13 Long-running work** (ui.md version 3, 2026-11-30), for imports. The sidebar, the Import page and the queue say the same three things, from `lib/importProgress.ts`: the step running now ("Indexing: batch 3 of 5", "Waiting for the language model"), the time since the pipeline last did something, and an estimate from earlier imports on this computer ("About 4 min left, going by 6 earlier imports here"), or "First import on this computer: no time estimate yet". Silence beyond 3 minutes, or beyond the language model's time limit while waiting for it, shows a **No progress** note (announced politely). Backend: `services/ingestion/importProgress.js`; Help: `import-progress`. Every language-model request, inside an import or not, also shows in the sidebar, or in the band while the sidebar is hidden (`components/layout/ModelActivity.tsx`; Help: `model-activity`).

## Added by DunneLens

- **Sepia look.** This is a reading theme. It may deviate from the contrast bars where an entry in `scripts/contrast-allowlist.json` and `docs/ACCESSIBILITY.md` documents it.
- **Derived vs source.** The product rule is that derived text must never pass for source text. In the house style that is carried by three channels, never by colour alone:
  1. The Research view (source) and the Reader (Lens Reading) each have a header with its own icon and label.
  2. Sentences with no provenance keep the muted, dotted-underline style.
  3. The provenance popover says "No source paragraph" in words, with the no-provenance glyph.
  4. A paragraph that was never source-checked (no attribution row, for example because verification failed during import) is shown the same muted, dotted way, with "Sources not checked yet." in words. The Book page says how many chapters have been checked and, on the desktop, offers "Check sources again".

- **Compact (phone) width, below 640 px.** The standard's §12 says tablet and phone use the same components; DunneLens adds one breakpoint for the iPhone reader. Below 640 px:
  - there is no rail; the band's sidebar button opens the existing overlay;
  - band actions with a label show only their icon (the label stays the accessible name), and the band shows the section without the book title;
  - the Read-aloud bar is one row (play, previous, next, auto-advance, speed, close); the progress line is left out, and errors still show, on a row of their own;
  - the Reader chapter title is about two lines, not four;
  - the Reader's top row shows icons only and its chapter picker says "3 of 12", so the row stays on one line (also when Compare leaves the Lens Reading less than 40rem);
  - page padding is 0.75 rem.
  Every labelled button is at least 44 px wide as well as tall with touch input. iPhone landscape is wider than 640 px and uses the tablet layout. Implemented in `styles/shell.css`, `styles/ui.css` and the `sm:` variants of the routes.

- **Settings, one category per page** (2026-12-05). `/settings/<category>` shows one category: Appearance, Language model, Imports, Editing, Performance, Models, Read aloud, Sounds, Accessibility, Privacy, Setup and reset. A wide window (1024 px and up) lists the categories beside the open one; a narrow one shows the list, with a line on each, at `/settings`, and each category leads back with **All settings**. Every setting applies as soon as it changes, and the page header shows and announces "Saved". The one exception is the language model: its provider, address, model and key only make sense together, so they are a draft until **Save connection** (the page's one raised button), and the draft survives visits to other categories. Old `/settings#<category>` links still land on the category. Implemented in `routes/SettingsRoute.tsx` and `components/settings/SettingsNav.tsx`.
- **No sideways scrolling at phone width** (WCAG 1.4.10, 2026-12-05). Rows of controls wrap (the Reader's chapter actions, segmented controls), and a displayed formula wider than its column scrolls in its own box (`.math-display`), which joins the tab order while it overflows.

- **Generated book covers.** Each cover is a drawing plate on the cover gradient. A technical drawing (a gear, a protractor or circuit traces, plus construction circles and a dimension line, in brand gold) overlaps a historical, architectural elevation (a Roman arch, a temple front, a dome in section, a Gothic window or a viaduct, in cover ink). There is a faint blueprint grid and a plate number in Roman numerals. The plate is chosen from a hash of the book id, so it never changes for a book. The drawing fades behind the title band so the title stays clear. Covers are decorative: hidden from assistive technology and in forced-colours mode. Implemented in `components/library/BookCoverArt.tsx` and `styles/book-cover.css`, with the cover tokens in `tokens.css`.

- **Page-first pages** (2026-12-05; ui.md §15 since version 6). A page leads with its content. The Reader has one quiet row above the chapter (back, chapter picker, Listen, Notes, More) and the first line of the chapter starts within 300 px of the window's top at 1440×900; the Library has one row (search, folder, `···`); the Book page has one raised button (Continue or Start reading) and puts the rest in **Share and export** and `···`. Statistics go in an **About this book** card, not on the hero. Read aloud starts on demand (Space or Listen); its bar is hidden until then. The Lens Reading / Original text label sits above the chapter title and explains itself on click, so the derived-vs-source channel 1 stays in words.
- **Menus** (2026-12-05; ui.md §15). Secondary actions go in a menu (`components/ui/Menu.tsx`, `.ui-menu*` in `styles/ui.css`; guide in `docs/UI_PRIMITIVES.md`): a flat button with a label, or `···` (MoreHorizontal) with the label as its accessible name. Items are actions, checks or radio choices, with an optional one-line hint; destructive items come last, after a separator, in the danger colour, and open a confirmation. Keyboard: Enter, Space or ↓ opens on the first item, ↑ on the last; arrows, Home, End and type-ahead move; Escape closes and returns focus to the button; Tab or a click outside closes. An item that cannot run now stays visible but disabled, with its reason as the hint.
- **Compare pane** (2026-12-22). The Reader can show the original text with the Lens Reading (`components/reader/ComparePane.tsx`, `.compare-*` in `styles/shell.css`). It follows §8 for panes (drag or arrow keys on a separator, double-click to collapse, size remembered on the device). Derived vs source stays in words: the pane is headed "Original text · word for word, never changed", its text is in the Research view's Georgia, and the collapsed Lens Reading keeps its name on its strip. A passage with no link has a side bar and the words "Not linked from this chapter", never colour alone. With touch every button in it is at least 44 px; the divider is 24 px, because a wider one would cover the buttons beside it, and **Hide the Lens Reading** and the layout choices do the same work with full-size targets.

## Departures

- **Research view typeface.** §3 puts reading text in Literata. The Research view's source text is in Georgia (`.research-prose` in `styles/canonical.css`), so that source text looks different from the Lens Reading. The owner approved this on 2026-12-21.
- **The Lens Reading editor keeps the reading width.** §3 and §15 (version 7) give a surface where the user writes the full width of its work area. The editor (`LensEditor.tsx`) changes passages of a chapter that is presented for reading, so it stays in the Reader's column and lines break much as they will when read.
- **The names setting is worded for a sidebar.** §8 names the setting "Show names under icons". Here it is **Names in the sidebar**, because the names stand beside the icons, and high contrast has its own switch.
- **Font pinning.** The standard asks for a `SOURCES.md` with SHA-256s. Literata comes from the `@fontsource-variable/literata` npm package, and `package-lock.json` pins its integrity hash. Manrope and Montserrat are emir's subset files in `frontend/src/assets/fonts/`, with their OFL texts.
- **Chrome divider.** `--chrome-line` is decorative and is exempt from the 3:1 UI bar. The toolbar controls carry an icon plus a label, so no control is identified by that line.
- **Start page on later launches.** The standard shows recent items and the ways in on every launch. DunneLens shows the start page only while setup is incomplete: on first run, and whenever the reading models are missing. Later launches open the Library, which already holds "continue reading" and the recent books, so the reader isn't one click further from the book.
