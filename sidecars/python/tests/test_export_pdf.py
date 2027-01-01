"""POST /v1/export/pdf: Lens Reading HTML laid out as a PDF (docs/LENS_EXPORT.md)."""
import os
import sys

import pymupdf
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

from export_pdf.render import render_pdf
from export_pdf.routes import router
from security.auth import ROUTE_BODY_LIMITS, SidecarGuardMiddleware, body_limit_for

HTML = """<h1>The Book</h1><p class="notice">Lens Reading: written by DunneLens.</p>
<h1 class="part">Lens Reading</h1>
<section id="ch-lens-1"><h2>One</h2><p>Sourced sentence. <a class="src" href="#src-9-p1">Source ¶1</a>
<span class="unsourced">No source here.</span><span class="dagger">†</span></p></section>
<h1 class="part">Original text</h1>
<section class="chapter" id="ch-src-9"><h2>Source chapter</h2><p id="src-9-p1">原文の段落。The original paragraph.</p></section>"""
CSS = ".part { page-break-before: always; } section.chapter { page-break-before: always; }"


def _client(token: str = "") -> TestClient:
    app = FastAPI()
    app.add_middleware(SidecarGuardMiddleware, token=token, read_env=False)
    app.include_router(router)
    return TestClient(app, base_url="http://127.0.0.1")


def test_render_links_outline_text_and_metadata():
    pdf, pages = render_pdf(HTML, CSS, "The Book (Lens Reading)", "A. Writer", "letter")
    doc = pymupdf.open(stream=pdf)
    assert doc.page_count == pages == 4  # title, Lens part, Original part, its chapter
    assert doc[0].rect.width == 612  # Letter
    text = "".join(p.get_text() for p in doc)
    assert "†" in text and "原文の段落" in text
    links = [lk for p in doc for lk in p.get_links() if lk["kind"] == pymupdf.LINK_GOTO]
    # MuPDF links each word of "Source ¶1" on its own; all go to the original paragraph's page.
    assert links and {lk["page"] for lk in links} == {3}
    toc = doc.get_toc()
    assert [t[:2] for t in toc] == [[1, "The Book"], [1, "Lens Reading"], [2, "One"], [1, "Original text"], [2, "Source chapter"]]
    assert doc.metadata["title"] == "The Book (Lens Reading)" and doc.metadata["author"] == "A. Writer"
    assert "1" in doc[0].get_text() and "4" in doc[3].get_text()  # page numbers


def test_route_returns_pdf_and_page_count():
    res = _client().post("/v1/export/pdf", json={"html": HTML, "css": CSS, "title": "T", "paper": "a4"})
    assert res.status_code == 200
    assert res.headers["content-type"] == "application/pdf"
    assert res.headers["x-page-count"] == "4"
    assert res.content.startswith(b"%PDF")


def test_route_refuses_unknown_paper_and_empty_html():
    c = _client()
    assert c.post("/v1/export/pdf", json={"html": HTML, "paper": "a0"}).status_code == 400
    assert c.post("/v1/export/pdf", json={"html": ""}).status_code == 422


def test_route_needs_the_token_and_has_a_body_cap():
    c = _client(token="t0k")
    assert c.post("/v1/export/pdf", json={"html": HTML}).status_code == 401
    ok = c.post("/v1/export/pdf", json={"html": HTML}, headers={"Authorization": "Bearer t0k"})
    assert ok.status_code == 200
    assert body_limit_for("/v1/export/pdf") == ROUTE_BODY_LIMITS["/v1/export/pdf"] == 64 * 1024 * 1024
