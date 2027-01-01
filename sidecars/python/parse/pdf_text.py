"""
The text of a PDF as it stands on its pages: every line with its place, size and style.

It decides nothing about paragraphs, columns or running heads; Node does that
(backend/services/ingestion/parsers/pdfLayout.js) and accounts for every line it gets.

A line is {"x0", "x1", "top", "bottom", "y", "o", "spans"}: points from the top left of the page
as it is shown, ``y`` the baseline, ``o`` the start of the baseline in PDF user space (as
pdf_tables gives its boxes), and spans of [text, size, style]. The style adds up BOLD, ITALIC,
RAISED (note numbers) and MONO. ``graphics`` are the places of pictures and drawings; Node
decides which are figures (pdfFigures.js) and pdf_figures.py draws those.
"""

from __future__ import annotations

import re
from typing import Any

from .pdf_glyphs import (
    MAYBE_SPLIT,
    has_delimiters,
    join_in,
    join_split_words,
    place_delimiters,
)
from .pdf_open import MARKS, open_pdf, pymupdf

BOLD, ITALIC, RAISED, MONO = 1, 2, 4, 8

# TeX's symbol fonts have no digits: what they call "0" is the prime of b′.
_TEX_SYMBOLS = re.compile(r"(?:^|\+)(?:CMB?SY|MTSY)\d*$")
_BOLD_FONT = re.compile(r"bold|black|heavy|semib|demi", re.IGNORECASE)
_SYMBOL_FONT = re.compile(r"dingbat|wingding|webding|pictogram", re.IGNORECASE)
# Marks with no width that typesetting leaves behind. (Between Latin letters only for U+200C, which
# Persian and the Indic scripts need.)
_INVISIBLE = re.compile("[\ufeff\u200b\u2060]|\u200c(?=[\\s\\u0021-\u024f]|$)")
_UPRIGHT = 0.02
# A picture this large on a page without text is a scan, not a decoration.
SCAN_SHARE = 0.5
# Rules, bullets and logos are smaller than this (points); a map can have too many strokes to group.
MIN_GRAPHIC = 24
MAX_DRAWINGS = 20000


def _style(span: dict[str, Any]) -> int:
    flags = span["flags"]
    style = 0
    if flags & 16 or _BOLD_FONT.search(span["font"]):
        style |= BOLD
    if flags & 2:
        style |= ITALIC
    if flags & 1:
        style |= RAISED
    if flags & 8:
        style |= MONO
    return style


def _text(span: dict[str, Any]) -> str:
    text = _INVISIBLE.sub("", str(span["text"]))
    # In a symbol font the letters are codes for pictures: "l" is a bullet in Zapf Dingbats.
    if _SYMBOL_FONT.search(span["font"]) and len(text.strip()) == 1:
        return text if text.strip() in MARKS else "•"
    if _TEX_SYMBOLS.search(span["font"]):
        return text.replace("0", "′")
    return text


def _line(raw: dict[str, Any], turn: Any, to_pdf: Any) -> dict[str, Any] | None:
    spans: list[list[Any]] = []
    for s in raw["spans"]:
        text, size, style = _text(s), round(float(s["size"]), 1), _style(s)
        if spans and spans[-1][1] == size and spans[-1][2] == style:
            spans[-1][0] += text
        else:
            spans.append([text, size, style])
    if not any(t.strip() for t, _, _ in spans):
        return None
    origin = pymupdf.Point(raw["spans"][0]["origin"])
    box = (pymupdf.Rect(raw["bbox"]) * turn).normalize()
    in_pdf = origin * to_pdf
    return {
        "x0": round(box.x0, 1), "x1": round(box.x1, 1), "top": round(box.y0, 1), "bottom": round(box.y1, 1),
        "y": round((origin * turn).y, 1), "o": [round(in_pdf.x, 1), round(in_pdf.y, 1)], "spans": spans,
    }


def _direction(raw: dict[str, Any]) -> tuple[int, int]:
    dx, dy = raw["dir"]
    return (round(dx), round(dy)) if min(abs(dx), abs(dy)) < _UPRIGHT else (0, 0)


