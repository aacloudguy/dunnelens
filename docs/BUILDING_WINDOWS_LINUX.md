# Building the Windows and Linux releases

The release build is the same script on every platform: `node scripts/build/build.mjs`
(`npm run build:release`). This page covers what Windows and Linux need, what each produces and
how the result was checked. macOS and the Mac App Store are in `docs/APP_STORE.md`.

**First verified 2026-12-02** on a Windows 11 PC with an RTX 3080 Ti (native) and Ubuntu 22.04
in WSL 2 on the same PC, from a clean clone of `main`.

## What ships

**Windows** uses **CUDA torch** (`sidecars/python/requirements/cuda.txt`). Without an NVIDIA GPU the
sidecar falls back to the CPU, slower but working. **Linux** uses **processor-only torch**
(`cpu.txt`): with CUDA the `.deb` was 6.16 GB, and GitHub takes release files up to 2 GB (decision
2026-12-31). To use an NVIDIA card on Linux, build it yourself with `cuda.txt`.

| | Windows | Linux |
|---|---|---|
| Output | `bundle/nsis/DunneLens_<v>_x64-setup.exe` | `bundle/deb/DunneLens_<v>_amd64.deb` |
| Size | 1.69 GB (sidecar.7z 1.69 GB, node.7z 20 MB, backend.7z 8 MB) | 681 MB (6.16 GB with CUDA) |
| Sidecar (PyInstaller onedir) | 4.5 GB | 1.4 GB (8.0 GB with CUDA) |
| Build time (16-core PC) | ~16 min (sidecar ~6, bundle ~9) | bundle stage ~5 min (sidecar not timed) |

**Linux is a `.deb` only.** An AppImage failed: linuxdeploy scans every ELF in the AppDir,
including the sidecar's wheel-vendored libraries (renamed copies such as
`libXau-00ec42fe.so`), and cannot resolve them; with CUDA the AppDir was also 11 GB, which an AppImage mounts
on every launch. An AppImage would need the sidecar packed as an archive and unpacked on first
run, as on Windows. An `.rpm` has not been tried.

