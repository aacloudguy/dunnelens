import base64
import io
import re
from typing import Annotated

from docx import Document
from docx.table import Table
from docx.text.paragraph import Paragraph
from fastapi import APIRouter, File, HTTPException, UploadFile
from pydantic import BaseModel, Field
from striprtf.striprtf import rtf_to_text

from .pdf_figures import draw_figures
from .pdf_tables import MAX_SECONDS, detect_tables
from .pdf_text import read_pdf_text
from .structure import detect_structure

router = APIRouter(prefix="/v1/parse", tags=["parse"])

class StructureRequest(BaseModel):
    pdf_base64: str


class PdfTablesRequest(BaseModel):
    pdf_base64: str
    # Scanning stops after this long (default: by page count); the answer then says truncated.
    max_seconds: float | None = Field(default=None, ge=1, le=MAX_SECONDS)

from fastapi.concurrency import run_in_threadpool

_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def _docx_body_items(container):
    """Paragraphs and tables in document order, in one pass. Content controls (w:sdt, which
    Word uses for title pages, tables of contents and form fields) are opened, not skipped."""
    for element in container.iterchildren():
        if element.tag == _W + "p":
            yield "p", element
        elif element.tag == _W + "tbl":
            yield "tbl", element
        elif element.tag == _W + "sdt":
            content = element.find(_W + "sdtContent")
            if content is not None:
                yield from _docx_body_items(content)


def _parse_docx_sync(file_bytes):
    doc = Document(io.BytesIO(file_bytes))
    title = doc.core_properties.title or ""
    author = doc.core_properties.author or "Unknown Author"

    blocks = []
    for kind, element in _docx_body_items(doc.element.body):
        if kind == "p":
            p = Paragraph(element, doc)
            text = p.text.strip()
            if not text:
                continue
            style_name = p.style.name if p.style else ""
            if style_name.startswith("Heading"):
                try:
                    level = int(style_name.replace("Heading", "").strip())
                    blocks.append({"kind": "heading", "level": level, "text": text})
                except ValueError:
                    blocks.append({"kind": "paragraph", "text": text})
            else:
                blocks.append({"kind": "paragraph", "text": text})
        else:
            t = Table(element, doc)
            rows = [[cell.text.strip() for cell in row.cells] for row in t.rows]
            blocks.append({"kind": "table", "rows": rows})

    if not title:
        for b in blocks:
            if b["kind"] == "heading":
                title = b["text"]
                break

    return {"title": title, "author": author, "blocks": blocks}

@router.post("/docx")
async def parse_docx_endpoint(file: Annotated[UploadFile, File()]):
    file_bytes = await file.read()
    print(f"[Routing: Parse] Endpoint: /docx | Bytes: {len(file_bytes)}")
    try:
        return await run_in_threadpool(_parse_docx_sync, file_bytes)
    except Exception as e:
        raise HTTPException(status_code=400, detail={"status": "error", "code": "INVALID_DOCX", "message": str(e)})

def _rtf_group(src, keyword):
    """The whole {\\keyword ...} group, braces balanced; escaped braces (\\{ \\}) are text."""
    m = re.search(r"\{\\" + keyword + r"(?![a-zA-Z])", src)
    if not m:
        return None
    depth = 0
    i = m.start()
    while i < len(src):
        c = src[i]
        if c == "\\":
            i += 2
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return src[m.start():i + 1]
        i += 1
    return None


def _rtf_info_field(info, keyword):
    group = _rtf_group(info, keyword)
    if group is None:
        return ""
    inner = group[len(keyword) + 2:-1]
    # Let striprtf turn escapes (\\'e9, \\u233?) and nested groups into text.
    return rtf_to_text("{\\rtf1 " + inner + "}").strip()


