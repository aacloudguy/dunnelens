"""Intel Mac ONNX wiring, step 1: common.engine() and the text-model loaders.

No torch and no real models needed: the ONNX classes and the integrity check are
replaced with stand-ins, so this runs in the fast suite on every platform.
"""
import os
import sys
import tempfile
import unittest
from typing import Any
from unittest import mock

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

import common
import embed.routes as embed_routes
import nlp.routes as nlp_routes


def _engine(env_value=None, has_torch=True):
    env = {"DUNNELENS_ENGINE": env_value} if env_value is not None else {}
    with mock.patch.dict(os.environ, env, clear=False), \
         mock.patch.object(common, "_torch_installed", return_value=has_torch):
        if env_value is None:
            os.environ.pop("DUNNELENS_ENGINE", None)
        return common.engine()


class TestEngine(unittest.TestCase):
    def test_default_follows_torch(self):
        self.assertEqual(_engine(has_torch=True), "torch")
        self.assertEqual(_engine(has_torch=False), "onnx")

    def test_forced(self):
        self.assertEqual(_engine("onnx", has_torch=True), "onnx")
        self.assertEqual(_engine(" ONNX ", has_torch=True), "onnx")
        self.assertEqual(_engine("torch", has_torch=True), "torch")

    def test_forced_torch_without_torch_falls_back(self):
        self.assertEqual(_engine("torch", has_torch=False), "onnx")

    def test_unknown_value_ignored(self):
        self.assertEqual(_engine("tensorflow", has_torch=True), "torch")
        self.assertEqual(_engine("", has_torch=False), "onnx")

    def test_torch_probe_does_not_import_torch(self):
        with mock.patch.dict(sys.modules, {}, clear=False):
            sys.modules.pop("torch", None)
            common._torch_installed()
            self.assertNotIn("torch", sys.modules)


class _FakeEncoder:
    def __init__(self, path, max_seq_length=8192):
        self.path = path
        self.max_seq_length = max_seq_length


class _FakeScorer:
    def __init__(self, path, model_file="model.onnx", max_length=None):
        self.path = path
        self.calls = []

    def predict(self, pairs, batch_size=32):
        self.calls.append(list(pairs))
        return [0.5] * len(pairs)


def _touch(root, *rels):
    for rel in rels:
        p = os.path.join(root, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        open(p, "wb").close()


class TestOnnxLoaders(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="dl-engine-")
        self.env = mock.patch.dict(os.environ, {"DUNNELENS_MODEL_DIR": self.tmp, "DUNNELENS_ENGINE": "onnx"})
        self.env.start()
        embed_routes._embedder = None

    def tearDown(self):
        embed_routes._embedder = None
        self.env.stop()
        import shutil
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_installed_checks_use_onnx_layout(self):
        self.assertFalse(embed_routes.is_embed_installed())
        self.assertFalse(nlp_routes.is_reranker_installed())
        # The torch layout does not count under the ONNX engine.
        _touch(embed_routes.get_embed_model_path(), "pytorch_model.bin", "config.json")
        self.assertFalse(embed_routes.is_embed_installed())

        _touch(embed_routes.get_onnx_embed_model_path(), "onnx/model.onnx", "onnx/model.onnx_data", "onnx/tokenizer.json")
        _touch(nlp_routes.get_onnx_reranker_model_path(), "tokenizer.json", "onnx/model.onnx", "onnx/model.onnx_data")
        self.assertTrue(embed_routes.is_embed_installed())
        self.assertTrue(nlp_routes.is_reranker_installed())

    def test_embed_loader_picks_onnx_and_verifies(self):
        fake_mod = mock.Mock(OnnxDenseEncoder=_FakeEncoder)
        with mock.patch.dict(sys.modules, {"onnxmodels": fake_mod}), \
             mock.patch.object(embed_routes, "verify_model_dir") as verify, \
             mock.patch.object(embed_routes, "pick_device", side_effect=AssertionError("torch device probed")):
            model: Any = embed_routes._load_embedder()
        root = embed_routes.get_onnx_embed_model_path()
        verify.assert_called_once_with(root)
        self.assertIsInstance(model, _FakeEncoder)
        self.assertEqual(model.path, os.path.join(root, "onnx"))
        self.assertEqual(model.max_seq_length, embed_routes.EMBED_MAX_SEQ_LENGTH)

    def test_reranker_loader_picks_onnx_verifies_and_warms(self):
        fake_mod = mock.Mock(OnnxPairScorer=_FakeScorer)
        with mock.patch.dict(sys.modules, {"onnxmodels": fake_mod}), \
             mock.patch.object(nlp_routes, "verify_model_dir") as verify, \
             mock.patch.object(nlp_routes, "pick_device", side_effect=AssertionError("torch device probed")):
            model: Any = nlp_routes._load_reranker()
        root = nlp_routes.get_onnx_reranker_model_path()
        verify.assert_called_once_with(root)
        self.assertIsInstance(model, _FakeScorer)
        self.assertEqual(model.path, root)
        self.assertEqual(len(model.calls), 1)

    def test_failed_integrity_check_blocks_load(self):
        fake_mod = mock.Mock(OnnxDenseEncoder=_FakeEncoder, OnnxPairScorer=_FakeScorer)
        with mock.patch.dict(sys.modules, {"onnxmodels": fake_mod}), \
             mock.patch.object(embed_routes, "verify_model_dir", side_effect=RuntimeError("bad hash")), \
             mock.patch.object(nlp_routes, "verify_model_dir", side_effect=RuntimeError("bad hash")):
            with self.assertRaises(RuntimeError):
                embed_routes._load_embedder()
            with self.assertRaises(RuntimeError):
                nlp_routes._load_reranker()
        self.assertIsNone(embed_routes._embedder)


if __name__ == "__main__":
    unittest.main()
