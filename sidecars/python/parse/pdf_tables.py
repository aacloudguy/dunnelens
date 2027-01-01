"""
PDF table detection (roadmap 5b, docs/MATHS_AND_TABLES.md).

PDF text comes from pdf_text.py; this module only finds where the tables are and what their
cells say, with PyMuPDF's ``page.find_tables()`` (the default "lines" strategy: tables drawn
with ruling lines or cell borders). Node replaces the lines inside each table's box with one
table block and keeps those lines verbatim as the block's ``sourceText``.

Tables of figures with rules only under their headings, such as financial statements, are found
by pdf_figure_tables.py, those with a rule between their rows by pdf_row_tables.py. Tables laid
out with spaces only (no rules) are not found: the "text" strategy cuts prose into false tables,
so it is not used.

A table printed sideways is found with its rows as columns, and its grid is turned as it is read.

Coordinates are returned in PDF user space (origin bottom-left), as pdf_text.py and pdfjs give
each line's start, so Node can compare them without knowing the page's crop box.
"""

from __future__ import annotations

import re
import time
from typing import Any

from .pdf_figure_tables import find_figure_tables, page_rules
from .pdf_glyphs import join_in, join_split_words
from .pdf_open import MARKS, open_pdf, pymupdf
from .pdf_row_tables import find_row_tables
from .pdf_table_rows import rebuild

# A detected grid is kept only when it looks like a table, not ruled prose or a form.
MIN_ROWS = 2  # header row included
MIN_COLS = 2
MIN_FILL = 0.6  # share of non-empty cells
MAX_MEAN_CELL_CHARS = 80
MAX_LONG_CELL_SHARE = 0.25  # cells over LONG_CELL_CHARS
LONG_CELL_CHARS = 120
# Cells holding several separate numbers mean PyMuPDF merged columns or rows ("Services 70.8%
# 71.7% 69.7%"): the text lines read better than such a grid.
MAX_MERGED_NUMBER_SHARE = 0.2
# Time budget: about 10 pages a second on an 8 GB M1, so 0.5 s a page leaves room.
SECONDS_PER_PAGE = 0.5
MIN_SECONDS = 60.0
MAX_SECONDS = 900.0

_NUMBER = re.compile(r"(?<![\w.,])[-+−$€£(]?\d[\d.,]*%?\)?(?![\w.,])")

# A first row of numbers or hex bytes is data, not a header (FIPS 197's state matrices).
_DATA_CELL = re.compile(r"[-+−$€£(]?[\d.,%)]+|[0-9a-fA-F]{2}")


# Joined letters come as letters, as in pdf_text.py, so that "Deficit" is found in a table too.
_LIGATURES = str.maketrans({"ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl"})


def _clean(cell: Any) -> str:
    return " ".join(str(cell).translate(_LIGATURES).split()) if cell is not None else ""


_SPLIT_BEFORE = re.compile(r"(\w+) ((?:ff|fi|fl)\w*)")


def _whole_words(cell: str, known: set[str]) -> str:
    """
    In a table set sideways, find_tables also puts a space before joined letters: "Tari ffs".
    It goes only if the whole word stands on the page and its second half does not.
    """
    def join(m: re.Match[str]) -> str:
        whole = m.group(1) + m.group(2)
        return whole if whole in known and m.group(2) not in known else m.group(0)

    return _SPLIT_BEFORE.sub(join, cell)


def _drop_empty(grid: list[list[str]]) -> list[list[str]]:
    rows = [r for r in grid if any(r)]
    if not rows:
        return []
    width = max(len(r) for r in rows)
    rows = [r + [""] * (width - len(r)) for r in rows]
    keep = [c for c in range(width) if any(r[c] for r in rows)]
    return [[r[c] for c in keep] for r in rows]


def _is_checklist(grid: list[list[str]]) -> bool:
    """Every row and column named, and in the cells only ticks, crosses or nothing."""
    marks = [c for row in grid[1:] for c in row[1:] if c]
    return (
        len(marks) >= 2 and len(grid[0]) >= 3
        and all(grid[0][1:]) and all(row[0] for row in grid[1:])
        and all(c in MARKS for c in marks) and not any(c in MARKS for c in grid[0] if c)
    )


def _turned(page: Any, tab: Any) -> int:
    """1 if the table's text runs up the page, -1 if down, 0 if across or mixed."""
    weight = {1: 0, -1: 0, 0: 0}
    for block in page.get_text("dict", clip=tab.bbox, flags=0)["blocks"]:
        for line in block.get("lines", []):
            dx, dy = line["dir"]
            way = 0 if abs(dx) > 0.02 else (1 if dy < 0 else -1)
            weight[way] += sum(len(s["text"].strip()) for s in line["spans"])
    best = max(weight, key=lambda w: weight[w])
    return best if weight[best] > 0.9 * sum(weight.values()) else 0


def _turn(grid: list[list[str]], way: int) -> list[list[str]]:
    """The grid as it is read: text running up the page has its top row in the first column."""
    columns = [list(c) for c in zip(*grid, strict=True)]
    return [c[::-1] for c in columns] if way == 1 else columns[::-1]


