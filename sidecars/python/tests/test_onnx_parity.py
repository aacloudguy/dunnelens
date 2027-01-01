"""ONNX Runtime vs torch parity for the three models (Intel Mac engine; docs/INTEL_MAC.md).

Needs both model sets and torch, so it is skipped unless
``DUNNELENS_PARITY_MODEL_DIR`` points at a model root holding both layouts:

    sentence_transformers/models--BAAI--bge-m3            torch BGE-M3
    sentence_transformers/models--BAAI--bge-reranker-v2-m3
    kokoro/                                                torch Kokoro + voices/*.pt
    onnx/models--BAAI--bge-m3/onnx/                        backend/config/models.json, engine "onnx"
    onnx/models--onnx-community--bge-reranker-v2-m3-ONNX/
    onnx/models--onnx-community--Kokoro-82M-v1.0-ONNX/

Each test runs one engine, keeps its outputs, frees it and only then loads the
other, so an 8 GB Mac never holds both copies of a 2.3 GB model.

Thresholds (CPU, fp32 on both sides; measured 2026-12-03 on an M1):
- BGE-M3: cosine >= 0.9999 per text (measured 1.0), same top-1 retrieval.
- Reranker: max score difference < 1e-3 (measured ~1e-5), same order.
- Kokoro: the vocoder adds random phase and noise, so two torch runs differ
  too. Sample counts must be equal (the duration predictor is deterministic),
  loudness within 10 % after OUTPUT_GAIN, and the log-spectral envelope must
  correlate >= 0.99 (torch vs torch ~0.999, torch vs ONNX ~0.998).
"""
import gc
import os
import sys

import numpy as np
import pytest

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

ROOT = os.environ.get("DUNNELENS_PARITY_MODEL_DIR", "")

EMBED_TORCH = os.path.join(ROOT, "sentence_transformers", "models--BAAI--bge-m3")
EMBED_ONNX = os.path.join(ROOT, "onnx", "models--BAAI--bge-m3", "onnx")
RERANK_TORCH = os.path.join(ROOT, "sentence_transformers", "models--BAAI--bge-reranker-v2-m3")
RERANK_ONNX = os.path.join(ROOT, "onnx", "models--onnx-community--bge-reranker-v2-m3-ONNX")
KOKORO_TORCH = os.path.join(ROOT, "kokoro")
KOKORO_ONNX = os.path.join(ROOT, "onnx", "models--onnx-community--Kokoro-82M-v1.0-ONNX")


def _need(*paths):
    if not ROOT:
        pytest.skip("DUNNELENS_PARITY_MODEL_DIR is not set")
    missing = [p for p in paths if not os.path.exists(p)]
    if missing:
        pytest.skip(f"models not present: {missing[0]}")
    pytest.importorskip("torch")
    pytest.importorskip("onnxruntime")


def _free(*objs):
    del objs
    gc.collect()


PASSAGES = [
    "Every sentence in a Lens Reading links back to the source paragraph it came from.",
    "The cat slept on the warm windowsill all afternoon.",
    "Interest rates rose sharply after the central bank's announcement.",
    "Les Misérables raconte la vie de Jean Valjean après le bagne.",
    "量子コンピュータは重ね合わせの原理を利用して計算を行う。",
    "Photosynthesis converts light energy into chemical energy stored in glucose.",
    "The derived text must never be presented as if it were the source text. " * 20,
    "A short one.",
]
QUERIES = [
    "Where does each sentence of the reading come from?",
    "Which animal was sleeping in the sun?",
    "What happened to borrowing costs?",
    "Qui est le personnage principal des Misérables ?",
]


def test_embed_parity():
    _need(EMBED_TORCH, EMBED_ONNX)
    from textmodels import DenseEncoder

    model = DenseEncoder(EMBED_TORCH, max_seq_length=2048)
    t_docs = model.encode(PASSAGES, batch_size=4)
    t_q = model.encode(QUERIES, batch_size=4)
    _free(model)

    from onnxmodels import OnnxDenseEncoder

    model = OnnxDenseEncoder(EMBED_ONNX, max_seq_length=2048)
    o_docs = model.encode(PASSAGES, batch_size=4)
    o_q = model.encode(QUERIES, batch_size=4)
    _free(model)

    assert o_docs.shape == t_docs.shape == (len(PASSAGES), 1024)
    cos = np.sum(t_docs * o_docs, axis=1)
    assert cos.min() >= 0.9999, f"embedding cosine {cos.min():.6f}"
    assert np.allclose(np.linalg.norm(o_docs, axis=1), 1.0, atol=1e-4)
    # Same nearest passage for every query, against either engine's library.
    t_top = np.argmax(t_q @ t_docs.T, axis=1)
    assert (np.argmax(o_q @ o_docs.T, axis=1) == t_top).all()
    assert (np.argmax(o_q @ t_docs.T, axis=1) == t_top).all()


