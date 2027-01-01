"""
sidecars/python/ocr/engine.py

OCR engine backends behind one small interface, so routes.py keeps a single
contract whatever does the recognition:

    engine.recognize(rgb_image: np.ndarray) -> list[tuple[str, float]]

Backends:
  - ``rapidocr`` (default): RapidOCR on ONNX Runtime with the PP-OCRv4
    det/cls/rec models (Chinese + English, same coverage as the PaddleOCR
    ``lang="ch"`` engine it replaces). The models ship inside the pinned
    ``rapidocr_onnxruntime`` wheel; their SHA-256 is checked against
    ``pinned_models.json`` before the engine is built, so a tampered or
    swapped model is refused rather than loaded.

  - ``vision`` (default on macOS): Apple Vision, see ``vision_backend.py``. It
    keeps English word spacing that the PP-OCRv4 Chinese recogniser drops and
    needs no model files.

``DUNNELENS_OCR_BACKEND`` (rapidocr|vision) overrides the platform default.
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
from typing import Any, Protocol

import numpy as np

MODEL_NAME = "rapidocr-ppocrv4-onnx"

_PINS_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pinned_models.json")
_CHUNK = 4 * 1024 * 1024


class OcrIntegrityError(RuntimeError):
    """A bundled OCR model is missing, unpinned or does not match its pin."""


class OcrEngine(Protocol):
    name: str

    def recognize(self, rgb_image: np.ndarray) -> list[tuple[str, float]]: ...


def _sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(_CHUNK), b""):
            h.update(chunk)
    return h.hexdigest()


def load_pins(path: str = _PINS_PATH) -> dict[str, Any]:
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def rapidocr_models_dir() -> str:
    import rapidocr_onnxruntime

    return os.path.join(os.path.dirname(os.path.abspath(str(rapidocr_onnxruntime.__file__))), "models")


def verify_bundled_models(models_dir: str, pins: dict[str, Any]) -> None:
    """Every ``.onnx`` in ``models_dir`` must be pinned, and every pin must match."""
    pinned = pins.get("files") or {}
    if not pinned:
        raise OcrIntegrityError("No OCR model pins configured")
    present = sorted(n for n in os.listdir(models_dir) if n.endswith(".onnx"))
    unpinned = [n for n in present if n not in pinned]
    if unpinned:
        raise OcrIntegrityError(f"Unpinned OCR model file(s): {', '.join(unpinned)}")
    for name, spec in pinned.items():
        path = os.path.join(models_dir, name)
        if not os.path.isfile(path):
            raise OcrIntegrityError(f"Pinned OCR model missing: {name}")
        size = os.path.getsize(path)
        if size != spec["size"]:
            raise OcrIntegrityError(f"OCR model {name}: size {size} != pinned {spec['size']}")
        digest = _sha256(path)
        if digest != spec["sha256"]:
            raise OcrIntegrityError(f"OCR model {name}: SHA-256 mismatch")


class RapidOcrEngine:
    name = MODEL_NAME

    def __init__(self, cpu_threads: int):
        from rapidocr_onnxruntime import RapidOCR

        verify_bundled_models(rapidocr_models_dir(), load_pins())
        # Angle classification on (PaddleOCR used use_angle_cls=True).
        self._ocr = RapidOCR(intra_op_num_threads=cpu_threads, use_cls=True)

    def recognize(self, rgb_image: np.ndarray) -> list[tuple[str, float]]:
        # RapidOCR, like OpenCV, expects BGR channel order.
        bgr = np.ascontiguousarray(rgb_image[:, :, ::-1])
        result, _elapsed = self._ocr(bgr)
        lines: list[tuple[str, float]] = []
        for item in result or []:
            # Each item is [box, text, score].
            if not (isinstance(item, (list, tuple)) and len(item) >= 3):
                continue
            text, score = item[1], item[2]
            try:
                lines.append((str(text), float(score)))
            except (TypeError, ValueError):
                continue
        return lines


def default_backend(platform: str = sys.platform) -> str:
    return "vision" if platform == "darwin" else "rapidocr"


def selected_backend() -> str:
    return (os.environ.get("DUNNELENS_OCR_BACKEND") or default_backend()).strip().lower()


def create_engine() -> OcrEngine:
    backend = selected_backend()
    if backend == "vision":
        from .vision_backend import VisionOcrEngine

        return VisionOcrEngine()
    if backend == "rapidocr":
        cpu_count = os.cpu_count() or 8
        cpu_threads = min(12, max(4, cpu_count))
        return RapidOcrEngine(cpu_threads=cpu_threads)
    raise ValueError(f"Unknown DUNNELENS_OCR_BACKEND: {backend!r}")


def selected_model_name() -> str:
    """Model id for the backend that will be used (readiness probe / responses)."""
    if selected_backend() == "vision":
        from .vision_backend import MODEL_NAME as VISION_MODEL

        return VISION_MODEL
    return MODEL_NAME
