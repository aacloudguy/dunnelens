"""
Pictures of the figures of a PDF: the parts of its pages that Node chose
(backend/services/ingestion/parsers/pdfFigures.js), drawn as the page shows them.
"""

from __future__ import annotations

import base64
from typing import Any

from .pdf_open import open_pdf, pymupdf
from .pdf_text import raw_lines, reading_turn

DPI = 200
MAX_SIDE = 1800  # pixels
MAX_FIGURES = 2000


def _draw(page: Any, box: list[float]) -> dict[str, Any] | None:
    turn = reading_turn(page, raw_lines(page)[1])
    clip = ((pymupdf.Rect(box) * ~turn).normalize()) & page.rect
    if clip.is_empty:
        return None
    zoom = min(DPI / 72, MAX_SIDE / max(clip.width, clip.height))
    upright = pymupdf.Matrix(turn.a, turn.b, turn.c, turn.d, 0, 0)
    pix = page.get_pixmap(matrix=upright * pymupdf.Matrix(zoom, zoom), clip=clip, alpha=False)
    png = pix.tobytes("png")
    # Photographs are far smaller as JPEG; drawings are smaller, and sharp, as PNG.
    jpeg = pix.tobytes("jpeg", jpg_quality=88)
    small = len(jpeg) < 0.5 * len(png)
    return {
        "mime": "image/jpeg" if small else "image/png", "width": pix.width, "height": pix.height,
        "data": base64.b64encode(jpeg if small else png).decode("ascii"),
    }


def draw_figures(pdf_bytes: bytes, wanted: list[dict[str, Any]]) -> dict[str, Any]:
    """{"figures": [picture or None, ...] in the order asked for, "warnings": [str]}."""
    doc, problem = open_pdf(pdf_bytes)
    if doc is None:
        return {"figures": [], "warnings": [problem]}
    figures: list[dict[str, Any] | None] = []
    warnings: list[str] = []
    try:
        for want in wanted[:MAX_FIGURES]:
            try:
                figures.append(_draw(doc[want["page"] - 1], want["box"]))
            except Exception as e:  # one bad figure must not lose the rest
                figures.append(None)
                warnings.append(f"page_{want.get('page')}_figure_failed: {type(e).__name__}")
        return {"figures": figures, "warnings": warnings}
    finally:
        doc.close()