def test_rerank_parity():
    _need(RERANK_TORCH, os.path.join(RERANK_ONNX, "onnx", "model.onnx"))
    pairs = [(q, p) for q in QUERIES for p in PASSAGES]
    from textmodels import PairScorer

    model = PairScorer(RERANK_TORCH)
    t = np.asarray(model.predict(pairs, batch_size=8), dtype=np.float32)
    _free(model)

    from onnxmodels import OnnxPairScorer

    model = OnnxPairScorer(RERANK_ONNX)
    o = np.asarray(model.predict(pairs, batch_size=8), dtype=np.float32)
    _free(model)

    assert o.shape == t.shape == (len(pairs),)
    assert np.abs(o - t).max() < 1e-3, f"max score diff {np.abs(o - t).max():.6f}"
    n = len(PASSAGES)
    for i in range(len(QUERIES)):
        ts, os_ = t[i * n:(i + 1) * n], o[i * n:(i + 1) * n]
        assert np.argmax(os_) == np.argmax(ts)
        assert (np.argsort(-os_) == np.argsort(-ts)).all()


def _log_bands(a, n=1024, hop=256, bands=64):
    w = np.hanning(n)
    frames = np.stack([a[i:i + n] * w for i in range(0, len(a) - n, hop)])
    spec = np.abs(np.fft.rfft(frames, axis=1))
    edges = np.unique(np.geomspace(1, spec.shape[1], bands + 1).astype(int))
    return np.log(np.stack([spec[:, edges[i]:edges[i + 1]].mean(1) for i in range(len(edges) - 1)], 1) + 1e-5)


TTS_TEXTS = [
    "Every sentence in a Lens Reading links back to the paragraph it came from.",
    "Why? Because loss-bounded compression is not summarization!",
]


def test_kokoro_parity():
    _need(os.path.join(KOKORO_TORCH, "kokoro-v1_0.pth"), os.path.join(KOKORO_ONNX, "onnx", "model.onnx"))
    pytest.importorskip("kokoro")
    import torch
    from kokoro import KModel

    from tts.kokoro_onnx import OnnxKokoro, chunk_tokens
    from tts.synthesize import VOICE_WHITELIST

    onnx_tts = OnnxKokoro(KOKORO_ONNX, VOICE_WHITELIST)
    jobs = []
    for text in TTS_TEXTS:
        _, tokens = onnx_tts.g2p(text)
        chunks = list(chunk_tokens(tokens))
        assert len(chunks) == 1
        jobs += [(chunks[0][1], v, speed) for v in VOICE_WHITELIST for speed in (1.0, 1.3)]
    o_audio = [onnx_tts.infer(ps, v, s) for ps, v, s in jobs]
    _free(onnx_tts)

    km = KModel(repo_id="hexgrad/Kokoro-82M", config=os.path.join(KOKORO_TORCH, "config.json"),
                model=os.path.join(KOKORO_TORCH, "kokoro-v1_0.pth")).eval()
    packs = {v: torch.load(os.path.join(KOKORO_TORCH, "voices", f"{v}.pt"), weights_only=True) for v in VOICE_WHITELIST}
    with torch.no_grad():
        t_audio = [km(ps, packs[v][len(ps) - 1], s).numpy() for ps, v, s in jobs]
    _free(km, packs)

    for (ps, v, s), t, o in zip(jobs, t_audio, o_audio, strict=True):
        label = f"{v} speed {s} '{ps[:20]}'"
        assert len(o) == len(t), f"{label}: {len(o)} vs {len(t)} samples"
        gain = float(np.sqrt(np.mean(o ** 2)) / np.sqrt(np.mean(t ** 2)))
        assert 0.9 <= gain <= 1.1, f"{label}: loudness ratio {gain:.3f}"
        corr = float(np.corrcoef(_log_bands(t).ravel(), _log_bands(o).ravel())[0, 1])
        assert corr >= 0.99, f"{label}: spectral correlation {corr:.4f}"
