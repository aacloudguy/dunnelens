# DunneLens on Intel Macs

DunneLens runs on Intel Macs (macOS 13 or later) with the same three models as
everywhere else. They run on a different engine, ONNX Runtime, because PyTorch
publishes no Intel Mac wheels after 2.2.2. This page covers how the
engine is chosen, what is different, how parity with torch is checked, and how
the Intel build is made from an Apple silicon Mac.

## The engine

`sidecars/python/common.py` `engine()` returns:

- `onnx` when torch is not installed (checked with `importlib.util.find_spec`,
  without importing it), or when `DUNNELENS_ENGINE=onnx`;
- `torch` otherwise. `DUNNELENS_ENGINE=torch` without torch installed prints a
  warning and uses `onnx`.

Under `onnx` everything runs on the CPU in fp32:

| Model | torch (other platforms) | onnx (Intel Macs) |
|---|---|---|
| BGE-M3 embeddings | `textmodels.DenseEncoder` | `onnxmodels.OnnxDenseEncoder`: BAAI's own export (`onnx/` in the pinned bge-m3 commit) |
| BGE reranker v2 m3 | `textmodels.PairScorer` | `onnxmodels.OnnxPairScorer`: `onnx-community/bge-reranker-v2-m3-ONNX`, fp32 (the int8 file is not pinned) |
| Kokoro-82M TTS | kokoro `KPipeline` | `tts/kokoro_onnx.py` `OnnxKokoro`: `onnx-community/Kokoro-82M-v1.0-ONNX`, fp32, misaki G2P without kokoro |

`DUNNELENS_ONNX_THREADS` caps ONNX Runtime's intra-op threads (default: all
cores).

OCR on Intel Macs is Apple Vision, as on every Mac. RapidOCR is not installed.

## Models

`backend/config/models.json` tags each entry `"engine": "torch"` or
`"engine": "onnx"`. Untagged entries are used by both. `resourceManager.js`
`activeEngine()` is `onnx` on darwin x64, or when `DUNNELENS_ENGINE=onnx`, and
only that engine's entries are listed and downloaded. The ONNX files live
under `<models>/onnx/<repo folder>/`, and `security/integrity.py` verifies
them before loading, as with every model: pinned commit, per-file SHA-256, no
unpinned extra files.

## Kokoro on ONNX

`OnnxKokoro` does what `KPipeline` does for American English (lang code `a`,
the only one the app uses), and is called the same way, so `tts/synthesize.py`
treats both alike:

1. misaki `en.G2P(trf=False)`, with the eSpeak NG fallback for unknown words;
2. tokens cut into chunks of at most 510 phonemes, preferring a sentence end,
   then `:;`, then `,—` (KPipeline's waterfall);
3. phonemes to ids through the model's `tokenizer.json`, padded with 0;
4. voice style = row `len(phonemes) - 1` of `voices/<name>.bin` (510 × 1 × 256 float32);
5. `model.onnx(input_ids, style, speed)` gives 24 kHz audio.

**Output gain.** The ONNX export's waveform is the torch model's multiplied by
a constant: RMS ratio 1.39–1.44, median 1.43, over 4 voices × 3 texts × 3
speeds. Duration and spectral shape are identical. `OUTPUT_GAIN = 1/1.43`
brings Intel Macs to the same loudness and the same headroom before the int16
clip.

**eSpeak data path.** libespeak-ng copies its data path into a 160-byte
buffer. A longer path is cut off, the library finds no data and calls
`exit()`, which kills the sidecar. In an app bundle that path is
`<install folder>/DunneLens.app/Contents/Resources/sidecar/_internal/espeakng_loader/espeak-ng-data`,
so it can happen when the app sits in a long folder. It affects both engines.
`tts/espeak_path.py` `prepare_espeak()` runs before the G2P is built:

- If the path is longer than 140 bytes, it copies the English data (about
  1.5 MB) to a short temp folder, reused by later launches, and points phonemizer at it.
- If even that path is too long, it turns the fallback off. Unknown words are
  then skipped, as they are when eSpeak is missing, and the sidecar keeps
  running.

`tests/test_espeak_path.py` reproduces the crash in a subprocess and checks
the fix.

## Requirements

`sidecars/python/requirements/intel-mac.txt`: `base.txt` plus

- `onnxruntime==1.23.2`, the last release with macOS x86_64 wheels. Its wheels
  are `macosx_13_0`, which is the app's minimum.
- misaki and its English dependencies, listed one by one. Not `misaki[en]`:
  that extra pulls in spacy-curated-transformers and with it torch.
- `espeakng-loader` and `phonemizer-fork` for the eSpeak fallback.
- `cryptography==48.0.1`. 49.0.0 and later ship macOS wheels for arm64 only,
  and pip installs one of them into an x86_64 venv anyway. PyInstaller then
  fails with `IncompatibleBinaryArchError`.
- pyobjc for Apple Vision.

The torch platform files (`macos.txt`, `cpu.txt`, `cuda.txt`) add kokoro,
RapidOCR and onnxruntime 1.32.0.

## Parity with torch

Two checks, both needing the torch and the ONNX model files:

- `sidecars/python/tests/test_onnx_parity.py` (pytest, skipped unless
  `DUNNELENS_PARITY_MODEL_DIR` is set). Thresholds:
  - BGE-M3: cosine ≥ 0.9999 and the same top-1 passage.
  - Reranker: score difference < 1e-3 and the same order.
  - Kokoro: equal sample counts, loudness within 10 % after `OUTPUT_GAIN`, and
    log-spectral correlation ≥ 0.99. The vocoder adds random phase, so two torch
    runs also differ sample by sample.

  The root must hold both layouts, `sentence_transformers/…`, `kokoro/` and
  `onnx/…`. Symlinks make one from the usual folders:

  ```bash
  R=$(mktemp -d)
  ln -s "$DUNNELENS_MODEL_DIR/sentence_transformers" "$DUNNELENS_MODEL_DIR/kokoro" "$R/"
  ln -s "<folder with the onnx/ models>" "$R/onnx"
  DUNNELENS_PARITY_MODEL_DIR=$R .venv/bin/python -m pytest -q tests/test_onnx_parity.py
  ```
  Measured on an M1 on 2026-12-03: all three pass in about 4 minutes. Only one
  engine's copy of a model is in memory at a time.
- `sidecars/python/tools/precision_check.py --candidate onnx --onnx-embed DIR
  --onnx-reranker DIR`: retrieval and reranking agreement over the sample
  books, with a JSON report.

## Building the Intel app on an Apple silicon Mac

```bash
X=/path/to/x64-tools   # on a disk with room: the venv and caches take ~3 GB
DUNNELENS_NODE_X64=$X/node-v22.23.3-darwin-x64/bin/node \
DUNNELENS_SIDECAR_VENV=$X/venv \
node scripts/build/build.mjs --arch x64
```

One-time setup:

- Rosetta 2 (`softwareupdate --install-rosetta`).
- Rust target, for the app's toolchain and for the notebook exporter's pinned
  one: `rustup target add x86_64-apple-darwin` and
  `rustup target add x86_64-apple-darwin --toolchain 1.95.0`.
- **x86_64 Node** of the `.nvmrc` version: the `darwin-x64` tarball from
  nodejs.org, checked against `SHASUMS256.txt`. It ships in the app, runs
  `npm ci` (so native addons such as better-sqlite3 are x64), and runs the
  verify checks under Rosetta.
- **x86_64 venv**: a python.org 3.11 or 3.12 universal installer, run as x86_64:
  ```bash
  arch -x86_64 /Library/Frameworks/Python.framework/Versions/3.12/bin/python3.12 -m venv $X/venv
  arch -x86_64 $X/venv/bin/python -m pip install -r sidecars/python/requirements/intel-mac.txt -r sidecars/python/requirements/build.txt
  ```
  The venv's `python` is the universal binary, so always run it with
  `arch -x86_64`.

What `--arch x64` does:

- It checks that the venv's Python runs as x86_64 and has no torch.
- It scans every `.so` and `.dylib` in the venv for an x86_64 slice before
  PyInstaller starts, and names any that lack one.
- PyInstaller runs under `arch -x86_64`.
- Rust builds with `--target x86_64-apple-darwin`.
- The verify stage requires every Mach-O file in the staged runtimes and the
  sidecar to contain x86_64.
- The output goes to `dist-sidecar-x64/`, `build-sidecar-x64/` and
  `build/staging-x64/`, so the arm64 build output is left alone.
- It produces `src-tauri/target/x86_64-apple-darwin/release/bundle/macos/DunneLens.app`
  and `…/bundle/dmg/DunneLens_<version>_x64.dmg`.

It is not available with `--mas`. The Mac App Store build stays Apple silicon
only. Signing and notarization use the same env vars as the arm64 build.

A full build takes about 90 minutes on an 8 GB M1, mostly PyInstaller and
Rust under Rosetta. `--only sidecar,verify,sign,bundle` rebuilds only the
sidecar and reuses the rest.

### Smoke test under Rosetta

```bash
R=<app>/Contents/Resources
mkdir -p "$T/models/onnx"   # link or copy the ONNX model folders in here
DUNNELENS_DATA_DIR=$T DUNNELENS_MODEL_DIR=$T/models arch -x86_64 $R/sidecar/dunnelens-sidecar --port 0
curl -s http://127.0.0.1:<port>/v1/tts/status
curl -s -o out.wav -H 'Content-Type: application/json' \
  -d '{"text":"Zyxquor is an unknown word.","voice":"bm_george"}' http://127.0.0.1:<port>/v1/tts/synthesize
```

Speed under Rosetta does not show how a real Intel Mac performs. Loading
BGE-M3 took about 4 minutes from the external disk under Rosetta.
