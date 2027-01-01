"""Lays out a Lens Reading export as a PDF with MuPDF (docs/LENS_EXPORT.md).

The backend sends one HTML document and its stylesheet. MuPDF's Story engine
places it on pages, embeds the fonts it uses (Charis SIL, a sans, and Droid Sans
Fallback for CJK), and turns internal ``href="#id"`` links into PDF links. The
outline (bookmarks) comes from the h1 and h2 headings; each page gets a number.
"""

from __future__ import annotations

from typing import Any

import pymupdf

PAPERS = ("a4", "letter")
MARGIN = 54  # points: 3/4 inch
FOOTER = 28  # room for the page number under the text


def render_pdf(html: str, css: str, title: str, author: str, paper: str) -> tuple[bytes, int]:
    """Returns the PDF and its page count."""
    mediabox = pymupdf.paper_rect(paper if paper in PAPERS else "a4")
    where = mediabox + (MARGIN, MARGIN, -MARGIN, -(MARGIN + FOOTER))
    story = pymupdf.Story(html=html, user_css=css, em=11)
    headings: list[tuple[int, str, int]] = []

    def rectfn(_rect_num: int, _filled: Any) -> tuple[Any, Any, None]:
        return mediabox, where, None

    def positionfn(pos: Any) -> None:
        # open_close bit 1: the element opens here. page_num counts from 1.
        if pos.heading in (1, 2) and pos.open_close & 1 and pos.text:
            headings.append((pos.heading, " ".join(pos.text.split()), pos.page_num))

    doc = story.write_with_links(rectfn, positionfn)
    try:
        toc: list[list[Any]] = []
        for level, text, page in headings:
            # An outline never skips a level, so a chapter before any part sits at level 1.
            lvl = min(level, (toc[-1][0] + 1) if toc else 1)
            toc.append([lvl, text[:200], page])
        if toc:
            doc.set_toc(toc)
        for i, page in enumerate(doc, start=1):
            label = str(i)
            width = pymupdf.get_text_length(label, fontname="helv", fontsize=9)
            y = page.rect.y1 - MARGIN + 6
            page.insert_text(((page.rect.width - width) / 2, y), label, fontname="helv", fontsize=9, color=(0.4, 0.4, 0.4))
        doc.set_metadata({"title": title, "author": author, "creator": "DunneLens", "producer": "DunneLens (MuPDF)"})
        return doc.tobytes(garbage=3, deflate=True), doc.page_count
    finally:
        doc.close()
