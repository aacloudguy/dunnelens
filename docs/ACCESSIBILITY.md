# Accessibility

DunneLens's interface follows the emir design system (Phase 3). This page records the contrast rules, how they are checked, and every place a theme departs from them.

## Themes

| Theme | Source | Text contrast | With contrast on |
|---|---|---|---|
| Day | emir `day` / `dayContrast` | WCAG AA (4.5:1) | AAA (7:1) |
| Night | emir `night` / `nightContrast` | WCAG AA (4.5:1) | AAA (7:1) |
| Sepia | DunneLens's own reading theme | AA where feasible (see exceptions) | AAA where feasible |

Controls, outlines and the focus ring need 3:1 in every theme.

"System" follows the device's light/dark setting (Day or Night). Contrast is "Automatic" by default and turns on when the device asks for more contrast (`prefers-contrast: more`). The choice is stored on this device only.

With contrast on, the look is also plainer (ui.md §2): the toolbar band takes the page's ground with a hairline below it, icons use their solid painting, and a selection is a solid fill. `styles/high-contrast.css` turns everything on that fill (muted text, badges, outlines, rings drawn on it) to the selection's own ink.

## Where the values live

- `frontend/src/styles/tokens.css` defines every theme. It is the only source of colour values. Tailwind maps the variable names in `frontend/tailwind.config.js`.
- `scripts/check-contrast.mjs` parses `tokens.css` and checks each text/background and UI pair. That covers every text colour on `bg`, `surface`, `panel` and `subtle`; text on fills (`on-brand`, `on-accent`, `on-status`); button faces; wells; and outlines and focus. With contrast on it also checks that the band is the page's ground, that its hairline reaches 3:1, and that the solid selection reaches 3:1 against every ground. It runs at the start of `npm test`, or on its own with `npm run check:contrast` (`--verbose` lists every pair).
- `scripts/contrast-allowlist.json` lists the Sepia exceptions. Only Sepia entries are allowed, and each needs a reason. An entry that no longer fails makes the check fail, so the list can't go stale.

## Sepia exceptions

None at present: every checked Sepia pair meets AA, and AAA with contrast on. Sepia departs from emir in its palette (warm paper, brown ink, brown fills in place of blue and gold), not in contrast. If a future change needs an exception, add it to the allowlist and list it here with its reason.

## Other rules

- **Focus:** a 3px achromatic outline (`--focus`: near-black on Day and Sepia, near-white on Night), offset 2px. Focus never looks like selection, which uses an accent fill plus a bar at the inline start (a solid fill in high contrast). On the toolbar band the ring uses `--chrome-focus`, and inside dense lists (`.focus-inset`) it is drawn inset. Under `forced-colors` the ring is `CanvasText`; controls get real `ButtonText` borders, and selected items a `Highlight` outline.
- **Text size:** Standard, Large and Larger set `--scale` (×1, ×1.15, ×1.3). The root font size is `16px × --scale`, so every rem-based size follows it.
- **Motion:** `prefers-reduced-motion` and the Appearance "Reduce motion" setting (`data-reduce-motion`) both cut animations and transitions to effectively zero.
- **Transparency:** the Appearance "Reduce transparency" setting (`data-reduce-transparency`) makes translucent chrome solid.
- **Text size:** Standard, Large (×1.15) and Larger (×1.3) scale the root font size, so every rem-based size follows. Layouts must still fit at ×1.3.
- **Controls:** the `components/ui` primitives (see `docs/UI_PRIMITIVES.md`) carry the roles and states: switches, radio groups, `aria-pressed`, and labelled fields with described errors. They show state with an icon or mark as well as colour. Desktop control sizes are 28, 36 and 48px, all above the 24px minimum target size in WCAG 2.5.8.
- **Fonts:** Manrope (the UI, in every look, so changing the look never reflows the page) and Literata (reading text and titles) are bundled locally, with Montserrat for one optional highlight-note font. Scripts these subsets don't cover (CJK and others) fall back to system fonts.

## Colours outside the tokens

Screens take every colour from the tokens (Phase 3 step 4), so `check-contrast.mjs` covers them. The exceptions are deliberate and are not theme colours:

- **Generated book covers** (`library/BookCard.tsx`): fixed dark gradient palettes per theme with white titles and dark-glass chips. Each palette's lighter end keeps white text at 4.5:1 or more.
- **Modal scrims** (`bg-black/60` behind dialogs) dim the page; no text sits on them.

Fills always pair with their `on-*` token (`text-on-brand`, `text-on-accent`, `text-on-status`) or use the `components/ui` primitives, which do; never `text-white` on a theme fill, because Night's fills are light.
