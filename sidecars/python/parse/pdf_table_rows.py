"""
Rows and columns of a table drawn with only a few rules (docs/MATHS_AND_TABLES.md, 5b).

Many books rule only the head and foot of a table. PyMuPDF then finds the box, but puts every
body row between two rules in one row, and columns without a rule between them in one column
(FIPS 197, Table 3: "4 128 / 6 192 / 8 256" in one cell). Here the grid is read again from the
places of the words inside that box.

A wrong grid is worse than none, since it ties figures to the wrong names. So any doubt gives
None, and the table stays lines of text: a line with a single cell (a wrapped cell, a section
title, a diagram), two cells of one line in one column, a heading that is not clearly above a
column or that holds figures, or a first column that does not name its rows.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from statistics import median
from typing import Any

# In units of the text's height (about 1.2 times the type size).
SAME_LINE = 0.3  # baselines this close are one line
CELL_GAP = 0.32  # a wider space between words starts a new cell; a word space is about 0.2
COLUMN_GAP = 0.25  # the least clear strip between two columns, over all body lines
CLEARLY_ABOVE = 0.5  # share of the narrower of heading and column that must overlap
MAX_HEADER_LINES = 4
MIN_BODY_LINES = 2

_YEAR = re.compile(r"(?:19|20)\d\d")
_FIGURE = re.compile(r"[-+−–$€£(]*\d[\d.,]*[%)]*")


@dataclass
class Cell:
    x0: float
    x1: float
    text: str


@dataclass
class Line:
    y: float
    cells: list[Cell]


def read_lines(words: list[Any], height: float) -> list[Line]:
    """Words (x0, y0, x1, y1, text, ...) as lines of cells, top first."""
    rows: list[list[Any]] = []
    for w in sorted(words, key=lambda w: w[3]):
        if rows and w[3] - rows[-1][0][3] <= SAME_LINE * height:
            rows[-1].append(w)
        else:
            rows.append([w])
    lines = []
    for row in rows:
        cells: list[Cell] = []
        for w in sorted(row, key=lambda w: w[0]):
            if cells and w[0] - cells[-1].x1 <= CELL_GAP * height:
                cells[-1].text += " " + w[4]
                cells[-1].x1 = max(cells[-1].x1, w[2])
            else:
                cells.append(Cell(w[0], w[2], w[4]))
        lines.append(Line(median(w[3] for w in row), cells))
    return lines


def _columns(body: list[Line], height: float) -> list[tuple[float, float]] | None:
    """The strips the body's cells stand in, or None when two of them nearly touch."""
    strips: list[list[float]] = []
    for c in sorted((c for line in body for c in line.cells), key=lambda c: c.x0):
        if strips and c.x0 <= strips[-1][1]:
            strips[-1][1] = max(strips[-1][1], c.x1)
        elif strips and c.x0 - strips[-1][1] < COLUMN_GAP * height:
            return None
        else:
            strips.append([c.x0, c.x1])
    return [(a, b) for a, b in strips]


def _body_rows(body: list[Line], columns: list[tuple[float, float]]) -> list[list[str]] | None:
    rows = []
    for line in body:
        if len(line.cells) < 2:
            return None
        row = [""] * len(columns)
        for c in line.cells:
            i = next(i for i, (a, b) in enumerate(columns) if a <= c.x0 <= b)
            if row[i]:
                return None
            row[i] = c.text
        rows.append(row)
    return rows


def _header(head: list[Line], columns: list[tuple[float, float]]) -> list[str] | None:
    """One name for each column. A heading over several columns is repeated in each of them."""
    names: list[list[str]] = [[] for _ in columns]
    for line in head:
        taken: set[int] = set()
        for c in line.cells:
            over = []
            for i, (a, b) in enumerate(columns):
                shared = min(b, c.x1) - max(a, c.x0)
                if shared <= 0:
                    continue
                if shared < CLEARLY_ABOVE * min(b - a, c.x1 - c.x0):
                    return None
                over.append(i)
            if not over or taken.intersection(over):
                return None
            taken.update(over)
            for i in over:
                names[i].append(c.text)
    return [" ".join(n) for n in names]


def _is_figure(text: str) -> bool:
    return bool(text) and _FIGURE.fullmatch(text.split()[0]) is not None


def rebuild(words: list[Any], row_ends: list[float]) -> tuple[list[str], list[list[str]]] | None:
    """
    (headers, rows) read from the words inside a table's box, or None when in any doubt.
    `row_ends`: the bottom of each row PyMuPDF found. The first is the rule under the header;
    a header with rules inside it goes on to the second or third.
    """
    if not words:
        return None
    height = median(w[3] - w[1] for w in words)
    if height <= 0:
        return None
    lines = read_lines(words, height)
    for end in row_ends[:3]:
        head = [line for line in lines if line.y <= end + SAME_LINE * height]
        body = lines[len(head):]
        if not head or len(head) > MAX_HEADER_LINES or len(body) < MIN_BODY_LINES:
            return None
        # Figures in the heading, years aside: it is a first line of data (a 10-K shades every
        # second line), and the real headings are outside the box.
        if any(_is_figure(c.text) and not _YEAR.fullmatch(c.text) for line in head for c in line.cells):
            return None
        columns = _columns(body, height)
        if columns is None or len(columns) < 2:
            continue
        rows = _body_rows(body, columns)
        if rows is None:
            continue
        headers = _header(head, columns)
        if headers is None or sum(map(bool, headers)) < len(headers) - 1:
            continue
        named = sum(any(ch.isalpha() for ch in r[0]) for r in rows)
        figures = any(sum(_is_figure(r[i]) for r in rows) * 2 >= len(rows) for i in range(1, len(columns)))
        if named == len(rows) and figures:
            return headers, rows
    return None
