"""
Two repairs of a PDF's text that need the places of its letters (docs/PDF_IMPORT.md).

False spaces: after some joined letters ("fi", "ff") MuPDF puts a space that is not on the page,
"Defi cit", and two of them after three letters, "Offi  ce". The two halves then touch, which the
words on either side of a real space never do.

Large delimiters: TeX's extension font (CMEX) hangs its large brackets from a point above the
line they belong to, so they come as lines of their own and "GF(2⁸)" reads "( ) GF 2⁸". Each goes
back into the line beside it, if its partner is there too: a single large "{" belongs to all the
rows of a definition by cases, not to one of them. The pieces of taller brackets (⎡ ⎣) stay where they are.
"""

from __future__ import annotations

import re
from typing import Any

# The word at the end of the first half and at the start of the second: punctuation can be set in
# another style, and so stand in another span.
_LAST_LETTERS = re.compile(r"\w+$")
_SPLIT_LETTERS = re.compile(r"\w[\w ]*$")
_FIRST_LETTERS = re.compile(r"^\w+")
_JOINED_END = re.compile(r"(?:ff|fi|fl|[ﬀ-ﬄ])$")
MAYBE_SPLIT = re.compile(r"(?:ff|fi|fl) +\S")
# In units of the text's height. The thinnest real space is several times this.
_TOUCHING = 0.02

_EXTENSION_FONT = re.compile(r"(?:^|\+)(?:CM|MT|LM|EU|PX|TX|RM)\w*EX\d*(?:-\w+)?$", re.IGNORECASE)
_PARTNER = dict(zip("([{⟨⌊⌈", ")]}⟩⌋⌉", strict=True))
_DELIMITERS = frozenset([*_PARTNER, *_PARTNER.values()])
# How far below its own starting point a delimiter's line is, in units of its size: 0.81 for the
# smallest ("big") to 1.71 for the largest ("Bigg").
_NEAREST, _FARTHEST = 0.5, 1.9
_WORD_GAP = 0.15


def _touch(a: Any, b: Any) -> bool:
    """No gap between two words of one line, on a page set sideways too."""
    if abs(a[0] - b[0]) < 0.5 and abs(a[2] - b[2]) < 0.5:  # one above the other
        return bool(min(abs(b[1] - a[3]), abs(a[1] - b[3])) <= _TOUCHING * (b[2] - b[0]))
    return bool(abs(b[0] - a[2]) <= _TOUCHING * (b[3] - b[1]))


def join_split_words(words: list[Any]) -> tuple[list[Any], dict[str, str]]:
    """
    A page's words (x0, y0, x1, y1, text, block, line, ...) without false spaces, and what was
    joined: {"Defi cit": "Deficit"}.
    """
    out: list[Any] = []
    joined: dict[str, str] = {}
    split = ""  # the last word as the page's text has it, with its false spaces
    for w in words:
        last = out[-1] if out else None
        if (
            last is not None and _JOINED_END.search(last[4]) and tuple(last[5:7]) == tuple(w[5:7])
            and _touch(last, w)
        ):
            start, whole, end = _SPLIT_LETTERS.search(split), _LAST_LETTERS.search(last[4]), _FIRST_LETTERS.search(w[4])
            if start and whole and end:
                joined[f"{start.group()} {end.group()}"] = whole.group() + end.group()
            split = f"{split} {w[4]}"
            out[-1] = (min(last[0], w[0]), min(last[1], w[1]), max(last[2], w[2]), max(last[3], w[3]), last[4] + w[4], *last[5:])
        else:
            split = w[4]
            out.append(w)
    return out, joined


def join_in(text: str, joined: dict[str, str]) -> str:
    """The text with those words whole. Longest first: a word can be split twice."""
    for split in sorted(joined, key=len, reverse=True):
        pattern = " +".join(map(re.escape, split.split(" ")))
        text = re.sub(rf"(?<!\w){pattern}(?!\w)", joined[split], text)
    return text


# A delimiter with the line and the span it came in.
_Loose = tuple[dict[str, Any], dict[str, Any], dict[str, Any]]


def _is_delimiter(font: str, char: str) -> bool:
    return char in _DELIMITERS and _EXTENSION_FONT.search(font) is not None


def has_delimiters(lines: list[dict[str, Any]]) -> bool:
    return any(_is_delimiter(s["font"], c) for ln in lines for s in ln["spans"] for c in s["text"].strip())


