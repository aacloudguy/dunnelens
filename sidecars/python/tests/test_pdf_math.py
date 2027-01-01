"""PDF maths as a layer (roadmap 5c, docs/MATHS_AND_TABLES.md): /v1/math/extract gives every
block a 1-based page, so Node can match it to text on that page only, and stops at its time
budget, saying so."""

import os
import unittest

import pymupdf

from pdfmath_sidecar.extract import (
    MAX_SECONDS,
    MIN_SECONDS,
    budget_for,
    extract_math_from_pdf,
)

FIXTURE = os.path.join(
    os.path.dirname(__file__), "..", "..", "..", "backend", "tests", "fixtures", "stress", "math-heavy.pdf"
)


def _pages(path: str, wanted: list[int]) -> bytes:
    """A new PDF holding the given 0-based pages of path."""
    with pymupdf.open(path) as src, pymupdf.open() as out:
        for p in wanted:
            out.insert_pdf(src, from_page=p, to_page=p)
        return out.tobytes()


@unittest.skipUnless(os.path.exists(FIXTURE), "math-heavy.pdf fixture missing")
class TestPdfMathLayer(unittest.TestCase):
    def test_every_block_has_its_page(self):
        # FIPS 197 pages 14 and 15 (0-based 13, 14): subscripted state names and set notation.
        result = extract_math_from_pdf(_pages(FIXTURE, [13, 14]))
        self.assertTrue(result["success"], result["error"])
        self.assertEqual(result["page_count"], 2)
        self.assertEqual(result["pages_scanned"], 2)
        self.assertFalse(result["truncated"])
        blocks = result["latex_blocks"]
        self.assertGreater(len(blocks), 0)
        for b in blocks:
            self.assertIn(b["page"], (1, 2))
            self.assertTrue(b["text_original"])
            self.assertTrue(b["latex"].startswith(("\\(", "\\[")), b["latex"])
        self.assertEqual({b["page"] for b in blocks}, {1, 2})

    def test_stops_at_the_time_budget(self):
        result = extract_math_from_pdf(_pages(FIXTURE, [13, 14, 15]), max_seconds=0.001)
        self.assertTrue(result["success"], result["error"])
        self.assertTrue(result["truncated"])
        self.assertEqual(result["pages_scanned"], 0)
        self.assertTrue(all(b["page"] <= result["pages_scanned"] for b in result["latex_blocks"]))


class TestBudget(unittest.TestCase):
    def test_budget_scales_with_pages_within_bounds(self):
        self.assertEqual(budget_for(0), MIN_SECONDS)
        self.assertEqual(budget_for(1000), MAX_SECONDS)
        self.assertGreater(budget_for(40), budget_for(10))

    def test_empty_input(self):
        result = extract_math_from_pdf(b"")
        self.assertTrue(result["success"])
        self.assertEqual(result["latex_blocks"], [])
        self.assertFalse(result["truncated"])


if __name__ == "__main__":
    unittest.main()
