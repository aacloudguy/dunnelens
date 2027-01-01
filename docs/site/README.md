# DunneLens website documentation

`dunnelens/` holds DunneLens's pages for the DunneCorp website's docs
(`/docs/dunnelens`). They are written here, beside the code they describe, and copied to the
site when DunneLens is published there. Until then they are not live.

The pages follow the site's standard (DunneCorp repo: `lib/docs.ts`, `tests/docs.test.ts`,
`mdx-components.tsx`):

- one MDX file per page; the path is the route (`overview.mdx` is `/docs/dunnelens`,
  `tutorials/x.mdx` is `/docs/dunnelens/tutorials/x`);
- YAML frontmatter: `title`, `description`, `group`, `order`, `status`
  (`shipped` | `in-progress` | `planned`), `kind` (`guide` | `tutorial`), and for tutorials
  `duration` and `level` (`Beginner` | `Intermediate` | `Advanced`);
- `<Steps>` around numbered steps, `<Callout type="note|tip|warning">`;
- no raw `{`, `}` or `<` in prose (MDX would read them as code); put them in backticks;
- internal links as `/docs/dunnelens/...`, with `#anchors` matching headings;
- none of the site's banned terms. Notably **no iPad or Android**: the tablet and phone reader
  is not released, so these pages leave out "Send to tablet or phone" (owner decision,
  2026-12-06). The in-app Help does cover it.

## Checking

```bash
node scripts/check-site-docs.mjs   # the site's rules, applied here (npm run check:site-docs)
```

It checks frontmatter, links and anchors, MDX-unsafe characters and banned terms. It does not
compile the MDX; the site's own `npm test` and `npm run build` do that after copying.

## Keeping them current

`docs/FEATURES.md` (for people working on DunneLens), the in-app Help
(`frontend/src/content/help.json`) and these pages describe the same features. When a feature
or a label changes, change all three in the same commit.

On 2026-12-31 the steps of the tutorials that need no language model were followed in version 1.2.0,
and every label named in these pages was looked up in the program.

The beginner tutorial (`tutorials/your-first-lens-reading.mdx`) was followed in the app on
2026-12-29 with Project Gutenberg eBook 43 and `gemma4:12b`; its word counts and example facts come
from that run.

## Publishing

Before the pages go live, the things they link to must exist: the GitHub repository must be public
(source, issues, security advisories, releases), and version 1.2.0 must have a release with installers
and checksums.

In the DunneCorp site repository:

1. Copy `docs/site/dunnelens/` to `content/docs/dunnelens/`.
2. Add `"dunnelens"` to `PRODUCT_SLUGS` in `lib/products.ts`, and a product entry. A draft:

   ```ts
   {
     slug: "dunnelens",
     name: "DunneLens",
     summary:
       "A reading app that makes a book shorter without losing what it teaches, with every sentence linked to the paragraph it came from. Open source.",
     description:
       "DunneLens turns a book, paper or article into a Lens Reading: loss-bounded compression, not a summary. The original stays word for word beside it, every sentence has a source link, and your library stays on your computer.",
     license: "open-source",
     status: "shipped",        // confirm
     stage: "1.2",             // confirm
     version: "1.2.0",
     platforms: ["macOS 13+ (Apple silicon and Intel)", "Windows 11 (x64)", "Linux (x64, .deb)"],
     highlights: [
       { title: "Compression, not summary", body: "Leaves out filler and repetition; keeps the terms, argument, evidence and conclusions." },
       { title: "Two levels", body: "The Lens Reading keeps the chapter; the Distilled version gives its main points as short facts, each leading back to its sentence." },
       { title: "Every sentence has a source", body: "Open the original paragraph behind any sentence; unsourced text is marked in words." },
       { title: "Local first", body: "Search, source checking, text recognition and the voice run on your computer. Use a local language model and nothing leaves it." },
       { title: "Make it yours", body: "Edit, quote the original, highlight and annotate, and export as Markdown, PDF or EPUB." },
       { title: "Read aloud", body: "Any chapter, in a natural voice made on your computer." },
     ],
     repoUrl: "https://github.com/aacloudguy/dunnelens",
     unspsc: "",               // choose, and confirm it exists in eMMA's commodity list
   },
   ```
3. Add the installers to `content/releases.json` with `scripts/publish-release.mjs`, so the
   pages' links to `/download` resolve.
4. Run the site's `npm test` (includes `tests/docs.test.ts`), `npm run typecheck` and
   `npm run build`.
