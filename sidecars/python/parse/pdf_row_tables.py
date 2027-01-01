"""
Tables of figures with a rule between their rows (docs/MATHS_AND_TABLES.md, 5b).

Reports often draw a thin rule under the headings and under each row, all of one width, and
nothing between the columns. PyMuPDF's ``find_tables`` then sees no table, or one with its columns
merged. Two such tables can stand side by side: each has rules of its own width, so each is read
by itself.

Between two rules stands one row: a label, then figures. What stands above the first rule is the
headings. A group title ("Scenario One") is known by the wider space below it, and is taken only
if the titles together cover every column of figures once. Any doubt gives no table, and the
lines stay text.
"""

from __future__ import annotations

from collections.abc import Callable
from itertools import pairwise
from statistics import median
from typing import Any

from .pdf_figure_tables import FigureTable, Rule, _is_figure, _is_year, _join_signs
from .pdf_table_rows import Cell, Line, read_lines

SAME_WIDTH = 1.5  # points: rules of one table begin and end together
# In units of the text's height.
MAX_ROW = 2.6  # between two rules with one row in it
MIN_ROW = 0.7
HEADING_LINE_GAP = 1.35  # between the lines of one heading
TITLE_GAP = 2.0  # between a group's title and the headings under it, at most
OVER = 0.5  # share of the narrower of heading and column that must overlap
MAX_HEADING_LINES = 12


def _runs(rules: list[Rule], height: float) -> list[list[Rule]]:
    """Rules of one width that follow each other a row apart."""
    out: list[list[Rule]] = []
    for rule in sorted(rules, key=lambda r: (round(r.x0), round(r.x1), r.y)):
        last = out[-1][-1] if out else None
        if (
            last is not None and abs(last.x0 - rule.x0) <= SAME_WIDTH and abs(last.x1 - rule.x1) <= SAME_WIDTH
            and MIN_ROW * height <= rule.y - last.y <= MAX_ROW * height
        ):
            out[-1].append(rule)
        else:
            out.append([rule])
    return [run for run in out if len(run) >= 2]


def _is_row(line: Line) -> bool:
    label, *rest = line.cells
    return (
        bool(rest) and any(ch.isalpha() for ch in label.text) and not _is_figure(label.text)
        and all(_is_figure(c.text) for c in rest)
    )


def _body(run: list[Rule], lines: list[Line], height: float) -> list[Line] | None:
    """One row between each two rules, and the last row below the last rule if there is one."""
    rows: list[Line] = []
    for a, b in pairwise(run):
        inside = [line for line in lines if a.y < line.y - 0.4 * height and line.y - 0.4 * height < b.y]
        if len(inside) != 1:
            return None
        rows += inside
    pitch = median(b.y - a.y for a, b in pairwise(run))
    below = [line for line in lines if run[-1].y < line.y - 0.4 * height and line.y <= run[-1].y + 2.6 * pitch]
    if below and below[0].y <= run[-1].y + 1.6 * pitch and len(below[0].cells) == len(rows[0].cells) and _is_row(below[0]):
        if len(below) > 1 and _is_row(below[1]):
            return None  # the table goes on without rules
        rows.append(below[0])
    return rows if all(_is_row(r) and len(r.cells) == len(rows[0].cells) for r in rows) else None


def _over(cell: tuple[float, float], columns: list[tuple[float, float]]) -> list[int]:
    a, b = cell
    return [k for k, (x0, x1) in enumerate(columns) if min(b, x1) - max(a, x0) >= OVER * min(b - a, x1 - x0)]


def _headings(above: list[Line], first: Rule, columns: list[tuple[float, float]], height: float) -> tuple[list[str], float] | None:
    """The name of each column, the labels' too, and the top of the headings."""
    blocks: list[list[Line]] = [[]]
    y = first.y
    for line in reversed(above):
        gap = y - line.y
        if gap > (HEADING_LINE_GAP if len(blocks[0]) != 0 else 1.0) * height:
            # A wider space: a group's title above whole headings, once, or the end.
            if len(blocks) == 2 or not blocks[0] or gap > TITLE_GAP * height:
                break
            blocks.append([])
        blocks[-1].insert(0, line)
        y = line.y
        if sum(map(len, blocks)) > MAX_HEADING_LINES:
            return None
    own, titles = blocks[0], blocks[1] if len(blocks) == 2 else []
    if not own or any(_is_figure(c.text) and not _is_year(c.text) for line in own + titles for c in line.cells):
        return None
    names = [""] * len(columns)
    for line in own:
        for c in line.cells:
            at = _over((c.x0, c.x1), columns)
            if len(at) != 1:
                return None
            names[at[0]] = f"{names[at[0]]} {c.text}".strip()
    if not all(names[1:]):
        return None
    top = own[0].y
    stacks: list[list[Cell]] = []
    for line in titles:
        for c in line.cells:
            near = [s for s in stacks if any(min(c.x1, o.x1) > max(c.x0, o.x0) for o in s)]
            if len(near) > 1:
                return None
            if near:
                near[0].append(c)
            else:
                stacks.append([c])
    covered: list[int] = []
    for stack in stacks:
        at = _over((min(c.x0 for c in stack), max(c.x1 for c in stack)), columns)
        if len(at) < 2:
            covered = []
            break
        covered += at
    if stacks and sorted(covered) == list(range(1, len(columns))):
        for stack in stacks:
            for k in _over((min(c.x0 for c in stack), max(c.x1 for c in stack)), columns):
                names[k] = f"{' '.join(c.text for c in stack)} {names[k]}"
        top = titles[0].y
    elif len(set(names[1:])) < len(names) - 1:
        return None  # the headings alone do not tell the columns apart
    return names, top - height


def find_row_tables(words: list[Any], get_rules: Callable[[], list[Rule]]) -> list[FigureTable]:
    """
    The tables among a page's words (x0, y0, x1, y1, text, ...), outside any table already found.
    `get_rules` is called only on a page with lines that end in figures: reading drawings is slow.
    """
    if not words:
        return []
    page_height = median(w[3] - w[1] for w in words)
    if page_height <= 0 or sum(1 for w in words if _is_figure(w[4])) < 2:
        return []
    tables: list[FigureTable] = []
    for run in _runs(get_rules(), page_height):
        x0, x1 = run[0].x0, run[0].x1
        own = [w for w in words if x0 - 2 <= (w[0] + w[2]) / 2 <= x1 + 2]
        # A table's type is often smaller than the page's, and its gaps are measured by its own.
        inside = [w[3] - w[1] for w in own if run[0].y < (w[1] + w[3]) / 2 < run[-1].y]
        if not inside:
            continue
        height = median(inside)
        lines = read_lines(own, height)
        for line in lines:
            line.cells = _join_signs(line.cells)
        rows = _body(run, lines, height)
        if rows is None or (len(rows) < 3 and len(rows[0].cells) < 3):
            continue
        if any(line.cells[0].x0 < x0 - 2 or line.cells[-1].x1 > x1 + 2 for line in rows):
            continue  # words that run past the rules are not in this table alone
        columns = [
            (min(r.cells[k].x0 for r in rows), max(r.cells[k].x1 for r in rows)) for k in range(len(rows[0].cells))
        ]
        if any(b[0] <= a[1] for a, b in pairwise(columns)):
            continue
        found = _headings([line for line in lines if line.y <= run[0].y + 0.3 * height], run[0], columns, height)
        if found is None:
            continue
        names, top = found
        tables.append(FigureTable(names, [[c.text for c in r.cells] for r in rows], (x0, top, x1, rows[-1].y)))
    return tables
