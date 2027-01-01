# Security policy

## Reporting a vulnerability

Please report it privately through GitHub:
**[Open a private security advisory](https://github.com/aacloudguy/dunnelens/security/advisories/new)**.
Do not open a public issue for a security problem.

A good report says:

1. which part is affected (`src-tauri`, `backend`, `sidecars/python`, `frontend`) and which version;
2. how to reproduce it, step by step or with a small proof of concept;
3. what an attacker could do with it.

DunneLens is maintained by very few people, so there is no guaranteed response time. Every report is
read, and you are credited in the release notes unless you prefer otherwise. Please give a
reasonable time for a fix before you publish. Research in good faith on your own computer and your
own data is welcome.

## Supported versions

| Version | Security fixes |
| :--- | :--- |
| 1.2.x (the latest release) | Yes |
| Older, and unreleased builds | No: please update |

## What stays on your computer, and what does not

Your books, the database, the search index, notes and generated speech are stored on your computer.
Search, source checking, text recognition and the voice run there too. DunneLens has no telemetry and
no account.

These things do use the network:

- **The language model, if it is not on this computer.** With OpenRouter or Gemini, or a server
  elsewhere that you set, the text of the passages being compressed is sent to that service. With
  Ollama or LM Studio on your own computer it is not.
- **The model download** on first launch, from Hugging Face.
- **Web search and web pages** you import, from the sites you choose.
- **DunneTurnstile**, only if you connect it: it receives what DunneLens wants to do and how much
  of the computer it needs, never book text.

## How it is protected

- **Local servers.** The backend and the Python sidecar listen only on `127.0.0.1`, on ports chosen
  at each start. Both need a token made anew at each launch, and both check the `Host` header; the
  backend also checks `Origin`.
- **API keys** are kept in the system's keychain. Without one, they are in `settings.json`, readable
  only by you. A key is sent only to the address it was saved for, and is masked in every response
  and log.
- **Models** come from pinned revisions, and their SHA-256 is checked after the download and again
  before loading.
- **Web imports** refuse private, loopback and link-local addresses, also when an IPv6 address
  carries one, and check again after each redirect.
- **Imported files** are limited in size, and web pages and e-books nested unusually deeply are
  refused before they are parsed.
- **The database** has one writer, the backend.
- **Books are not encrypted** by DunneLens. Use full-disk encryption if others can reach your disk.

## Known advisories in dependencies

Checked on 2026-12-31 with `npm audit`, `cargo deny` and `pip-audit`. These remain because no fixed
version is available to us; each was judged not to be reachable, or is limited as described.

| Package | Advisory | Why it remains |
| :--- | :--- | :--- |
| `cheerio` and its parsers (npm) | Slow or failing on very deeply nested HTML | DunneLens refuses HTML nested over 500 levels first (`backend/utils/htmlDepth.js`) |
| `vite`, `esbuild` (npm) | Development server | Used only while developing; not in the installers |
| `sevenz-rust` (Rust) | RUSTSEC-2026-0245, RUSTSEC-2026-0246: a hostile archive can write outside its folder | Used only on Windows, for DunneLens's own archives, after their hash is checked |
| `pillow` (Python) | CVE-2026-137940, `ImageMath` | DunneLens does not use `ImageMath` |
| `transformers` (Python) | CVE-2026-145808, the `serve` command | DunneLens does not run it |

Some Rust packages (`chrono`, `zbus_names`, `zvariant`, `proc-macro-error`) are marked as
unmaintained, without a known vulnerability.
