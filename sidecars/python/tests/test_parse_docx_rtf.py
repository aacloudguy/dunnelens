"""DOCX and RTF import (review session 44, chunk 3).

- DOCX text inside content controls (w:sdt: title pages, contents, form fields) was skipped.
- RTF {\\info} was cut at the first closing brace, so an author after the title was lost,
  and a title holding a nested group or an escape came out cut or raw.
"""
import copy
import io
import os
import sys
import time

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

from docx import Document
from docx.oxml import OxmlElement

from parse.routes import _parse_docx_sync, _parse_rtf_sync


def _docx_bytes(doc):
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def test_docx_reads_paragraphs_inside_content_controls():
    doc = Document()
    doc.add_heading("Chapter One", level=1)
    doc.add_paragraph("Before the control.")
    inner = doc.add_paragraph("Inside the content control.")
    doc.add_paragraph("After the control.")
    # Wrap the middle paragraph in <w:sdt><w:sdtContent>…</w:sdtContent></w:sdt>.
    sdt = OxmlElement("w:sdt")
    content = OxmlElement("w:sdtContent")
    sdt.append(content)
    inner._p.addprevious(sdt)
    content.append(inner._p)

    out = _parse_docx_sync(_docx_bytes(doc))
    texts = [b["text"] for b in out["blocks"] if "text" in b]
    assert texts == ["Chapter One", "Before the control.", "Inside the content control.", "After the control."]
    assert out["blocks"][0] == {"kind": "heading", "level": 1, "text": "Chapter One"}


def test_docx_keeps_order_of_tables_and_skips_empty_paragraphs():
    doc = Document()
    doc.add_paragraph("First.")
    doc.add_paragraph("")
    t = doc.add_table(rows=1, cols=2)
    t.cell(0, 0).text = "a"
    t.cell(0, 1).text = "b"
    doc.add_paragraph("Last.")
    out = _parse_docx_sync(_docx_bytes(doc))
    assert [b["kind"] for b in out["blocks"]] == ["paragraph", "table", "paragraph"]
    assert out["blocks"][1]["rows"] == [["a", "b"]]


def test_docx_large_document_is_linear():
    doc = Document()
    template = doc.add_paragraph("Paragraph text that repeats.")
    body = template._p.getparent()
    for _ in range(6000):
        body.append(copy.deepcopy(template._p))
    data = _docx_bytes(doc)
    started = time.monotonic()
    out = _parse_docx_sync(data)
    elapsed = time.monotonic() - started
    assert len(out["blocks"]) == 6001
    # The old lookup scanned every paragraph for each body element (36 million checks here).
    assert elapsed < 10, elapsed


def test_rtf_author_after_title_is_read():
    rtf = rb"{\rtf1\ansi{\info{\title The Long Road}{\author Ada Example}}Body text.\par}"
    out = _parse_rtf_sync(rtf)
    assert out["title"] == "The Long Road"
    assert out["author"] == "Ada Example"


def test_rtf_title_with_escape_and_nested_group():
    rtf = rb"{\rtf1\ansi{\info{\title Caf\'e9 {\i Society}}{\author Bo}}Body.\par}"
    out = _parse_rtf_sync(rtf)
    assert out["title"] == "Café Society"
    assert out["author"] == "Bo"


def test_rtf_without_info_uses_first_paragraph():
    out = _parse_rtf_sync(rb"{\rtf1\ansi First line.\par\par Second.\par}")
    assert out["author"] == "Unknown Author"
    assert out["title"].startswith("First line.")
