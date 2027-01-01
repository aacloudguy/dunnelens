"""
Tables of figures with rules only under their headings (docs/MATHS_AND_TABLES.md, 5b).

Financial statements have no grid: PyMuPDF's ``find_tables`` sees nothing. But each column
heading stands on a thin rule of its own, and a heading over several columns ("Years ended") on
a rule as wide as those columns. So the rows come from the places of the words, and the headings
from the rules. Headings are never guessed from their places alone: that gave a group's title to
its middle column.

Only lines of the form "label, figures" count, at least two of them with two or more figures.
Any doubt gives no table, and the lines stay text: a column without a heading on a rule, a
figure in a heading, two figures of a line in one column, words between headings and figures.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass
from itertools import pairwise
from statistics import median
from typing import Any

from .pdf_table_rows import Cell, Line, read_lines

# In units of the text's height, as in pdf_table_rows.py.
ROW_GAP = 4.0  # the most between two rows (statements leave a blank line between groups)
HEADING_LINE_GAP = 1.5  # between the lines of one heading
HEADING_DEPTH = 14.0  # how far above the first row its headings' rules may be
WRAPPED = 1.2  # a label this close to the next row goes on there ...
ROW_LEADING = 1.4  # ... if the table's rows are at least this far apart

_NOTE = r"(?:\s?\(\d\))?"
_FIGURE = re.compile(
    r"[-+−–$€£(\s]*\d[\d.,]*(?:\s?[%)])*" + _NOTE + r"|[—–-]|\$\s?[—–-]\s?%?|[—–-]\s?%"
)
_YEAR = re.compile(r"(?:19|20)\d\d")
_MARK = re.compile(r"\(\d\)|[*†‡]")
_OPENS = {"$", "€", "£", "(", "$("}
_CLOSES = {"%", ")", ")%"}


@dataclass
class Rule:
    y: float
    x0: float
    x1: float


@dataclass
class FigureTable:
    headers: list[str]
    rows: list[list[str]]
    box: tuple[float, float, float, float]  # as the words: origin top left


def _is_figure(text: str) -> bool:
    return _FIGURE.fullmatch(text) is not None


def _is_year(text: str) -> bool:
    return _YEAR.fullmatch(text) is not None


def _is_data(line: Line) -> bool:
    """A label and two or more figures. A line of years is a heading, not data."""
    label, *rest = line.cells
    return (
        len(rest) >= 2
        and (any(ch.isalpha() for ch in label.text) or _is_year(label.text))
        and all(_is_figure(c.text) for c in rest)
        and not all(_is_year(c.text) for c in rest)
    )


def _join_signs(cells: list[Cell]) -> list[Cell]:
    """"$" and "%" are set at the column's edges, away from their figure."""
    out: list[Cell] = []
    for c in cells:
        if out and out[-1].text in _OPENS:
            out[-1] = Cell(out[-1].x0, c.x1, f"{out[-1].text} {c.text}")
        elif out and c.text in _CLOSES:
            out[-1] = Cell(out[-1].x0, c.x1, out[-1].text + c.text)
        else:
            out.append(c)
    return out


def _join_marks(lines: list[Line], height: float) -> list[Line]:
    """A raised note mark is read as a line of its own: it belongs to the label just below."""
    out: list[Line] = []
    for line in lines:
        mark = out[-1] if out else None
        if mark is not None and len(mark.cells) == 1 and _MARK.fullmatch(mark.cells[0].text):
            label = line.cells[0]
            if line.y - mark.y <= 0.6 * height and 0 <= mark.cells[0].x0 - label.x1 <= height:
                line.cells[0] = Cell(label.x0, mark.cells[0].x1, f"{label.text} {mark.cells[0].text}")
                out.pop()
        out.append(line)
    return out


def page_rules(page: Any) -> list[Rule]:
    """The page's thin horizontal rules, the pieces of one rule joined."""
    found = set()
    for d in page.get_drawings():
        r = d["rect"]
        if r.height <= 2 and r.width > 8:
            found.add((round(r.y0, 1), round(r.x0, 1), round(r.x1, 1)))
    rules: list[Rule] = []
    for y, x0, x1 in sorted(found):
        last = rules[-1] if rules else None
        if last is not None and abs(last.y - y) <= 0.6 and x0 - last.x1 <= 0.6:
            last.x1 = max(last.x1, x1)
        else:
            rules.append(Rule(y, x0, x1))
    return rules


def _run_end(lines: list[Line], start: int, height: float) -> int:
    """The last data line of the table that starts at `start`. Labels alone may stand between."""
    last = start
    right = lines[start].cells[-1].x1
    for i in range(start + 1, len(lines)):
        line = lines[i]
        if line.y - lines[i - 1].y > ROW_GAP * height:
            break
        if _is_data(line):
            last = i
            right = max(right, line.cells[-1].x1)
        elif len(line.cells) != 1 or line.cells[0].x0 >= lines[start].cells[1].x0 or line.cells[0].x1 > right:
            break
    return last


def _columns(data: list[Line]) -> list[tuple[float, float]]:
    strips: list[list[float]] = []
    for c in sorted((c for line in data for c in line.cells[1:]), key=lambda c: c.x0):
        if strips and c.x0 <= strips[-1][1]:
            strips[-1][1] = max(strips[-1][1], c.x1)
        else:
            strips.append([c.x0, c.x1])
    return [(a, b) for a, b in strips]


