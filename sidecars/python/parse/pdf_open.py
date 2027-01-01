"""
Opening a PDF for reading its text, with two repairs.

Some PDFs draw a ligature ("fi", "fl", "ffi") but tell text readers that the glyph is a single
"f": FIPS 197 says "specifed" and "offcial" to every program that copies its text. The font's
own encoding still names the glyph, so the wrong entry in its ToUnicode table is corrected in
memory before anything is read. The file is never changed.

TeX's extension font names its large brackets only inside the font program ("parenleftbig"), and
its ToUnicode table is missing or wrong: FIPS 197 calls a "(" unknown and a large "{" a "(". The
names are put into the table.

A picture font keeps its tick under some other sign's code: a report's table of ticks reads "%".
For the fonts in ``_MARK_FONTS`` the ticks and crosses are named in the same way.
"""

from __future__ import annotations

import contextlib
import re
from typing import Any

try:
    import pymupdf
except ImportError:
    pymupdf = None  # type: ignore[assignment]  # optional dependency

LIGATURES = {
    "ff": "ff", "fi": "fi", "fl": "fl", "ffi": "ffi", "ffl": "ffl",
    "f_f": "ff", "f_i": "fi", "f_l": "fl", "f_f_i": "ffi", "f_f_l": "ffl",
}

_SIDES = {"left": 0, "right": 1}
_BRACKETS = {"paren": "()", "bracket": "[]", "brace": "{}", "angbracket": "⟨⟩", "floor": "⌊⌋", "ceiling": "⌈⌉"}
# The pieces of tall brackets: top, middle, bottom and the part that repeats, left and right.
_PIECES = {
    "paren": {"tp": "⎛⎞", "ex": "⎜⎟", "bt": "⎝⎠"},
    "bracket": {"tp": "⎡⎤", "ex": "⎢⎥", "bt": "⎣⎦"},
    "brace": {"tp": "⎧⎫", "mid": "⎨⎬", "bt": "⎩⎭"},
}
_OPERATORS = {
    "summation": "∑", "product": "∏", "coproduct": "∐", "integral": "∫", "contintegral": "∮",
    "union": "⋃", "intersection": "⋂", "logicaland": "⋀", "logicalor": "⋁",
    "circledot": "⨀", "circleplus": "⨁", "circlemultiply": "⨂", "radical": "√",
}
# Ticks and crosses. Only codes that are certain: any other picture stays what the font says.
MARKS = "✓✔✕✖✗✘"
_MARK_FONTS = {
    "modernpictograms": {0x25: "✓"},
    "zapfdingbats": {0x33: "✓", 0x34: "✔", 0x35: "✕", 0x36: "✖", 0x37: "✗", 0x38: "✘"},
    "wingdings-regular": {0xFB: "✗", 0xFC: "✓"},
}
_DELIMITER_NAME = re.compile(r"(paren|bracket|brace|angbracket|floor|ceiling)(left|right)(big|Big|bigg|Bigg|tp|ex|bt|mid)$")
_OPERATOR_NAME = re.compile(r"([a-z]+?)(?:text|display|big|Big|bigg|Bigg)$")
_FONT_CODES = re.compile(rb"dup\s+(\d+)\s*/([A-Za-z]+)\s+put")

_DIFFERENCES = re.compile(r"/Differences\s*\[(.*?)\]", re.DOTALL)
_BFCHAR = re.compile(r"<([0-9A-Fa-f]{2})>(\s*)<([0-9A-Fa-f]+)>")


def ligature_codes(encoding: str) -> dict[int, str]:
    """The character codes that a font's /Differences array gives to ligature glyphs."""
    found: dict[int, str] = {}
    m = _DIFFERENCES.search(encoding)
    code = 0
    for token in re.findall(r"/[^\s/\[\]]+|\d+", m.group(1) if m else ""):
        if token.startswith("/"):
            if token[1:] in LIGATURES:
                found[code] = LIGATURES[token[1:]]
            code += 1
        else:
            code = int(token)
    return found


def repair_cmap(cmap: str, codes: dict[int, str]) -> str:
    """The ToUnicode table with each ligature that is said to be only its first letter put right."""
    def fix(m: re.Match[str]) -> str:
        text = codes.get(int(m.group(1), 16))
        if text is None or int(m.group(3), 16) != ord(text[0]):
            return m.group(0)
        return f"<{m.group(1)}>{m.group(2)}<{''.join(f'{ord(c):04X}' for c in text)}>"

    # Only one-character entries: a range line (three codes) must not be read as two of them.
    return re.sub(
        r"(beginbfchar)(.*?)(endbfchar)",
        lambda s: s.group(1) + _BFCHAR.sub(fix, s.group(2)) + s.group(3),
        cmap,
        flags=re.DOTALL,
    )


def symbol_named(name: str) -> str | None:
    """The character of a glyph of TeX's extension font, by the glyph's name."""
    m = _DELIMITER_NAME.fullmatch(name)
    if m:
        kind, side, form = m.group(1), _SIDES[m.group(2)], m.group(3)
        chars = _BRACKETS[kind] if form.lower().startswith("big") else _PIECES.get(kind, {}).get(form)
        return chars[side] if chars else None
    if name == "braceex":
        return "⎪"
    m = _OPERATOR_NAME.fullmatch(name)
    return _OPERATORS.get(m.group(1)) if m else None


