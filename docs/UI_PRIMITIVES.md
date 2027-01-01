# UI primitives

Phase 3 step 2, reworked in Phase 4.3 to the hybrid grammar of the DunneCorp UI standard (`../dunnecorp-standards/ui.md` §5). Import them from `frontend/src/components/ui`, and icons from `frontend/src/components/ui/icons` (how they are drawn and added: `SOURCES.md` there). Their looks are in `frontend/src/styles/ui.css`, built on the theme tokens in `styles/tokens.css`. Screens should use these components instead of styling raw `<button>`, `<input>` and similar elements.

To see every component in the current theme, run `npm --prefix frontend run dev` and open `/dev/ui`. The gallery route exists only in dev builds.

## Which one to use

Controls are sorted by what you do with them. Since Phase 4, only real actions are raised:

| Kind | Meaning | Components |
|---|---|---|
| Raised | Press it; it matters | `Button variant="main"` (one per view), `Tile` (things that open) |
| Sunken | Type in it, or it's a track | `Input`, `Textarea`, `Select`, the track of `Switch`, `Segmented` |
| Flat | Read it, or quiet navigation | `Button` `outline`/`quiet`/`danger`, `IconButton`, `ListRow`, `Rail`, `Card`, `Badge`, `Chip`, `Tag` |

- **`Button`**
  - `variant="main"`: raised. The one primary action in a view.
  - `outline` (the default): flat with a border. Every other button.
  - `quiet`: flat and borderless. Toolbars and secondary text actions.
  - `danger`: flat, in the error colour, for destructive actions. Give it a trash or similar icon too.
  - Sizes are `sm` (1.75rem), `md` (2.25rem, the default) and `lg` (3rem). With touch input every size grows to at least 2.75rem (44 px). `loading` shows a spinner and blocks clicks. `pressed` makes it a toggle button: it gets `aria-pressed`, a selection fill, and a bar for `quiet`.
  - Inside an element with class `on-chrome` (the toolbar band: navy, or the look's plain ground in high contrast), `quiet` and `outline` become translucent and the focus ring uses `--chrome-focus` (white on navy).
- **`IconButton`:** requires `label`, which becomes its accessible name and tooltip. It defaults to `quiet`.
- **`ListRow`:** a flat row for lists of things that open (books, chapters, recent items). Props: `icon`, `title` (one line, truncated), `meta` (one muted line), and `end` (trailing content before the chevron). With `to` it's a router link; otherwise it's a button. `selected` draws the selection fill plus an inline-start bar and sets `aria-current`.
- **`Rail`:** what a collapsed pane leaves behind. It shows the pane's name rotated (DunneFlow design rule 24) and expands the pane on click.
- **`Field`:** wraps one `Input`, `Textarea` or `Select`. It links the label and wires the `hint` and `error` text through `aria-describedby`; `error` also sets `aria-invalid` and is announced.
- **`Switch`:** for an on/off setting that applies immediately (`role="switch"`). The knob carries a mark when on, so the state isn't shown by colour alone.
- **`Segmented`:** for picking one of 2–5 options (`role="radiogroup"`). It's a single tab stop: arrow keys, Home and End move the selection and skip disabled options.
- **`Card`:** a flat container, not interactive. Use `as="section"` or `"article"` when it has a heading.
- **`Tile`:** a raised surface you can click. With `to` it's a router link; otherwise it's a button. Use it only for things that open (a book, a start-page action). A selected tile shows the selection fill, a 3px ring and a check mark.
- **`Chip` / `Tag`:** pill-shaped filter and tag toggles (`Chip`, a button; pass `pressed` for toggles, `count` for a muted number, `dashed` for "show more") and the same shape as a plain label (`Tag`). A pressed chip shows the selection fill, a border in the bar colour and bold text. Use `Segmented` instead when exactly one of a few options must be chosen.
- **`Menu`:** a menu button (WAI-ARIA menu button pattern) and the only dropdown in the app: use it for the secondary actions of a view ("More", "Share and export", "···"), never for the one main action. Props: `label` (the button text, or with `iconOnly` its accessible name), `icon`, `variant` (default `quiet`), `align` (`end` by default), and `items`: actions (`label`, `onSelect`, optional `icon`, `hint`, `disabled`, `danger`), toggles (`kind: 'check'` or `'radio'` with `checked`), and `{ kind: 'separator' }`; `false`/`null` entries are skipped, so conditions can sit inline. A disabled item stays in the list and its `hint` says why. Keyboard: Enter, Space or ArrowDown opens on the first item (ArrowUp on the last), arrows move and wrap, Home/End jump, a letter jumps to the next item starting with it, Escape closes and returns focus to the button, Tab closes. Choosing an item returns focus to the button before the action runs, so a dialog it opens gives focus back there. The panel opens below the button, above it near the bottom of the window, and never past the window's sides.
- **`Badge`:** tones are `neutral`, `info`, `ok`, `warn` and `err`. Every status tone has an icon by default, so the meaning isn't carried by colour alone.

## Rules

- **Colours** come from tokens only. Don't use Tailwind palette classes or hex values in screens.
- **Labels** use sentence case. Night mode doesn't use emir's uppercase labels: emir applies uppercase in code, never in CSS, and DunneLens's UI text isn't localised yet.
- **Sizing** is in rem, so it follows the text-size setting (`--scale`). With a pointer, controls are 2.25rem by default and 1.75rem in dense toolbars, both above WCAG 2.5.8's 24 px. `lib/inputModality.ts` sets `<html data-input="touch">` after a touch or pen input (or at start on a coarse pointer), and controls then grow to 44 px.
- **Selection vs focus:** selection is an accent fill plus a bar; focus is the achromatic ring. They never look alike.
- **Focus** uses the global 3px ring with a 2px offset (drawn inset in rows, rails and segmented options). Don't suppress it.
- **Contrast on:** quiet buttons are underlined, outlines are 2px (`--bw`), and a selection is a solid fill with its own ink (`styles/high-contrast.css`).
