"""
Kokoro-82M on ONNX Runtime, for machines without torch (Intel Macs; see
docs/INTEL_MAC.md). Model: onnx-community/Kokoro-82M-v1.0-ONNX, fp32, pinned in
backend/config/models.json (``kokoro-onnx``).

``OnnxKokoro`` is called like kokoro's ``KPipeline`` (``engine(text, voice=,
speed=)`` yields ``(graphemes, phonemes, audio)``), so ``synthesize.py`` uses
either one the same way. It does what KPipeline does for American English
(lang_code 'a', the only one the app uses), without importing torch:

1. misaki G2P (``en.G2P``, eSpeak fallback for unknown words when available)
   turns the text into tokens with phonemes;
2. tokens are cut into chunks of at most 510 phonemes, preferring a sentence
   end, then ``:;``, then ``,—`` (KPipeline.en_tokenize / waterfall_last,
   kokoro 0.9.4, Apache-2.0);
3. each chunk's phonemes map to ids through the model's ``tokenizer.json``
   vocabulary, wrapped in the pad id 0;
4. the voice style is row ``len(phonemes) - 1`` of the voice pack
   (``voices/<name>.bin``: float32, 510 x 1 x 256);
5. ``model.onnx`` takes ``input_ids``, ``style`` and ``speed`` and returns a
   24 kHz float waveform, scaled by OUTPUT_GAIN to the torch model's level.
"""

from __future__ import annotations

import json
import os
from collections.abc import Iterator
from typing import Any

MAX_PHONEMES = 510
# The ONNX export's waveform is the torch model's times a constant: RMS ratio
# 1.39-1.44, median 1.43, over 4 voices x 3 texts x 3 speeds (2026-12-03), with
# identical durations and spectral shape (tests/test_onnx_parity.py). Scaling by
# 1/1.43 plays Intel Macs at the same level as every other platform and keeps
# the same headroom before the int16 clip in synthesize.py.
OUTPUT_GAIN = 1 / 1.43
_WATERFALL = ("!.?…", ":;", ",—")
_BUMPS = (")", "”")


def _tokens_to_ps(tokens: list[Any]) -> str:
    return "".join((t.phonemes or "") + (" " if t.whitespace else "") for t in tokens).strip()


def _tokens_to_text(tokens: list[Any]) -> str:
    return "".join(t.text + t.whitespace for t in tokens).strip()


def _waterfall_last(tokens: list[Any], next_count: int) -> int:
    """Where to cut ``tokens`` so the rest fits: after the last strong punctuation that works."""
    for marks in _WATERFALL:
        z = next((i for i, t in reversed(list(enumerate(tokens))) if t.phonemes in set(marks)), None)
        if z is None:
            continue
        z += 1
        if z < len(tokens) and tokens[z].phonemes in _BUMPS:
            z += 1
        if next_count - len(_tokens_to_ps(tokens[:z])) <= MAX_PHONEMES:
            return z
    return len(tokens)


def chunk_tokens(tokens: list[Any]) -> Iterator[tuple[str, str]]:
    """Yields ``(text, phonemes)`` chunks of at most MAX_PHONEMES phonemes."""
    tks: list[Any] = []
    pcount = 0
    for t in tokens:
        t.phonemes = "" if t.phonemes is None else t.phonemes
        next_ps = t.phonemes + (" " if t.whitespace else "")
        next_pcount = pcount + len(next_ps.rstrip())
        if next_pcount > MAX_PHONEMES and tks:
            z = _waterfall_last(tks, next_pcount)
            yield _tokens_to_text(tks[:z]), _tokens_to_ps(tks[:z])
            tks = tks[z:]
            pcount = len(_tokens_to_ps(tks))
            if not tks:
                next_ps = next_ps.lstrip()
        tks.append(t)
        pcount += len(next_ps)
    if tks:
        yield _tokens_to_text(tks), _tokens_to_ps(tks)


def phoneme_ids(phonemes: str, vocab: dict[str, int]) -> list[int]:
    """Phonemes to model ids; unknown symbols are dropped (as KModel does); pad 0 on both ends."""
    return [0, *(vocab[p] for p in phonemes if p in vocab), 0]


def load_vocab(tokenizer_json: str) -> dict[str, int]:
    with open(tokenizer_json, encoding="utf-8") as f:
        vocab = json.load(f)["model"]["vocab"]
    return {str(k): int(v) for k, v in vocab.items()}


def load_voice_pack(path: str):
    import numpy as np

    pack = np.fromfile(path, dtype=np.float32)
    if pack.size % 256 != 0:
        raise ValueError(f"Kokoro voice pack {os.path.basename(path)} has {pack.size} floats, not a multiple of 256")
    return pack.reshape(-1, 1, 256)


def _make_g2p():
    from misaki import en  # type: ignore[import-untyped]

    from tts.espeak_path import prepare_espeak

    prepare_espeak()
    try:
        from misaki import espeak  # type: ignore[import-untyped]

        fallback = espeak.EspeakFallback(british=False)
    except Exception as e:  # optional, as in KPipeline
        print(f"[TTS] eSpeak fallback not available ({e}); unknown words are skipped")
        fallback = None
    return en.G2P(trf=False, british=False, fallback=fallback, unk="")


class OnnxKokoro:
    """Kokoro TTS from ``<root>/onnx/model.onnx``, ``<root>/tokenizer.json`` and ``<root>/voices/*.bin``."""

    def __init__(self, root: str, voices: list[str]):
        from onnxmodels import _session

        self.vocab = load_vocab(os.path.join(root, "tokenizer.json"))
        self.session = _session(os.path.join(root, "onnx", "model.onnx"))
        self.voices = {v: load_voice_pack(os.path.join(root, "voices", f"{v}.bin")) for v in voices}
        self.g2p = _make_g2p()

    def infer(self, phonemes: str, voice: str, speed: float):
        import numpy as np

        pack = self.voices[voice]
        ids = phoneme_ids(phonemes, self.vocab)
        style = pack[min(len(phonemes), len(pack)) - 1]  # (1, 256)
        feeds = {
            "input_ids": np.asarray([ids], dtype=np.int64),
            "style": np.asarray(style, dtype=np.float32),
            "speed": np.asarray([speed], dtype=np.float32),
        }
        return self.session.run(None, feeds)[0].reshape(-1) * OUTPUT_GAIN

    def __call__(self, text: str, voice: str = "af_heart", speed: float = 1.0) -> Iterator[tuple[str, str, Any]]:
        if voice not in self.voices:
            raise KeyError(f"Kokoro voice '{voice}' is not loaded")
        _, tokens = self.g2p(text)
        for gs, ps in chunk_tokens(tokens):
            if not ps:
                continue
            ps = ps[:MAX_PHONEMES]
            yield gs, ps, self.infer(ps, voice, speed)