**What the `.deb` says while it installs:** `src-tauri/linux/preinst` (unpacking can take a minute or more) and
`src-tauri/linux/postinst` (installed; what apt's last line means). apt ends with "Download is
performed unsandboxed as root … couldn't be accessed by user '_apt' … Permission denied" when the
file is in a private home folder, the default on Ubuntu and Mint. The text is apt's own, so the
package explains it just before. apt hides that line when its output is not a terminal: test with
`script`. After a build, `dpkg-deb -I <file>.deb` must list `preinst` and `postinst`.

## Stages, and signing on macOS

`npm run build:release` runs `scripts/build/build.mjs`. Run it with the Node from `.nvmrc`; on Windows it also needs 7-Zip. Its stages can be run on their own with `--only` or left out with `--skip`:

| Stage | What it does |
|-------|--------------|
| `sidecar` | PyInstaller onedir from `sidecars/python/sidecar.spec` into `dist-sidecar/` (install `requirements/build.txt` into the venv first) |
| `backend` | `backend/` without tests, plus `npm ci --omit=dev`, into `build/staging/backend` |
| `notebook` | the DunneNote exporter (Rust), and `LICENSE`, `NOTICE.md` and `THIRD_PARTY_NOTICES.txt` (`scripts/build/notices.mjs`), into `build/staging/backend` |
| `node` | copies the running Node binary (which must match `.nvmrc`) into `build/staging/node` |
| `verify` | the staged `node` must load the staged `better-sqlite3` (catches native ABI mismatches) |
| `sign` | macOS only: codesigns every Mach-O file with the hardened runtime and `src-tauri/entitlements.plist` (`APPLE_SIGNING_IDENTITY`, default ad-hoc) |
| `bundle` | `tauri build --config build/staging/tauri.resources.json`. The resources are added at build time and never listed in the repo config. On macOS Tauri builds only the `.app`. The script then copies the sidecar in with `ditto`, because Tauri's resource copy would flatten the PyInstaller symlinks (+500 MB). It then signs and seals the bundle, runs `codesign --verify --deep --strict` and builds the DMG with `hdiutil`. On Windows it first packs `sidecar.7z`, `node.7z` and `backend.7z` (NSIS cannot make an installer over 2 GB) |

**Signing and notarization (macOS):** by default everything is signed ad-hoc, which is enough to run on the build machine. For distribution:

1. Once per machine, store notary credentials in the Keychain (it asks for an app-specific password from appleid.apple.com):
   `xcrun notarytool store-credentials dunnelens-notary --apple-id <apple-id> --team-id <TEAMID>`
2. Build with
   `APPLE_SIGNING_IDENTITY="Developer ID Application: <Name> (<TEAMID>)" APPLE_NOTARY_PROFILE=dunnelens-notary npm run build:release`

The script signs with a secure timestamp, notarizes and staples the `.app`, then the DMG, and prints Gatekeeper's verdict. It checks the settings before building and fails at once if they are incomplete. `APPLE_ID` + `APPLE_TEAM_ID` + `APPLE_PASSWORD` work in place of the profile. On the first signed build macOS asks whether `codesign` may use the Developer ID key; choose "Always Allow".

Inside the bundle's resource folder are `sidecar/dunnelens-sidecar`, `node/node` and
`backend/server.js`; on Windows, the three `.7z` archives.

## Requirements

- **Node 22.23** (`.nvmrc`; the node stage refuses another version). On Windows, Node 22.13
  crashed (`0xC0000005`, no output) loading better-sqlite3 13's prebuilt addon.
- **Rust** stable via rustup; the DunneNote exporter pins its own toolchain
  (`tools/dunnenote-export/rust-toolchain.toml`), which rustup installs on first build.
- **Python 3.11 or 3.12** venv in `sidecars/python/.venv` with `requirements/cuda.txt` (Windows)
  or `requirements/cpu.txt` (Linux), and `requirements/build.txt` (PyInstaller).
- **Windows:** Visual Studio 2022 (C++ build tools) and **7-Zip** (`C:\Program Files\7-Zip`, or
  set `SEVEN_ZIP`).
- **Linux (Ubuntu 22.04):** `build-essential pkg-config libssl-dev libxdo-dev
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev`, and `python3.11 python3.11-venv
  python3.11-dev` (deadsnakes PPA on 22.04). Build from the Linux file system (`~/…`), not a
  `/mnt/c` path, which is slow.
- **Windows PowerShell 5.1:** do not script native commands under
  `$ErrorActionPreference = 'Stop'`; it turns any stderr line (an npm warning) into a fatal error.
  Check `$LASTEXITCODE` instead.

`TAURI_VERBOSE=1` passes `--verbose` to `tauri build`, which shows the bundlers' own output
(makensis, linuxdeploy); without it a bundler failure is a single line.

## Checking a build

1. The build's own `verify` stage: the staged Node loads better-sqlite3, the pruned pdfjs extracts
   a PDF the stage writes itself, the DunneNote exporter runs.
2. **The packaged sidecar runs the models:**
   `python3 scripts/build/smoke-sidecar.py <dist-sidecar/dunnelens-sidecar/dunnelens-sidecar[.exe]> <model dir>`
   starts it, then embeds, reranks and speaks once. On 2026-12-02 both answered all three on
   CUDA (BGE-M3, reranker and Kokoro loaded on the GPU).
3. **fp16 on CUDA** (the default there): `sidecars/python/tools/precision_check.py --candidate fp16
   --device cuda …`; the result is recorded in `sidecars/python/common.py` next to
   `MPS_FP16_VERIFIED`.

Not yet checked: installing and running the full app (installer, first launch, model download)
on a Windows desktop and on a Linux desktop; the shell itself compiled and bundled on both.

## Sharing the build PC

A build uses many cores for several minutes, and the smoke test and precision check use the
graphics card. If other programs use the same PC, [DunneTurnstile](https://github.com/aacloudguy/dunneturnstile)
can give each its turn: `dunneturnstile run --key dunnelens --work "release build" --minutes 30 --cpu 8 --ram 8 -- npm run build:release`.
It is optional; the build does not need it.