def table_quality(grid: list[list[str]]) -> str | None:
    """None when the grid looks like a table, else the reason it was rejected."""
    if len(grid) < MIN_ROWS:
        return "too_few_rows"
    if len(grid[0]) < MIN_COLS:
        return "too_few_columns"
    cells = [c for r in grid for c in r]
    filled = [c for c in cells if c]
    if len(filled) / len(cells) < MIN_FILL and not _is_checklist(grid):
        return "sparse"
    if sum(len(c) for c in filled) / len(filled) > MAX_MEAN_CELL_CHARS:
        return "prose"
    if sum(1 for c in filled if len(c) > LONG_CELL_CHARS) / len(filled) > MAX_LONG_CELL_SHARE:
        return "prose"
    merged = sum(1 for c in filled if len(_NUMBER.findall(c)) >= 2)
    if merged / len(filled) > MAX_MERGED_NUMBER_SHARE:
        return "merged_columns"
    return None


def split_header(grid: list[list[str]], external_header: list[str] | None) -> tuple[list[str], list[list[str]]]:
    """(headers, rows). A first row that is all numbers or hex bytes stays a data row."""
    if external_header:
        return external_header, grid
    first = grid[0]
    if any(first) and all(not c or _DATA_CELL.fullmatch(c) for c in first):
        return [], grid
    return first, grid[1:]


def _inside(word: Any, box: Any) -> bool:
    x0, y0, x1, y1 = box
    return bool(x0 <= (word[0] + word[2]) / 2 <= x1 and y0 <= (word[1] + word[3]) / 2 <= y1)


def _read_again(page_words: list[Any], tab: Any) -> tuple[list[str], list[list[str]]] | None:
    """The table's grid from its words' places, when its few rules gave merged cells."""
    words = [w for w in page_words if _inside(w, tab.bbox)]
    found = rebuild(words, [row.bbox[3] for row in tab.rows])
    if found is None or table_quality([found[0], *found[1]]) not in (None, "merged_columns"):
        return None
    return found


def _page_tables(page: Any) -> list[dict[str, Any]]:
    if page.rotation:  # as pdf_text.py: one space for text and boxes
        page.set_rotation(0)
    out: list[dict[str, Any]] = []
    to_pdf = ~page.transformation_matrix
    boxes: list[Any] = []
    page_words, joined = join_split_words(
        page.get_text("words", flags=pymupdf.TEXTFLAGS_WORDS & ~pymupdf.TEXT_PRESERVE_LIGATURES)
    )

    known = {part for w in page_words for part in re.findall(r"\w+", w[4])}

    def cell_text(cell: Any) -> str:
        return _whole_words(join_in(_clean(cell), joined), known)

    def add(box: Any, headers: list[str], rows: list[list[str]]) -> None:
        boxes.append(box)
        rect = (pymupdf.Rect(box) * to_pdf).normalize()
        out.append({
            "page": page.number + 1,
            "bbox": [round(rect.x0, 2), round(rect.y0, 2), round(rect.x1, 2), round(rect.y1, 2)],
            "headers": headers,
            "rows": rows,
        })

    for tab in page.find_tables().tables:
        external = None
        way = _turned(page, tab)
        if tab.header is not None and tab.header.external and not way:
            external = [cell_text(n) for n in tab.header.names]
        grid = _drop_empty([[cell_text(c) for c in row] for row in tab.extract()])
        if way and grid:
            grid = _turn(grid, way)
        if external is not None:
            # Header cells are only kept when they line up with the body's columns.
            external = external if grid and len(external) == len(grid[0]) and any(external) else None
        whole = ([external] if external else []) + grid
        reason = table_quality(whole) if whole else "empty"
        if reason == "merged_columns" and external is None and not way:
            again = _read_again(page_words, tab)
            if again is None:
                continue
            headers, rows = again
        elif reason is not None:
            continue
        else:
            headers, rows = split_header(grid, external)
        add(tab.bbox, headers, rows)
    rules: list[Any] = []

    def get_rules() -> list[Any]:  # read once, and only for a page that needs them
        if not rules:
            rules.append(page_rules(page))
        return rules[0]  # type: ignore[no-any-return]

    for find in (find_row_tables, find_figure_tables):
        words = [w for w in page_words if not any(_inside(w, box) for box in boxes)]
        for t in find(words, get_rules):
            add(t.box, t.headers, t.rows)
    return out


def budget_for(page_count: int) -> float:
    return min(MAX_SECONDS, max(MIN_SECONDS, page_count * SECONDS_PER_PAGE))


def detect_tables(pdf_bytes: bytes, max_seconds: float | None = None) -> dict[str, Any]:
    """
    Returns {"tables": [{page, bbox, headers, rows}], "pages_scanned": int, "page_count": int,
    "truncated": bool, "warnings": [str]}. bbox is [x0, y0, x1, y1] in PDF user space.
    Stops scanning when max_seconds (default: budget_for(page count)) is used up
    (truncated: true).
    """
    result: dict[str, Any] = {"tables": [], "pages_scanned": 0, "page_count": 0, "truncated": False, "warnings": []}
    if hasattr(pymupdf, "no_recommend_layout"):
        pymupdf.no_recommend_layout()
    doc, problem = open_pdf(pdf_bytes)
    if doc is None:
        result["warnings"].append(problem)
        return result
    try:
        result["page_count"] = doc.page_count
        budget = budget_for(doc.page_count) if max_seconds is None else max(1.0, max_seconds)
        deadline = time.monotonic() + budget
        for page_no in range(doc.page_count):
            page = doc[page_no]
            if time.monotonic() > deadline:
                result["truncated"] = True
                result["warnings"].append("time_budget_exhausted")
                break
            try:
                result["tables"].extend(_page_tables(page))
            except Exception as e:  # one bad page must not lose the rest
                result["warnings"].append(f"page_{page.number + 1}_failed: {type(e).__name__}")
            result["pages_scanned"] += 1
        return result
    finally:
        doc.close()