def named_cmap(before: str | None, codes: dict[int, str]) -> str:
    """A ToUnicode table that says these codes, in place of what an earlier one says of them."""
    entries = "\n".join(f"<{code:02X}> <{ord(char):04X}>" for code, char in sorted(codes.items()))
    block = f"{len(codes)} beginbfchar\n{entries}\nendbfchar\n"
    if before is None or "endcmap" not in before:
        return (
            "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapType 2 def\n"
            f"1 begincodespacerange\n<00> <FF>\nendcodespacerange\n{block}endcmap\nend\nend\n"
        )

    def drop(section: re.Match[str]) -> str:
        kept = [e for e in _BFCHAR.finditer(section.group(1)) if int(e.group(1), 16) not in codes]
        if not kept:
            return ""
        return f"{len(kept)} beginbfchar\n" + "\n".join(e.group(0) for e in kept) + "\nendbfchar"

    rest = re.sub(r"\d+\s+beginbfchar(.*?)endbfchar", drop, before, flags=re.DOTALL)
    return rest.replace("endcmap", f"{block}endcmap", 1)


def _name_symbols(doc: Any, xref: int) -> bool:
    """Only for a font that keeps its own encoding: another one could give the codes new names."""
    if doc.xref_get_key(xref, "Encoding")[0] != "null":
        return False
    kind, descriptor = doc.xref_get_key(xref, "FontDescriptor")
    if kind != "xref":
        return False
    kind, program = doc.xref_get_key(int(descriptor.split()[0]), "FontFile")
    if kind != "xref":
        return False
    head = doc.xref_stream(int(program.split()[0])).split(b"eexec", 1)[0]
    names = {int(code): symbol_named(name.decode("ascii")) for code, name in _FONT_CODES.findall(head)}
    codes = {code: char for code, char in names.items() if char is not None and code < 256}
    return _say(doc, xref, codes)


def _name_marks(doc: Any, xref: int) -> bool:
    """Only for a font with one-byte codes: in a composite font the same numbers are other glyphs."""
    if doc.xref_get_key(xref, "Subtype")[1] == "/Type0":
        return False
    if doc.xref_get_key(xref, "Encoding")[0] in ("xref", "dict"):
        return False  # it gives its codes names of its own
    name = doc.xref_get_key(xref, "BaseFont")[1].lstrip("/").split("+")[-1].lower()
    return _say(doc, xref, _MARK_FONTS.get(name, {}))


def _say(doc: Any, xref: int, codes: dict[int, str]) -> bool:
    """Puts these codes into the font's ToUnicode table."""
    if not codes:
        return False
    kind, value = doc.xref_get_key(xref, "ToUnicode")
    # Always a table of its own: fonts can share one.
    before = doc.xref_stream(int(value.split()[0])).decode("latin-1") if kind == "xref" else None
    target = doc.get_new_xref()
    doc.update_object(target, "<<>>")
    doc.update_stream(target, named_cmap(before, codes).encode("latin-1"))
    doc.xref_set_key(xref, "ToUnicode", f"{target} 0 R")
    return True


def _repair_font(doc: Any, xref: int) -> bool:
    kind, value = doc.xref_get_key(xref, "ToUnicode")
    if kind != "xref":
        return False
    enc_kind, enc = doc.xref_get_key(xref, "Encoding")
    if enc_kind == "xref":
        enc = doc.xref_object(int(enc.split()[0]))
    codes = ligature_codes(enc) if enc_kind in ("xref", "dict") else {}
    if not codes:
        return False
    target = int(value.split()[0])
    before = doc.xref_stream(target).decode("latin-1")
    after = repair_cmap(before, codes)
    if after == before:
        return False
    doc.update_stream(target, after.encode("latin-1"))
    return True


def repair_fonts(doc: Any) -> int:
    """How many fonts were repaired. A font that cannot be read is left as it is."""
    fonts: set[int] = set()
    for page_no in range(doc.page_count):
        with contextlib.suppress(Exception):
            fonts.update(f[0] for f in doc.get_page_fonts(page_no, full=True))
    repaired = 0
    for xref in fonts:
        with contextlib.suppress(Exception):
            repaired += _repair_font(doc, xref)
        with contextlib.suppress(Exception):
            repaired += _name_symbols(doc, xref)
        with contextlib.suppress(Exception):
            repaired += _name_marks(doc, xref)
    return repaired


def open_pdf(pdf_bytes: bytes) -> tuple[Any, str | None]:
    """(document, None), or (None, why not). The caller closes the document."""
    if not pdf_bytes:
        return None, "empty_pdf_input"
    if pymupdf is None:
        return None, "pymupdf_not_installed"
    try:
        doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    except Exception as e:
        return None, f"failed_to_open_pdf: {e!s}"
    if getattr(doc, "is_encrypted", False) or getattr(doc, "needs_pass", 0):
        doc.close()
        return None, "password_protected_pdf"
    repair_fonts(doc)
    return doc, None
