# DunneLens

**A local-first reading app that compresses long books into a provenance-linked "Lens Reading".**
It is not a summarizer. Every sentence in the compressed text links back to the exact source paragraphs it came from.

**[Download DunneLens 1.2.0](https://github.com/aacloudguy/dunnelens/releases/latest)** for macOS, Windows or Linux. What is new: [CHANGELOG.md](./CHANGELOG.md).

DunneLens is an AGPL fork of an earlier project; [NOTICE.md](./NOTICE.md) gives the attribution.

## What it does
- **Two representations.**
  - The **Original Reading** is the imported text, verbatim and never modified.
  - The **Lens Reading** is derived from it: a compression without a fixed length. It leaves out introductions, filler and repetition, and keeps terms, arguments and figures.
- **Provenance.**
  - Each Lens Reading sentence carries attribution badges that jump to its supporting source paragraphs.
  - Sentences with no support are visibly marked.
- **Local-first.**
  - Embeddings (BGE-M3), reranking (BGE reranker v2), OCR and text-to-speech (Kokoro-82M) all run on your machine.
  - The language model can be local (Ollama, LM Studio) or a cloud provider you configure yourself.
- **Input text formats:** PDF (including scanned pages via OCR), EPUB, DOCX, RTF, Markdown, plain text and web pages.

## Using DunneLens
- **Requirements:** macOS 13 or later (Apple silicon or Intel), Windows 11 (x64), or Ubuntu 22.04 and similar Debian-based Linux (x64). On Windows an NVIDIA graphics card makes it faster; without one, and on Linux, it runs on the processor. The Intel Mac version has been tested only under Rosetta on an Apple silicon Mac. About 5 GB of free disk space for the reading models, which are downloaded once on first launch. 8 GB of memory works; 16 GB is comfortable.
- **A language model** writes the Lens Reading: an [OpenRouter](https://openrouter.ai) key, or a model on your own computer through Ollama or LM Studio. Without one you can still import books and read the original text.
- **First steps:** the app opens on a start page that downloads the models and connects the language model. Then choose **Import**, add a book, and open it from the Library.
- **Help:** the app's Help page (sidebar) starts with a step-by-step tutorial. The same material, written for the DunneCorp website, is in [docs/site/dunnelens/](./docs/site/dunnelens/). [docs/FEATURES.md](./docs/FEATURES.md) lists every feature and where it is.

## Installing
| System | File | Note |
| :--- | :--- | :--- |
| macOS, Apple silicon | `DunneLens_1.2.0_aarch64.dmg` | Signed and notarized by Apple |
| macOS, Intel | `DunneLens_1.2.0_x64.dmg` | Signed and notarized; not yet tried on a real Intel Mac |
| Windows 11 | `DunneLens_1.2.0_x64-setup.exe` | Not signed yet, so Windows warns: choose **More info**, **Run anyway** |
| Ubuntu 22.04 and similar | `DunneLens_1.2.0_amd64.deb` | `sudo apt install ./DunneLens_1.2.0_amd64.deb` |

Check a download against `SHA256SUMS` on the release page: `shasum -a 256 <file>` on macOS, `sha256sum <file>` on Linux, `Get-FileHash <file>` in PowerShell.

**Sharing a computer with other programs?** DunneLens can take turns on the processor, memory and graphics card through [DunneTurnstile](https://github.com/aacloudguy/dunneturnstile). It is optional: without it, DunneLens works normally.

## Architecture
DunneLens runs as three processes:

| Process | Stack | Role |
| :--- | :--- | :--- |
| Desktop shell | Tauri v2 (Rust) | Window lifecycle, child-process supervision, port discovery |
| Orchestrator | Node.js 22, Express 5, SQLite (WAL) | API, import queue, synthesis pipeline, LLM routing; the **only** database writer |
| Neural sidecar | Python, FastAPI, PyTorch | Embeddings, reranking, OCR, TTS on `127.0.0.1` |

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the full design.

## Development
Requirements: Node 22.23 (`.nvmrc`), Rust stable, and Python 3.11+.

```bash
npm ci && npm --prefix frontend ci
cp .env.example .env                 # choose an AI provider; never commit .env

# Python sidecar
cd sidecars/python && python3.11 -m venv .venv && .venv/bin/pip install -r requirements/macos.txt && cd -  # cuda.txt / cpu.txt on Windows or Linux

npm run tauri:dev                    # full desktop app
npm start                            # backend only (:3000)
npm --prefix frontend run dev        # frontend only (:5173, proxies /api)

npm test                             # backend suites + corpus gate
npm run typecheck                    # frontend type check

git config core.hooksPath .githooks  # once per clone: gitleaks pre-commit scan
```

> Python requirements are split per platform under `sidecars/python/requirements/` (macOS, CUDA, CPU).

## Security
See [SECURITY.md](./SECURITY.md). Report vulnerabilities privately through GitHub Security Advisories.

## Contributing
See [CONTRIBUTING.md](./CONTRIBUTING.md).

## Licence
[AGPL-3.0-only](./LICENSE). DunneLens is a derived work; [NOTICE.md](./NOTICE.md) gives the attribution and a summary of changes, and [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) lists the packages in the installers.
