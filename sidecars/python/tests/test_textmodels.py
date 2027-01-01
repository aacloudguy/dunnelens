"""
textmodels: DenseEncoder and PairScorer (performance pass, 2026-11-30).

Fast tests use tiny stand-ins for the tokenizer and model, to check that
length-sorted batching returns results in input order.

The equivalence test loads the real models and compares them with
sentence_transformers (the code these classes replaced). It loads about 4 GB,
so it only runs with DUNNELENS_MODEL_EQUIV=1 and the models installed.
"""

import os
import sys
import unittest
from typing import ClassVar

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import textmodels


class _Batch(dict):
    def to(self, _device):
        return self


class _Tokenizer:
    """Encodes each text as a single id: its length. Pairs use len(a) + len(b)."""

    def __call__(self, a, b=None, **_kw):
        ids = [len(x) + (len(b[i]) if b is not None else 0) for i, x in enumerate(a)]
        return _Batch(input_ids=torch.tensor(ids, dtype=torch.float32).unsqueeze(1))


class _Out:
    def __init__(self, **kw):
        self.__dict__.update(kw)


class _EncoderModel(torch.nn.Module):
    config = _Out(hidden_size=2)

    def __init__(self):
        super().__init__()
        self.p = torch.nn.Parameter(torch.zeros(1))

    def forward(self, input_ids):
        # The CLS vector is (id, 1), so the encoded value identifies the text.
        hidden = torch.stack([input_ids[:, 0], torch.ones(len(input_ids))], dim=1).unsqueeze(1)
        return _Out(last_hidden_state=hidden)


class _ScorerModel(torch.nn.Module):
    config = _Out(num_labels=1)

    def __init__(self):
        super().__init__()
        self.p = torch.nn.Parameter(torch.zeros(1))

    def forward(self, input_ids):
        return _Out(logits=input_ids / 100.0)


def _encoder():
    enc = textmodels.DenseEncoder.__new__(textmodels.DenseEncoder)
    enc.tokenizer, enc.model, enc.max_seq_length = _Tokenizer(), _EncoderModel(), 8192
    return enc


def _scorer():
    sc = textmodels.PairScorer.__new__(textmodels.PairScorer)
    sc.tokenizer, sc.model, sc.max_length = _Tokenizer(), _ScorerModel(), 8192
    return sc


class TestOrdering(unittest.TestCase):
    TEXTS: ClassVar[list[str]] = ["a", "abcdef", "abc", "abcdefghij", "ab", "abcd"]

    def test_length_order_is_longest_first_and_stable(self):
        self.assertEqual(textmodels._length_order([1, 3, 3, 2]), [1, 2, 3, 0])

    def test_encode_returns_input_order(self):
        vecs = _encoder().encode(self.TEXTS, batch_size=4, normalize_embeddings=False)
        self.assertEqual(vecs.shape, (6, 2))
        self.assertEqual([int(v) for v in vecs[:, 0]], [len(t) for t in self.TEXTS])

    def test_encode_normalises(self):
        vecs = _encoder().encode(self.TEXTS, batch_size=4)
        np.testing.assert_allclose(np.linalg.norm(vecs, axis=1), 1.0, rtol=1e-6)

    def test_encode_empty(self):
        self.assertEqual(_encoder().encode([]).shape, (0, 2))

    def test_predict_returns_input_order_as_sigmoid(self):
        pairs = [("q", t) for t in self.TEXTS]
        scores = _scorer().predict(pairs, batch_size=4)
        expected = 1 / (1 + np.exp(-np.array([(1 + len(t)) / 100.0 for t in self.TEXTS])))
        np.testing.assert_allclose(scores, expected, rtol=1e-6)

    def test_predict_empty(self):
        self.assertEqual(_scorer().predict([]).shape, (0,))


@unittest.skipUnless(os.environ.get("DUNNELENS_MODEL_EQUIV") == "1", "set DUNNELENS_MODEL_EQUIV=1 to load the real models")
class TestEquivalence(unittest.TestCase):
    """Same outputs as sentence_transformers on CPU, fp32."""

    def setUp(self):
        from common import model_dir

        self.root = os.path.join(model_dir(), "sentence_transformers")
        self.texts = [
            "Gradient descent minimises a loss by stepping against its gradient.",
            "The whale surfaced beside the ship at dawn.",
            "Data parallelism replicates the model and synchronises gradients across workers. " * 6,
        ]

    def test_dense_encoder_matches_sentence_transformer(self):
        from sentence_transformers import SentenceTransformer

        path = os.path.join(self.root, "models--BAAI--bge-m3")
        new = textmodels.DenseEncoder(path, max_seq_length=2048).encode(self.texts)
        st = SentenceTransformer(path, device="cpu", local_files_only=True)
        st.max_seq_length = 2048
        old = st.encode(self.texts, normalize_embeddings=True)
        np.testing.assert_allclose(new, old, atol=1e-5)

    def test_pair_scorer_matches_cross_encoder(self):
        from sentence_transformers import CrossEncoder

        path = os.path.join(self.root, "models--BAAI--bge-reranker-v2-m3")
        pairs = [("what is gradient descent", t) for t in self.texts]
        new = textmodels.PairScorer(path).predict(pairs)
        old = CrossEncoder(path, device="cpu", local_files_only=True).predict(pairs)
        np.testing.assert_allclose(new, old, atol=1e-5)


if __name__ == "__main__":
    unittest.main()