def raw_lines(page: Any) -> tuple[list[dict[str, Any]], tuple[int, int]]:
    """
    The page's lines as PyMuPDF has them, and which way most of its text runs.

    A page can carry a rotation, and PyMuPDF then gives lines and page size in different spaces.
    It is taken off here (in memory); the direction of the text says how the page is read, and
    the rotation only where there is no text.
    """
    rotation = page.rotation
    if rotation:
        page.set_rotation(0)
    flags = pymupdf.TEXT_PRESERVE_WHITESPACE | pymupdf.TEXT_MEDIABOX_CLIP  # ligatures come as letters

    def lines_as(kind: str) -> list[dict[str, Any]]:
        return [ln for b in page.get_text(kind, flags=flags)["blocks"] for ln in b.get("lines", []) if ln["spans"]]

    raw = lines_as("dict")
    if has_delimiters(raw):  # letter by letter takes longer, so only where it is needed
        raw = place_delimiters(lines_as("rawdict"))
    if any(MAYBE_SPLIT.search(s["text"]) for ln in raw for s in ln["spans"]):
        joined = join_split_words(page.get_text("words", flags=flags))[1]
        for ln in raw:
            for s in ln["spans"]:
                s["text"] = join_in(s["text"], joined)
    raw = [ln for ln in raw if pymupdf.Rect(ln["bbox"]).intersects(page.rect)]  # cropped away: not on the page
    weight: dict[tuple[int, int], int] = {}
    for ln in raw:
        d = _direction(ln)
        weight[d] = weight.get(d, 0) + sum(len(s["text"].strip()) for s in ln["spans"])
    if weight:
        return raw, max(weight, key=lambda d: weight[d])
    return raw, {90: (0, -1), 180: (-1, 0), 270: (0, 1)}.get(rotation, (1, 0))


def reading_turn(page: Any, main: tuple[int, int]) -> Any:
    """The matrix that turns the page so that its text is upright."""
    width, height = page.rect.width, page.rect.height
    return {
        (0, -1): pymupdf.Matrix(0, 1, -1, 0, height, 0),
        (0, 1): pymupdf.Matrix(0, -1, 1, 0, 0, width),
        (-1, 0): pymupdf.Matrix(-1, 0, 0, -1, width, height),
    }.get(main, pymupdf.Matrix(1, 0, 0, 1, 0, 0))


def _graphics(page: Any, turn: Any, images: list[Any]) -> list[list[Any]]:
    """Where pictures and drawings are: [x0, y0, x1, y1, "image" | "drawing"]."""
    found = [(rect, "image") for rect in images]
    drawings = page.get_drawings()
    if len(drawings) <= MAX_DRAWINGS:
        found += [(pymupdf.Rect(r), "drawing") for r in page.cluster_drawings(drawings=drawings)]
    out: list[list[Any]] = []
    for rect, kind in found:
        box = ((rect & page.rect) * turn).normalize()
        if box.width >= MIN_GRAPHIC and box.height >= MIN_GRAPHIC:
            out.append([round(box.x0, 1), round(box.y0, 1), round(box.x1, 1), round(box.y1, 1), kind])
    return out


def read_page(page: Any) -> dict[str, Any]:
    """The lines of one page. ``sideways``: lines that run another way than the page's text."""
    raw, main = raw_lines(page)
    turn = reading_turn(page, main)
    size = (page.rect * turn).normalize()
    to_pdf = ~page.transformation_matrix
    lines: list[dict[str, Any]] = []
    sideways: list[dict[str, Any]] = []
    for ln in raw:
        line = _line(ln, turn, to_pdf)
        if line is None:
            continue
        (lines if _direction(ln) == main else sideways).append(line)
    images = [pymupdf.Rect(i["bbox"]) & page.rect for i in page.get_image_info()]
    return {
        "num": page.number + 1, "width": round(size.width, 1), "height": round(size.height, 1),
        "lines": lines, "sideways": sideways, "graphics": _graphics(page, turn, images),
        "scan": not lines and max((abs(r) for r in images), default=0.0) > SCAN_SHARE * abs(page.rect),
    }


def read_pdf_text(pdf_bytes: bytes) -> dict[str, Any]:
    """{"pages": [...], "warnings": [str]}. A page that cannot be read has ``failed``: true."""
    doc, problem = open_pdf(pdf_bytes)
    if doc is None:
        return {"pages": [], "warnings": [problem]}
    pages: list[dict[str, Any]] = []
    warnings: list[str] = []
    try:
        for page_no in range(doc.page_count):
            try:
                pages.append(read_page(doc[page_no]))
            except Exception as e:  # one bad page must not lose the rest, and must not go unsaid
                warnings.append(f"page_{page_no + 1}_failed: {type(e).__name__}")
                pages.append({"num": page_no + 1, "width": 0, "height": 0, "lines": [], "sideways": [], "graphics": [], "scan": False, "failed": True})
        return {"pages": pages, "warnings": warnings}
    finally:
        doc.close()