def _parse_rtf_sync(file_bytes):
    src = file_bytes.decode('utf-8', errors='replace')
    text = rtf_to_text(src)
    paragraphs = [p.strip() for p in text.split('\n\n') if p.strip()]

    blocks = [{"kind": "paragraph", "text": p} for p in paragraphs]

    title = ""
    author = "Unknown Author"

    info = _rtf_group(src, "info")
    if info:
        title = _rtf_info_field(info, "title")
        author = _rtf_info_field(info, "author") or author

    if not title and paragraphs:
        title = paragraphs[0]

    return {"title": title, "author": author, "blocks": blocks}

@router.post("/rtf")
async def parse_rtf_endpoint(file: Annotated[UploadFile, File()]):
    file_bytes = await file.read()
    print(f"[Routing: Parse] Endpoint: /rtf | Bytes: {len(file_bytes)}")
    try:
        return await run_in_threadpool(_parse_rtf_sync, file_bytes)
    except Exception as e:
        raise HTTPException(status_code=400, detail={"status": "error", "code": "INVALID_RTF", "message": str(e)})


@router.post("/structure")
def parse_structure_endpoint(payload: StructureRequest):
    print(f"[Routing: Parse] Endpoint: /structure | Base64Length: {len(payload.pdf_base64)}")
    try:
        pdf_bytes = base64.b64decode(payload.pdf_base64)
    except (ValueError, TypeError) as e:
        return {
            "has_embedded_toc": False,
            "toc": [],
            "heading_candidates": [],
            "front_matter_page_range": None,
            "back_matter_page_range": None,
            "estimated_chapter_count": 0,
            "method": "none",
            "warnings": [f"invalid_base64_payload: {e!s}"],
        }
    return detect_structure(pdf_bytes)



@router.post("/pdf-tables")
def parse_pdf_tables_endpoint(payload: PdfTablesRequest):
    """Tables drawn with ruling lines, per page (roadmap 5b; parse/pdf_tables.py)."""
    print(f"[Routing: Parse] Endpoint: /pdf-tables | Base64Length: {len(payload.pdf_base64)}")
    try:
        pdf_bytes = base64.b64decode(payload.pdf_base64, validate=True)
    except (ValueError, TypeError) as e:
        return {"tables": [], "pages_scanned": 0, "page_count": 0, "truncated": False,
                "warnings": [f"invalid_base64_payload: {e!s}"]}
    result = detect_tables(pdf_bytes, payload.max_seconds)
    print(f"[Routing: Parse] /pdf-tables | Tables: {len(result['tables'])} | Pages: {result['pages_scanned']}/{result['page_count']}")
    return result


@router.post("/pdf-text")
def parse_pdf_text_endpoint(payload: StructureRequest):
    """Every line of every page, with its place, size and style (parse/pdf_text.py)."""
    try:
        pdf_bytes = base64.b64decode(payload.pdf_base64, validate=True)
    except (ValueError, TypeError) as e:
        return {"pages": [], "warnings": [f"invalid_base64_payload: {e!s}"]}
    result = read_pdf_text(pdf_bytes)
    print(f"[Routing: Parse] /pdf-text | Pages: {len(result['pages'])} | Lines: {sum(len(p['lines']) for p in result['pages'])}")
    return result


class FigureBox(BaseModel):
    page: int
    box: list[float]


class FiguresRequest(BaseModel):
    pdf_base64: str
    figures: list[FigureBox]


@router.post("/pdf-figures")
def parse_pdf_figures_endpoint(payload: FiguresRequest):
    """The chosen parts of pages as pictures (parse/pdf_figures.py)."""
    try:
        pdf_bytes = base64.b64decode(payload.pdf_base64, validate=True)
    except (ValueError, TypeError) as e:
        return {"figures": [], "warnings": [f"invalid_base64_payload: {e!s}"]}
    result = draw_figures(pdf_bytes, [f.model_dump() for f in payload.figures])
    print(f"[Routing: Parse] /pdf-figures | Figures: {len(result['figures'])}")
    return result