def _rows(run: list[Line], columns: list[tuple[float, float]], height: float) -> list[list[str]] | None:
    data = [line for line in run if _is_data(line)]
    leading = median(b.y - a.y for a, b in pairwise(data))
    rows: list[list[str]] = []
    for i, line in enumerate(run):
        row = [line.cells[0].text] + [""] * len(columns)
        for c in line.cells[1:]:
            k = next(k for k, (a, b) in enumerate(columns) if a <= c.x0 <= b) + 1
            if row[k]:
                return None
            row[k] = c.text
        above = run[i - 1] if i else None
        if (
            above is not None and len(above.cells) == 1
            and line.y - above.y <= WRAPPED * height and leading >= ROW_LEADING * height
        ):
            row[0] = f"{rows.pop()[0]} {row[0]}"
        rows.append(row)
    return rows


def _headings(
    lines: list[Line], start: int, columns: list[tuple[float, float]], rules: list[Rule], height: float,
) -> tuple[list[str], list[str], float] | None:
    """(names: of the labels, then of each column; section titles above the first figures, top of the headings)."""
    before = lines[:start]
    first = lines[start].y - height
    floor = max((line.y for line in before if _is_data(line)), default=0.0)  # the table above
    near = [
        r for r in rules
        if floor + 0.3 * height < r.y <= first + 0.5 * height and r.y >= first - HEADING_DEPTH * height
    ]

    def over(rule: Rule) -> list[int]:
        return [
            k for k, (a, b) in enumerate(columns)
            if min(rule.x1, b) - max(rule.x0, a) >= 0.5 * (b - a)
        ]

    own: list[Rule] = []
    for k in range(len(columns)):
        mine = [r for r in near if over(r) == [k]]
        if not mine:
            return None
        own.append(max(mine, key=lambda r: r.y))
    base = own[0].y
    if any(abs(r.y - base) > 1 for r in own):
        return None

    titles = []
    for line in before:
        if line.y > base + 0.6 * height:
            if len(line.cells) > 1 or line.cells[0].x1 >= columns[0][0]:
                return None
            titles.append(line.cells[0].text)

    top = base
    used: set[int] = set()

    def standing_on(rule: Rule) -> str:
        """The words on this rule, inside its width, up to the next rule, a gap or a figure."""
        nonlocal top
        lid = max(
            (r.y for r in near if r.y < rule.y - 1 and min(r.x1, rule.x1) - max(r.x0, rule.x0) > 2),
            default=floor,
        )
        y = rule.y
        words: list[str] = []
        for line in reversed(before):
            if line.y > rule.y + 1.5:
                continue
            if line.y <= lid + 1.5 or y - line.y > HEADING_LINE_GAP * height:
                break
            cells = [c for c in line.cells if min(c.x1, rule.x1) > max(c.x0, rule.x0)]
            if not cells:
                continue
            if any(c.x0 < rule.x0 - 3 or c.x1 > rule.x1 + 3 for c in cells):
                break  # a sentence across the page
            if any(_is_figure(c.text) and not _is_year(c.text) for c in cells):
                break  # the last line of the table above
            used.update(map(id, cells))
            words.insert(0, " ".join(c.text for c in cells))
            y = line.y
            top = min(top, y - 0.6 * height)
        return " ".join(words)

    names = [standing_on(r) for r in own]
    if not all(names):
        return None
    for rule in sorted((r for r in near if r.y < base - 1 and len(over(r)) > 1), key=lambda r: -r.y):
        title = standing_on(rule)
        if title:
            for k in over(rule):
                names[k] = f"{title} {names[k]}"
    if len(set(names)) < len(names) and all(names.count(n) > 1 for n in names):
        return None  # a group's title is missing: the headings do not tell the columns apart
    # What else stands beside the headings names the labels ("Year"), or the grid would hide it.
    corner = []
    for line in before:
        if top < line.y <= base + 0.6 * height:
            for c in line.cells:
                if id(c) in used:
                    continue
                if c.x1 >= columns[0][0]:
                    return None
                corner.append(c.text)
    return [" ".join(corner), *names], titles, top


def find_figure_tables(words: list[Any], get_rules: Callable[[], list[Rule]]) -> list[FigureTable]:
    """
    The tables among a page's words (x0, y0, x1, y1, text, ...), outside any table already found.
    `get_rules` is called only on a page with lines of figures: reading the drawings is slow.
    """
    if not words:
        return []
    height = median(w[3] - w[1] for w in words)
    if height <= 0:
        return []
    lines = read_lines(words, height)
    for line in lines:
        line.cells = _join_signs(line.cells)
    lines = _join_marks(lines, height)
    tables: list[FigureTable] = []
    rules: list[Rule] | None = None
    i = 0
    while i < len(lines):
        if not _is_data(lines[i]):
            i += 1
            continue
        end = _run_end(lines, i, height)
        run = lines[i:end + 1]
        data = [line for line in run if _is_data(line)]
        start, i = i, end + 1
        if len(data) < 2:
            continue
        columns = _columns(data)
        if len(columns) < 2 or max(line.cells[0].x1 for line in data) >= columns[0][0]:
            continue
        rows = _rows(run, columns, height)
        if rows is None:
            continue
        rules = get_rules() if rules is None else rules
        found = _headings(lines, start, columns, rules, height)
        if found is None:
            continue
        names, titles, top = found
        blank = [""] * len(columns)
        left = min(line.cells[0].x0 for line in run)
        right = max(c.x1 for line in run for c in line.cells)
        tables.append(FigureTable(names, [[t, *blank] for t in titles] + rows, (left, top, right, run[-1].y)))
    return tables
