"""POST /v1/export/pdf: a Lens Reading export's HTML laid out as a PDF.

The backend builds the HTML (backend/services/export/lensFiles/pdf.js); this
route only lays it out. No model is involved. One render at a time: a large
book with its original text is several hundred MB of layout at its peak.
"""

from __future__ import annotations

import threading

from fastapi import APIRouter, HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response
from pydantic import BaseModel, Field

from .render import PAPERS, render_pdf

router = APIRouter(prefix="/v1/export", tags=["export"])

_render_lock = threading.Lock()


class PdfRequest(BaseModel):
    html: str = Field(min_length=1)
    css: str = ""
    title: str = ""
    author: str = ""
    paper: str = "a4"


def _render(req: PdfRequest) -> tuple[bytes, int]:
    with _render_lock:
        return render_pdf(req.html, req.css, req.title[:500], req.author[:500], req.paper)


@router.post("/pdf")
async def export_pdf(req: PdfRequest) -> Response:
    if req.paper not in PAPERS:
        raise HTTPException(status_code=400, detail={"message": f"paper must be one of {', '.join(PAPERS)}"})
    try:
        pdf, pages = await run_in_threadpool(_render, req)
    except Exception as exc:  # MuPDF reports layout failures as plain exceptions
        raise HTTPException(status_code=500, detail={"message": f"Could not lay out the PDF: {exc}"}) from exc
    return Response(content=pdf, media_type="application/pdf", headers={"X-Page-Count": str(pages)})
