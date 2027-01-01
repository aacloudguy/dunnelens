# Contributing to DunneLens

Bug reports, questions and pull requests are welcome.

## Reporting a bug

Open a [GitHub issue](https://github.com/aacloudguy/dunnelens/issues) with the DunneLens version, your
system, what you did, and the exact text of any message. For a poor Lens Reading, name the language
model. Do not attach books you may not share, and look through logs before you post them.

Security problems go to a [private advisory](https://github.com/aacloudguy/dunnelens/security/advisories/new)
instead: see [SECURITY.md](./SECURITY.md).

## Setting up

The [README](./README.md#development) has the commands. You need Node 22.23, Rust stable and Python
3.11 or 3.12. Once per clone, run `git config core.hooksPath .githooks`: the hook looks for secrets
with [gitleaks](https://github.com/gitleaks/gitleaks) before each commit.

`npm test` and `npm start` use the repository's own `storage/` folder, never the library of an
installed DunneLens. To run one test file, set `DB_PATH` to a throwaway file:

```bash
DB_PATH=storage/test-data.db node backend/tests/f63_settings_service_test.js
```

## Before you open a pull request

```bash
npm run test:fast      # about 30 seconds, no models or network
npm test               # everything; needs the reading models and the Python sidecar
npm run typecheck
```

Changes to `src-tauri/` also need `cargo test --manifest-path src-tauri/Cargo.toml`, and changes to
`sidecars/python/` need `pytest`, `mypy .` and `ruff check .` there. There is no GitHub CI, so please
say in the pull request what you ran.

## Rules that matter here

- **The original text is never changed**, and derived text is never shown as if it were the original.
- **Compression, not summary.** What a chapter teaches stays: terms, lists, names, figures, reasons.
  There is no word limit, and none may be added.
- **Features and labels are documented in three places**, changed together: the in-app Help
  (`frontend/src/content/help.json`), `docs/FEATURES.md` and `docs/site/dunnelens/`.
- **No secrets or personal details** in code, tests, fixtures or logs. Use keys such as `sk-test-0000`.
- **Models are pinned** in `backend/config/models.json` with their hashes.

[CLAUDE.md](./CLAUDE.md) describes the code in more detail. It is written for coding agents and is
just as useful to people.

## Licence

DunneLens is [AGPL-3.0-only](./LICENSE). By contributing you agree that your contribution is published
under that licence.
