"""
ONNX Runtime versions of the sidecar's two text models, for machines without
torch (Intel Macs: PyTorch publishes no Intel Mac wheels after 2.2.2; see
docs/INTEL_MAC.md).

They keep the API of ``textmodels.DenseEncoder`` and ``textmodels.PairScorer``
(``encode`` / ``predict``, batched longest first, results in input order) and
compute the same thing:

- ``OnnxDenseEncoder``: BGE-M3's CLS token of the last hidden state,
  L2-normalised (BAAI's own export, ``onnx/`` in the pinned bge-m3 commit).
- ``OnnxPairScorer``: sigmoid of the single reranker logit.

Only numpy, onnxruntime and the tokenizer from ``transformers`` are needed;
nothing here imports torch. ``tools/precision_check.py`` compares them with the
torch models.
"""

from __future__ import annotations

import os
from collections.abc import Sequence
from typing import Any

from textmodels import _length_order


def _session(model_file: str) -> Any:
    import onnxruntime as ort  # type: ignore[import-untyped]

    opts = ort.SessionOptions()
    opts.log_severity_level = 3
    threads = os.environ.get("DUNNELENS_ONNX_THREADS")
    if threads and threads.isdigit():
        opts.intra_op_num_threads = int(threads)
    return ort.InferenceSession(model_file, opts, providers=["CPUExecutionProvider"])


class OnnxDenseEncoder:
    """BGE-M3 dense embeddings from ``<dir>/model.onnx`` (+ ``model.onnx_data``)."""

    def __init__(self, path: str, model_file: str = "model.onnx", max_seq_length: int = 8192):
        from transformers import AutoTokenizer

        self.tokenizer = AutoTokenizer.from_pretrained(path, local_files_only=True)
        self.session = _session(os.path.join(path, model_file))
        self.max_seq_length = max_seq_length
        self.hidden_size = int(self.session.get_outputs()[0].shape[-1])

    def encode(self, texts: Sequence[str], batch_size: int = 16, normalize_embeddings: bool = True):
        import numpy as np

        if isinstance(texts, str):
            texts = [texts]
        texts = list(texts)
        if not texts:
            return np.zeros((0, self.hidden_size), dtype=np.float32)

        order = _length_order([len(t) for t in texts])
        out: list[Any] = [None] * len(texts)
        for start in range(0, len(order), batch_size):
            idx = order[start:start + batch_size]
            batch = self.tokenizer(
                [texts[i] for i in idx],
                padding=True,
                truncation=True,
                max_length=self.max_seq_length,
                return_tensors="np",
            )
            feeds = {"input_ids": batch["input_ids"].astype(np.int64), "attention_mask": batch["attention_mask"].astype(np.int64)}
            tokens = self.session.run(["token_embeddings"], feeds)[0]
            cls = tokens[:, 0].astype(np.float32)
            if normalize_embeddings:
                cls = cls / np.maximum(np.linalg.norm(cls, axis=1, keepdims=True), 1e-12)
            for row, i in enumerate(idx):
                out[i] = cls[row]
        return np.stack(out)


class OnnxPairScorer:
    """Single-label cross-encoder reranker from ``<dir>/onnx/<model_file>``: sigmoid(logit)."""

    def __init__(self, path: str, model_file: str = "model.onnx", max_length: int | None = None):
        from transformers import AutoTokenizer

        self.tokenizer = AutoTokenizer.from_pretrained(path, local_files_only=True)
        self.session = _session(os.path.join(path, "onnx", model_file))
        self.max_length = max_length or self.tokenizer.model_max_length

    def predict(self, pairs: Sequence[tuple[str, str]], batch_size: int = 32):
        import numpy as np

        pairs = list(pairs)
        if not pairs:
            return np.zeros((0,), dtype=np.float32)

        order = _length_order([len(q) + len(p) for q, p in pairs])
        scores = np.zeros((len(pairs),), dtype=np.float32)
        for start in range(0, len(order), batch_size):
            idx = order[start:start + batch_size]
            batch = self.tokenizer(
                [pairs[i][0] for i in idx],
                [pairs[i][1] for i in idx],
                padding=True,
                truncation="longest_first",
                max_length=self.max_length,
                return_tensors="np",
            )
            feeds = {"input_ids": batch["input_ids"].astype(np.int64), "attention_mask": batch["attention_mask"].astype(np.int64)}
            logits = self.session.run(["logits"], feeds)[0].reshape(-1).astype(np.float32)
            probs = 1.0 / (1.0 + np.exp(-logits))
            for row, i in enumerate(idx):
                scores[i] = probs[row]
        return scores
