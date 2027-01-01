r"""
sidecars/python/pdfmath_sidecar/extract.py

FastAPI router and math extraction logic via pdfmath.
Extracts math expressions from PDFs into LaTeX with delimiters:
- \( ... \) for inline math
- \[ ... \] for display math
"""

import base64
import os
import sys
import tempfile
import time
from typing import Any

from fastapi import APIRouter
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

router = APIRouter(prefix="/v1/math", tags=["math"])

# Time budget (roadmap 5c). pdfmath is slow: about 8 s a page on FIPS 197 on an 8 GB M1, so
# 12 s a page, at least 60 s and at most 30 minutes. Pages past the budget are not read, and
# the answer says so (truncated). Node waits for the budget plus a minute (ai/mathExtractor.js).
SECONDS_PER_PAGE = 12.0
MIN_SECONDS = 60.0
MAX_SECONDS = 1800.0


def budget_for(page_count: int) -> float:
    return min(MAX_SECONDS, max(MIN_SECONDS, page_count * SECONDS_PER_PAGE))


def _page_count(pdf_bytes: bytes) -> int:
    try:
        import pymupdf

        with pymupdf.open(stream=pdf_bytes, filetype="pdf") as doc:
            return int(doc.page_count)
    except Exception:
        return 0


class MathExtractRequest(BaseModel):
    pdf_base64: str
    max_seconds: float | None = Field(default=None, ge=1, le=MAX_SECONDS)


def _resolve_style(style_val: Any):
    try:
        from pdfmath.fonts.mathparams import Style
        if isinstance(style_val, Style):
            return style_val
        name = str(style_val or "").lower()
        if name == "display":
            return Style.DISPLAY
        elif name == "text":
            return Style.TEXT
        elif name == "script":
            return Style.SCRIPT
        elif name == "scriptscript":
            return Style.SCRIPTSCRIPT
        return Style.DISPLAY
    except Exception:
        return None


def extract_math_from_pdf(pdf_bytes: bytes, max_seconds: float | None = None) -> dict[str, Any]:
    """
    Extracts math equations from PDF bytes using pdfmath.
    Never raises an uncaught exception; always returns a structured dictionary.
    Each block carries its 1-based page, the glyph text it was read from (no spaces) and
    the LaTeX, wrapped in \\( \\) or \\[ \\]. Reading stops when max_seconds (default:
    budget_for(page count)) is used up; then truncated is true and pages_scanned says where.
    """
    if not pdf_bytes or len(pdf_bytes) == 0:
        return {
            "success": True,
            "latex_blocks": [],
            "stats": {"total": 0, "extracted": 0, "failed": 0},
            "page_count": 0,
            "pages_scanned": 0,
            "truncated": False,
            "error": None,
        }

    page_count = _page_count(pdf_bytes)
    budget = budget_for(page_count) if max_seconds is None else max(0.0, max_seconds)
    deadline = time.monotonic() + budget
    pages_scanned = 0
    truncated = False

    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tmp:
            tmp_path = tmp.name
            tmp.write(pdf_bytes)

        from pdfmath.detection import find_equations
        from pdfmath.extraction.pdfminer_backend import extract_pages
        from pdfmath.fonts.mathparams import Style
        from pdfmath.latex.serializer import to_latex
        from pdfmath.parse.driver import parse_region

        latex_blocks: list[dict[str, Any]] = []
        failed = 0
        total_equations = 0

        for page in extract_pages(tmp_path):
            if time.monotonic() > deadline:
                truncated = True
                break
            pages_scanned = int(page.page)
            try:
                regions = find_equations(page, inline=True)
            except Exception as err:
                # One bad page must not lose the rest of the book's math.
                print(f"[Math] Skipped a page: equation detection failed: {err}", file=sys.stderr)
                continue

            for r in regions:
                total_equations += 1
                try:
                    style_obj = _resolve_style(getattr(r, "style", "display")) or Style.DISPLAY
                    src, tree, _ctx = parse_region(page, r.bbox, style_obj)
                    rendered = to_latex(tree)
                    latex_str = (rendered.latex or "").strip()

                    if not latex_str:
                        failed += 1
                        continue

                    # Extract original glyph text
                    orig_chars = []
                    for g in src.glyphs:
                        u = getattr(g, "unicode", None)
                        if u is None:
                            code = getattr(g, "char_code", None)
                            if isinstance(code, int) and 32 <= code <= 126:
                                u = chr(code)
                            else:
                                u = ""
                        orig_chars.append(str(u))

                    orig_text = "".join(orig_chars).strip() or latex_str

                    is_display = getattr(r, "style", "display") == "display"
                    wrapped_latex = f"\\[{latex_str}\\]" if is_display else f"\\({latex_str}\\)"

                    latex_blocks.append({
                        "page": int(page.page),
                        "text_original": orig_text,
                        "latex": wrapped_latex,
                    })
                except Exception:
                    failed += 1

        return {
            "success": True,
            "latex_blocks": latex_blocks,
            "stats": {
                "total": total_equations,
                "extracted": len(latex_blocks),
                "failed": failed,
            },
            "page_count": page_count,
            "pages_scanned": pages_scanned,
            "truncated": truncated,
            "error": None,
        }
    except Exception as exc:
        return {
            "success": False,
            "latex_blocks": [],
            "stats": {"total": 0, "extracted": 0, "failed": 0},
            "page_count": page_count,
            "pages_scanned": pages_scanned,
            "truncated": False,
            "error": f"{type(exc).__name__}: {exc!s}",
        }
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


@router.post("/extract")
async def extract_math_endpoint(payload: MathExtractRequest):
    try:
        raw_b64 = payload.pdf_base64 or ""
        pdf_bytes = base64.b64decode(raw_b64)
    except (ValueError, TypeError) as exc:
        return {
            "success": False,
            "latex_blocks": [],
            "stats": {"total": 0, "extracted": 0, "failed": 0},
            "error": f"Invalid base64 payload: {exc!s}",
        }

    # Minutes of CPU work: run it off the event loop so health checks and other calls answer.
    return await run_in_threadpool(extract_math_from_pdf, pdf_bytes, payload.max_seconds)

