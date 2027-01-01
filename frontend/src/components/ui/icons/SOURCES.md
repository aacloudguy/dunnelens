# Icon sources

Every interface icon is drawn for DunneLens (AGPL-3.0, like the rest of the app) in `tools/icon/ui/shapes.mjs`, on a 24-unit grid. Search, Settings, Help, Trash and Folder reuse the shapes of the approved DunneNote mock-up. No icon package is used; the names follow Lucide's, which was the reference for subjects only.

- **Modelled icons** (`modelled/<look>/<Name>.svg`): objects, in four looks: `day`, `night`, `day-hc`, `night-hc`. Sepia uses `day`. `icons.css` picks the look from the theme, the contrast setting and the ground behind the icon, so a colour class on one has no effect.
- **Marks** (`glyphs.generated.ts`): arrows, ticks, status signs and player controls, flat and in the text colour.

`modelled/`, `modelled.generated.css` and `glyphs.generated.ts` are generated:

```bash
npm run icons:build    # write the files, and measure every icon
npm run icons:check    # fail if a committed file is not the current render (also in npm test)
node tools/icon/ui/build.mjs --sheet <png>   # the legibility sheet
```

To add an icon, draw it in `shapes.mjs`, run `icons:build`, and add its name to the export list in `index.ts`.
