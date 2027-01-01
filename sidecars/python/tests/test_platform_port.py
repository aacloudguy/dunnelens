"""Phase 2 (cross-platform port): device selection, data/model dirs, OCR engines."""
import hashlib
import json
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

import numpy as np

import common
from ocr import engine as ocr_engine


class FakeTorch:
    """Minimal stand-in for torch device probing."""

    def __init__(self, cuda=False, mps=False):
        self.cuda = mock.Mock()
        self.cuda.is_available.return_value = cuda
        self.backends = mock.Mock()
        self.backends.mps.is_available.return_value = mps


class TestPickDevice(unittest.TestCase):
    def _pick(self, env=None, **avail):
        with mock.patch.dict(sys.modules, {"torch": FakeTorch(**avail)}), \
             mock.patch.dict(os.environ, env or {}, clear=False):
            if not env:
                os.environ.pop("DUNNELENS_DEVICE", None)
            return common.pick_device()

    def test_order_cuda_then_mps_then_cpu(self):
        self.assertEqual(self._pick(cuda=True, mps=True), "cuda")
        self.assertEqual(self._pick(cuda=False, mps=True), "mps")
        self.assertEqual(self._pick(cuda=False, mps=False), "cpu")

    def test_forced_device(self):
        self.assertEqual(self._pick({"DUNNELENS_DEVICE": "cpu"}, cuda=True, mps=True), "cpu")
        self.assertEqual(self._pick({"DUNNELENS_DEVICE": "mps"}, cuda=True, mps=True), "mps")
        # An unavailable forced device degrades to CPU instead of failing.
        self.assertEqual(self._pick({"DUNNELENS_DEVICE": "cuda"}, cuda=False, mps=True), "cpu")

    def test_fp16_policy(self):
        self.assertTrue(common.use_fp16("cuda"))
        self.assertFalse(common.use_fp16("cpu"))
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("DUNNELENS_MPS_FP16", None)
            self.assertFalse(common.use_fp16("mps"))
        with mock.patch.dict(os.environ, {"DUNNELENS_MPS_FP16": "1"}):
            self.assertTrue(common.use_fp16("mps"))

    def test_fp16_mps_per_model_default(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("DUNNELENS_MPS_FP16", None)
            # Verified against fp32 on MPS: fp16 by default.
            self.assertTrue(common.use_fp16("mps", "reranker"))
            self.assertTrue(common.use_fp16("mps", "embed"))
            # Not verified: stays fp32.
            self.assertFalse(common.use_fp16("mps", "unverified-model"))
            # CPU never uses fp16, whatever the model.
            self.assertFalse(common.use_fp16("cpu", "reranker"))
        with mock.patch.dict(os.environ, {"DUNNELENS_MPS_FP16": "0"}):
            self.assertFalse(common.use_fp16("mps", "reranker"))
        with mock.patch.dict(os.environ, {"DUNNELENS_MPS_FP16": "1"}):
            self.assertTrue(common.use_fp16("mps", "unverified-model"))


class TestDirs(unittest.TestCase):
    def test_explicit_dirs_win(self):
        with mock.patch.dict(os.environ, {"DUNNELENS_DATA_DIR": "/tmp/dl-data", "DUNNELENS_MODEL_DIR": "/tmp/dl-models"}):
            self.assertEqual(common.data_dir(), os.path.abspath("/tmp/dl-data"))
            self.assertEqual(common.model_dir(), os.path.abspath("/tmp/dl-models"))

    def test_model_dir_defaults_under_data_dir(self):
        with mock.patch.dict(os.environ, {"DUNNELENS_DATA_DIR": "/tmp/dl-data"}):
            os.environ.pop("DUNNELENS_MODEL_DIR", None)
            self.assertEqual(common.model_dir(), os.path.join(os.path.abspath("/tmp/dl-data"), "models"))

    def test_default_data_dir_matches_tauri_identifier(self):
        conf_path = os.path.join(sys_path_dir, "..", "..", "src-tauri", "tauri.conf.json")
        with open(conf_path, encoding="utf-8") as f:
            self.assertEqual(json.load(f)["identifier"], common.APP_IDENTIFIER)
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("DUNNELENS_DATA_DIR", None)
            d = common.data_dir()
        self.assertEqual(os.path.basename(d), common.APP_IDENTIFIER)
        if sys.platform == "darwin":
            self.assertIn(os.path.join("Library", "Application Support"), d)


class TestOcrBackendSelection(unittest.TestCase):
    def test_platform_defaults(self):
        self.assertEqual(ocr_engine.default_backend("darwin"), "vision")
        self.assertEqual(ocr_engine.default_backend("win32"), "rapidocr")
        self.assertEqual(ocr_engine.default_backend("linux"), "rapidocr")

    def test_override_and_unknown(self):
        with mock.patch.dict(os.environ, {"DUNNELENS_OCR_BACKEND": "rapidocr"}):
            self.assertEqual(ocr_engine.selected_model_name(), "rapidocr-ppocrv4-onnx")
        with mock.patch.dict(os.environ, {"DUNNELENS_OCR_BACKEND": "tesseract"}), self.assertRaises(ValueError):
            ocr_engine.create_engine()


class TestOcrModelPins(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="dl-ocr-pins-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.files = {"det.onnx": b"det-model", "rec.onnx": b"rec-model"}
        for name, data in self.files.items():
            with open(os.path.join(self.tmp, name), "wb") as f:
                f.write(data)
        self.pins = {"files": {
            n: {"sha256": hashlib.sha256(d).hexdigest(), "size": len(d)} for n, d in self.files.items()
        }}

    def test_matching_pins_pass(self):
        ocr_engine.verify_bundled_models(self.tmp, self.pins)

    def test_tampered_model_refused(self):
        with open(os.path.join(self.tmp, "rec.onnx"), "wb") as f:
            f.write(b"rec-modeX")  # same size, different bytes
        with self.assertRaisesRegex(ocr_engine.OcrIntegrityError, "SHA-256"):
            ocr_engine.verify_bundled_models(self.tmp, self.pins)

    def test_unpinned_model_refused(self):
        with open(os.path.join(self.tmp, "extra.onnx"), "wb") as f:
            f.write(b"x")
        with self.assertRaisesRegex(ocr_engine.OcrIntegrityError, "Unpinned"):
            ocr_engine.verify_bundled_models(self.tmp, self.pins)

    def test_missing_model_refused(self):
        os.remove(os.path.join(self.tmp, "det.onnx"))
        with self.assertRaisesRegex(ocr_engine.OcrIntegrityError, "missing"):
            ocr_engine.verify_bundled_models(self.tmp, self.pins)

    def test_installed_wheel_matches_shipped_pins(self):
        try:
            models_dir = ocr_engine.rapidocr_models_dir()
        except ImportError:
            self.skipTest("rapidocr_onnxruntime not installed")
        ocr_engine.verify_bundled_models(models_dir, ocr_engine.load_pins())


@unittest.skipUnless(sys.platform == "darwin", "Apple Vision is macOS-only")
class TestVisionBackend(unittest.TestCase):
    def test_recognizes_rendered_text_in_reading_order(self):
        try:
            import fitz

            from ocr.vision_backend import VisionOcrEngine
            eng = VisionOcrEngine()
        except ImportError as e:
            self.skipTest(f"Vision bindings unavailable: {e}")
        doc = fitz.open()
        page = doc.new_page(width=400, height=200)
        page.insert_text((30, 60), "First line of text", fontsize=24)
        page.insert_text((30, 140), "Second line here", fontsize=24)
        pix = page.get_pixmap(dpi=150, colorspace=fitz.csRGB, alpha=False)
        img = np.frombuffer(pix.samples, dtype=np.uint8).reshape((pix.h, pix.w, 3))
        lines = [t for t, _ in eng.recognize(img)]
        self.assertEqual(lines, ["First line of text", "Second line here"])


if __name__ == "__main__":
    unittest.main()
