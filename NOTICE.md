# NOTICE

DunneLens is a modified version of **Omnitome** v1.1.2:
- Original author: ayumu-ml
- Upstream repository: https://github.com/ayumu-ml/Omnitome
- Licence: GNU Affero General Public License v3.0 only (AGPL-3.0-only)

DunneLens is distributed under the same licence; see [LICENSE](./LICENSE). As AGPL-3.0 §5 and §13 require, the complete corresponding source of DunneLens is available at https://github.com/aacloudguy/dunnelens.

## Changes from upstream
DunneLens was changed from 2026-11-26 onwards; version 1.2.0, of 2026-12-31, is its first public release. This repository starts at that release. [CHANGELOG.md](./CHANGELOG.md) lists what each version changed. Up to 1.2.0 the changes include:
- **Renaming:** "Omnitome" and its derived term "Omni" became DunneLens and "Lens"; the earlier upstream name "Smart Reader" was replaced as well.
- **Personal data removed:** the upstream author's local paths, contact details and development transcripts. One test fixture was replaced with synthetic text.
- **Branded media removed:** demo videos, tour GIFs, the upstream's self-describing sample books and the sample PDFs that carried the upstream imprint.
- **New app icon:** the upstream logo was replaced with an original DunneLens icon (`assets/app-icon.svg`).
- **Privacy tooling:** log redaction for keys, tokens, emails and home-directory paths; gitleaks secret scanning.
- **Security, platforms and interface:** a local API that needs a token, keys in the system keychain, checked model downloads; builds for macOS, Windows and Linux with a reader for tablets and phones; a new user interface.
- **The Lens Reading and importing (December 2026):** no word limit; checks for left-out terms, figures, lists and names; links from sentence to sentence; editing, highlights and notes; a Distilled version; Compare; new PDF and EPUB import; exports to Markdown, PDF, EPUB and DunneNote.
- **Documents removed:** upstream design reports, benchmarks and wiki pages that no longer described the program.
- **New themes:** the upstream themes were replaced by Day, Night and Sepia based on the emir design system. Bundled fonts (Manrope, Montserrat, Literata) are under the SIL Open Font License 1.1; see `frontend/src/assets/fonts/OFL-*.txt` and the `@fontsource-variable/literata` package.

Packages by others that ship in the installers are listed in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

This notice keeps the upstream name only to meet the licence's attribution requirements. It does not imply that the upstream author endorses DunneLens.