def _baseline(line: dict[str, Any]) -> float:
    main = max(line["spans"], key=lambda s: (s["size"], len(s["chars"])))
    return float(main["origin"][1])


def _host(lines: list[dict[str, Any]], char: dict[str, Any], size: float) -> dict[str, Any] | None:
    """The nearest line below the delimiter's starting point that reaches it from the side."""
    x0, _, x1, _ = char["bbox"]
    best, best_drop = None, _FARTHEST
    for ln in lines:
        drop = (_baseline(ln) - char["origin"][1]) / size
        if _NEAREST <= drop < best_drop and ln["bbox"][0] - size <= x1 and x0 <= ln["bbox"][2] + size:
            best, best_drop = ln, drop
    return best


def _insert(line: dict[str, Any], char: dict[str, Any], size: float) -> None:
    """Puts the delimiter between the letters on its two sides, with spaces only where gaps are."""
    x0, _, x1, _ = char["bbox"]
    middle = (x0 + x1) / 2
    before: list[dict[str, Any]] = []
    after: list[dict[str, Any]] = []
    for s in line["spans"]:
        left = [c for c in s["chars"] if (c["bbox"][0] + c["bbox"][2]) / 2 <= middle]
        right = [c for c in s["chars"] if (c["bbox"][0] + c["bbox"][2]) / 2 > middle]
        if left:
            before.append({**s, "chars": left})
        if right:
            after.append({**s, "chars": right})
    # Spaces at the gap are dropped, then said again by what the page shows.
    while before and before[-1]["chars"][-1]["c"].isspace():
        before[-1]["chars"].pop()
        if not before[-1]["chars"]:
            before.pop()
    while after and after[0]["chars"][0]["c"].isspace():
        after[0]["chars"].pop(0)
        if not after[0]["chars"]:
            after.pop(0)
    chars = [char]
    if before and x0 - before[-1]["chars"][-1]["bbox"][2] > _WORD_GAP * size:
        chars.insert(0, {**char, "c": " "})
    if after and after[0]["chars"][0]["bbox"][0] - x1 > _WORD_GAP * size:
        chars.append({**char, "c": " "})
    base = _baseline(line)
    model = max(line["spans"], key=lambda s: (s["size"], len(s["chars"])))
    own = {**model, "flags": model["flags"] & ~1, "chars": chars, "origin": (x0, base)}
    line["spans"] = [*before, own, *after]
    box = line["bbox"]
    line["bbox"] = (min(box[0], x0), box[1], max(box[2], x1), box[3])


def _pairs(loose: list[_Loose]) -> list[_Loose]:
    """Those that open and close on one height, in the order they stand."""
    out: list[_Loose] = []
    opened: list[_Loose] = []
    for item in sorted(loose, key=lambda i: (round(i[2]["origin"][1]), i[2]["bbox"][0])):
        char = item[2]
        if opened and abs(opened[-1][2]["origin"][1] - char["origin"][1]) > 1:
            opened = []
        if char["c"] in _PARTNER:
            opened.append(item)
        elif opened and _PARTNER[opened[-1][2]["c"]] == char["c"]:
            out += [opened.pop(), item]
    return out


def place_delimiters(lines: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """
    Lines of ``get_text("rawdict")`` with each large delimiter in the line it belongs to, as
    lines of ``get_text("dict")``. One without a partner, or with no line beside it, stays where it was.
    """
    loose: list[_Loose] = []
    for ln in lines:
        if ln["dir"][0] < 0.98:
            continue
        for s in ln["spans"]:
            loose += [(ln, s, c) for c in s["chars"] if _is_delimiter(s["font"], c["c"])]
    taken = {id(c) for _, _, c in loose}
    hosts = [
        ln for ln in lines
        if ln["dir"][0] >= 0.98 and any(not c["c"].isspace() and id(c) not in taken for s in ln["spans"] for c in s["chars"])
    ]
    for home, span, char in _pairs(loose):
        others = [ln for ln in hosts if ln is not home]
        host = _host(others, char, span["size"])
        if host is None:
            continue
        for s in home["spans"]:
            s["chars"] = [c for c in s["chars"] if c is not char]
        home["spans"] = [s for s in home["spans"] if s["chars"]]
        _insert(host, char, span["size"])
    out: list[dict[str, Any]] = []
    for ln in lines:
        spans = [{**s, "text": "".join(c["c"] for c in s["chars"])} for s in ln["spans"]]
        if any(s["text"].strip() for s in spans):
            out.append({**ln, "spans": spans})
    return out
