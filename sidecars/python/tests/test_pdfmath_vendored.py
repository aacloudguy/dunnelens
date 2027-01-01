"""Vendored pdfmath (pdfmath/VENDORED.md): provenance files present, the /v1/math
code path loads without the dev-tool subpackages, and a non-math PDF returns a
well-formed result."""
import os
import sys
import unittest

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

DEV_ONLY = ("pdfmath.corpus", "pdfmath.eval", "pdfmath.speech", "pdfmath.cli", "pdfmath.debug")
FIXTURE = os.path.join(sys_path_dir, "..", "..", "backend", "tests", "fixtures", "ocr_calibration_sample.pdf")


class TestVendoredPdfmath(unittest.TestCase):
    def test_license_and_provenance_kept(self):
        base = os.path.join(sys_path_dir, "pdfmath")
        for name in ("LICENSE", "NOTICE", "VENDORED.md"):
            self.assertTrue(os.path.isfile(os.path.join(base, name)), name)
        with open(os.path.join(base, "LICENSE"), encoding="utf-8") as f:
            self.assertIn("MIT License", f.read())

    def test_math_route_does_not_load_dev_tooling(self):
        from pdfmath_sidecar.extract import extract_math_from_pdf

        with open(FIXTURE, "rb") as f:
            result = extract_math_from_pdf(f.read())
        self.assertTrue(result["success"], result["error"])
        self.assertIsInstance(result["latex_blocks"], list)
        self.assertEqual(set(result["stats"]), {"total", "extracted", "failed"})
        loaded = sorted(m for m in sys.modules if m.startswith(DEV_ONLY))
        self.assertEqual(loaded, [], f"dev-only pdfmath modules imported: {loaded}")

    def test_empty_payload(self):
        from pdfmath_sidecar.extract import extract_math_from_pdf

        result = extract_math_from_pdf(b"")
        self.assertTrue(result["success"])
        self.assertEqual(result["latex_blocks"], [])


if __name__ == "__main__":
    unittest.main()
