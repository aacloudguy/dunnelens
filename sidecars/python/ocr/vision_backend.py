"""
sidecars/python/ocr/vision_backend.py

macOS OCR backend on Apple's Vision framework (VNRecognizeTextRequest, accurate
level, language correction on). It is the default on macOS: on the calibration
scan it keeps English word spacing that the PP-OCRv4 Chinese recogniser drops,
and runs several times faster. It needs no model files: the recogniser ships
with the OS (macOS 13+), so there is nothing to download or pin.
"""

from __future__ import annotations

import sys

import numpy as np

MODEL_NAME = "apple-vision"

# Scripts the downstream pipeline supports (see the language guard in routes.py).
RECOGNITION_LANGUAGES = ["en-US", "zh-Hans", "zh-Hant", "ja-JP"]


class VisionOcrEngine:
    name = MODEL_NAME

    def __init__(self) -> None:
        if sys.platform != "darwin":
            raise RuntimeError("The Apple Vision OCR backend is only available on macOS")
        import objc  # noqa: F401  (pyobjc-core)
        import Quartz  # noqa: F401
        import Vision  # noqa: F401

    def recognize(self, rgb_image: np.ndarray) -> list[tuple[str, float]]:
        import objc
        import Quartz
        import Vision

        h, w = rgb_image.shape[:2]
        rgba = np.ascontiguousarray(
            np.dstack([rgb_image[:, :, :3], np.full((h, w), 255, dtype=np.uint8)])
        ).tobytes()

        # Worker threads have no autorelease pool of their own; without one the
        # Cocoa objects created per page would accumulate.
        with objc.autorelease_pool():
            color_space = Quartz.CGColorSpaceCreateDeviceRGB()
            provider = Quartz.CGDataProviderCreateWithData(None, rgba, len(rgba), None)
            image = Quartz.CGImageCreate(
                w, h, 8, 32, w * 4, color_space,
                Quartz.kCGImageAlphaNoneSkipLast, provider, None, False,
                Quartz.kCGRenderingIntentDefault,
            )
            if image is None:
                raise RuntimeError("Could not build a CGImage from the rasterised page")

            request = Vision.VNRecognizeTextRequest.alloc().init()
            request.setRecognitionLevel_(Vision.VNRequestTextRecognitionLevelAccurate)
            request.setRecognitionLanguages_(RECOGNITION_LANGUAGES)
            request.setUsesLanguageCorrection_(True)

            handler = Vision.VNImageRequestHandler.alloc().initWithCGImage_options_(image, None)
            ok, error = handler.performRequests_error_([request], None)
            if not ok:
                raise RuntimeError(f"Vision text recognition failed: {error}")

            rows = []
            for observation in request.results() or []:
                candidates = observation.topCandidates_(1)
                if not candidates or len(candidates) == 0:
                    continue
                best = candidates[0]
                box = observation.boundingBox()  # normalised, origin bottom-left
                top = box.origin.y + box.size.height
                rows.append((-round(top, 3), round(box.origin.x, 3), str(best.string()), float(best.confidence())))

        # Reading order: top to bottom, then left to right.
        rows.sort(key=lambda r: (r[0], r[1]))
        return [(text, conf) for _, _, text, conf in rows]
