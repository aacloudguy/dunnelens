"""
Minimal loaders for the sidecar's two text models, built on ``transformers``
directly instead of ``sentence_transformers``.

Why: importing sentence_transformers took ~11 s on an 8 GB M1 even with a warm
cache (about 6 s of it sklearn and scipy, pulled in by similarity helpers the
sidecar never calls). That import sat on the path to the first embedding of
every sidecar start. The sidecar only needs two things, and both are a few
lines on top of transformers:

- ``DenseEncoder`` reproduces BGE-M3's sentence-transformers pipeline
  (``modules.json``: Transformer -> CLS-token pooling -> Normalize).
- ``PairScorer`` reproduces ``CrossEncoder.predict`` for a single-label
  reranker (bge-reranker-v2-m3): the logit passed through a sigmoid.

Both batch inputs by length (longest first) so a batch pads to similar
lengths, as sentence_transformers.encode does, and return results in input
order. ``tests/test_textmodels.py`` checks them against sentence_transformers
when it is installed.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any


def _length_order(lengths: Sequence[int]) -> list[int]:
    """Indices sorted longest first (stable), to keep padding per batch low."""
    return sorted(range(len(lengths)), key=lambda i: -lengths[i])


class DenseEncoder:
    """BGE-M3 dense embeddings: CLS token of the last hidden state, L2-normalised."""

    def __init__(self, path: str, torch_dtype: Any = None, max_seq_length: int = 8192):
        from transformers import AutoModel, AutoTokenizer

        self.tokenizer = AutoTokenizer.from_pretrained(path, local_files_only=True)
        kwargs = {"torch_dtype": torch_dtype} if torch_dtype is not None else {}
        self.model = AutoModel.from_pretrained(path, local_files_only=True, **kwargs)
        self.model.eval()
        self.max_seq_length = max_seq_length

    def to(self, device: str) -> DenseEncoder:
        self.model.to(device)
        return self

    @property
    def device(self):
        return next(self.model.parameters()).device

    def encode(self, texts: Sequence[str], batch_size: int = 16, normalize_embeddings: bool = True):
        import numpy as np
        import torch

        if isinstance(texts, str):
            texts = [texts]
        texts = list(texts)
        if not texts:
            return np.zeros((0, self.model.config.hidden_size), dtype=np.float32)

        order = _length_order([len(t) for t in texts])
        out: list[Any] = [None] * len(texts)
        device = self.device
        with torch.inference_mode():
            for start in range(0, len(order), batch_size):
                idx = order[start:start + batch_size]
                batch = self.tokenizer(
                    [texts[i] for i in idx],
                    padding=True,
                    truncation=True,
                    max_length=self.max_seq_length,
                    return_tensors="pt",
                ).to(device)
                cls = self.model(**batch).last_hidden_state[:, 0]
                if normalize_embeddings:
                    cls = torch.nn.functional.normalize(cls, p=2, dim=1)
                vecs = cls.float().cpu().numpy()
                for row, i in enumerate(idx):
                    out[i] = vecs[row]
        return np.stack(out)


class PairScorer:
    """Single-label cross-encoder reranker: sigmoid(logit) per (query, passage) pair."""

    def __init__(self, path: str, torch_dtype: Any = None, max_length: int | None = None):
        from transformers import AutoModelForSequenceClassification, AutoTokenizer

        self.tokenizer = AutoTokenizer.from_pretrained(path, local_files_only=True)
        kwargs = {"torch_dtype": torch_dtype} if torch_dtype is not None else {}
        self.model = AutoModelForSequenceClassification.from_pretrained(path, local_files_only=True, **kwargs)
        self.model.eval()
        if self.model.config.num_labels != 1:
            raise ValueError(f"PairScorer expects a single-label reranker, got num_labels={self.model.config.num_labels}")
        self.max_length = max_length or self.tokenizer.model_max_length

    def to(self, device: str) -> PairScorer:
        self.model.to(device)
        return self

    @property
    def device(self):
        return next(self.model.parameters()).device

    def predict(self, pairs: Sequence[tuple[str, str]], batch_size: int = 32):
        import numpy as np
        import torch

        pairs = list(pairs)
        if not pairs:
            return np.zeros((0,), dtype=np.float32)

        order = _length_order([len(q) + len(p) for q, p in pairs])
        scores = np.zeros((len(pairs),), dtype=np.float32)
        device = self.device
        with torch.inference_mode():
            for start in range(0, len(order), batch_size):
                idx = order[start:start + batch_size]
                batch = self.tokenizer(
                    [pairs[i][0] for i in idx],
                    [pairs[i][1] for i in idx],
                    padding=True,
                    truncation="longest_first",
                    max_length=self.max_length,
                    return_tensors="pt",
                ).to(device)
                logits = self.model(**batch).logits.view(-1)
                probs = torch.sigmoid(logits.float()).cpu().numpy()
                for row, i in enumerate(idx):
                    scores[i] = probs[row]
        return scores
