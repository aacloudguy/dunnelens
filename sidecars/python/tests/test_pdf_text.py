"""POST /v1/parse/pdf-text: every line of a PDF as it stands (docs/PDF_IMPORT.md)."""
import base64
import os
import sys

import pymupdf
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

from parse.pdf_figures import draw_figures
from parse.pdf_glyphs import join_in, join_split_words
from parse.pdf_open import (
    ligature_codes,
    named_cmap,
    open_pdf,
    repair_cmap,
    symbol_named,
)
from parse.pdf_text import BOLD, read_pdf_text
from parse.routes import router
from security.auth import SidecarGuardMiddleware, body_limit_for

FIPS = os.path.join(os.path.dirname(sys_path_dir), "..", "backend", "tests", "fixtures", "stress", "math-heavy.pdf")


def _pdf(draw) -> bytes:
    doc = pymupdf.open()
    draw(doc.new_page(width=612, height=792))
    out = doc.tobytes()
    doc.close()
    return out


def _words(page) -> str:
    return " ".join(s[0] for ln in page["lines"] for s in ln["spans"])


def test_place_size_and_style():
    def draw(page):
        page.insert_text((72, 100), "A heading", fontsize=18, fontname="hebo")
        page.insert_text((72, 130), "Plain text.", fontsize=11)

    page = read_pdf_text(_pdf(draw))["pages"][0]
    assert (page["num"], page["width"], page["height"], page["scan"]) == (1, 612, 792, False)
    head, body = page["lines"]
    assert head["spans"] == [["A heading", 18.0, BOLD]]
    assert body["spans"] == [["Plain text.", 11.0, 0]]
    assert (body["x0"], body["y"]) == (72, 130)
    assert body["o"] == [72, 662]  # from the bottom, as pdf_tables gives its boxes


def test_a_wrong_ligature_entry_is_repaired():
    codes = ligature_codes("<</Type/Encoding/Differences[2/fi/fl 11/ff 65/A]>>")
    assert codes == {2: "fi", 3: "fl", 11: "ff"}
    cmap = "2 beginbfchar\n<02> <0066>\n<41> <0041>\nendbfchar\n1 beginbfrange\n<02> <03> <0066>\nendbfrange"
    fixed = repair_cmap(cmap, codes)
    assert "<02> <00660069>" in fixed and "<41> <0041>" in fixed
    assert "<02> <03> <0066>" in fixed  # a range is left alone
    assert repair_cmap("beginbfchar <02> <FB01> endbfchar", codes) == "beginbfchar <02> <FB01> endbfchar"


def test_fips_197_says_specified_and_prime():
    with open(FIPS, "rb") as f:
        text = " ".join(_words(p) for p in read_pdf_text(f.read())["pages"])
    assert "′" in text  # TeX's symbol font gives it the code of "0"
    assert "specified" in text
    assert "specifed" not in text and "offcial" not in text


def test_text_set_sideways_is_turned():
    def draw(page):
        for i in range(4):
            page.insert_text((100 + 14 * i, 700), f"Row {i} of a wide table", fontsize=10, rotate=90)
        page.insert_text((300, 760), "12", fontsize=9)

    page = read_pdf_text(_pdf(draw))["pages"][0]
    assert (page["width"], page["height"]) == (792, 612)
    assert [ln["spans"][0][0] for ln in sorted(page["lines"], key=lambda ln: ln["y"])] == [f"Row {i} of a wide table" for i in range(4)]
    assert page["lines"][0]["x1"] > page["lines"][0]["x0"] + 50
    assert [ln["spans"][0][0] for ln in page["sideways"]] == ["12"]


def test_pages_with_a_rotation_keep_their_text():
    """PyMuPDF gives lines and page size in different spaces there; a turned page came out empty."""
    for rotation, (x, y, turned, dx, dy) in {90: (100, 700, 90, 14, 0), 180: (500, 700, 180, 0, -14), 270: (500, 100, 270, -14, 0)}.items():
        doc = pymupdf.open()
        page = doc.new_page(width=600, height=800)
        for i in range(3):
            page.insert_text((x + dx * i, y + dy * i), f"Line {i} of the page", rotate=turned)
        page.draw_rect(pymupdf.Rect(200, 300, 300, 350), fill=(1, 0, 0))
        page.set_rotation(rotation)
        pdf = doc.tobytes()
        got = read_pdf_text(pdf)["pages"][0]
        assert [ln["spans"][0][0] for ln in got["lines"]] == [f"Line {i} of the page" for i in range(3)], rotation
        assert (got["width"], got["height"]) == ((600, 800) if rotation == 180 else (800, 600))
        assert [ln["x0"] for ln in got["lines"]] == [100, 100, 100]
        box = got["graphics"][0][:4]
        picture = draw_figures(pdf, [{"page": 1, "box": box}])["figures"][0]
        assert (picture["width"] > picture["height"]) == (rotation == 180)
        pix = pymupdf.Pixmap(base64.b64decode(picture["data"]))
        assert pix.pixel(pix.width // 2, pix.height // 2)[0] > 200 and pix.pixel(pix.width // 2, pix.height // 2)[1] < 60


def test_a_figure_that_cannot_be_drawn_leaves_the_rest():
    pdf = _pdf(lambda p: p.draw_rect(pymupdf.Rect(100, 100, 200, 200), fill=(0, 0, 1)))
    got = draw_figures(pdf, [{"page": 9, "box": [0, 0, 9, 9]}, {"page": 1, "box": [100, 100, 200, 200]}])
    assert got["figures"][0] is None and got["figures"][1]["width"] > 200
    assert len(got["warnings"]) == 1


def test_a_page_that_is_a_picture_is_said_to_be():
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 60, 80))
    pix.clear_with(200)
    page = read_pdf_text(_pdf(lambda p: p.insert_image(p.rect, pixmap=pix, keep_proportion=False)))["pages"][0]
    assert page["scan"] is True and page["lines"] == []


def test_no_pdf_is_an_answer_not_an_error():
    assert open_pdf(b"")[1] == "empty_pdf_input"
    assert read_pdf_text(b"not a pdf")["pages"] == []
    doc = pymupdf.open()
    doc.new_page()
    locked = doc.tobytes(encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw="x", owner_pw="y")
    assert read_pdf_text(locked)["warnings"] == ["password_protected_pdf"]


def test_the_route():
    app = FastAPI()
    app.add_middleware(SidecarGuardMiddleware, token="", read_env=False)
    app.include_router(router)
    client = TestClient(app, base_url="http://127.0.0.1")
    pdf = _pdf(lambda p: p.insert_text((72, 100), "Hello there"))
    body = client.post("/v1/parse/pdf-text", json={"pdf_base64": base64.b64encode(pdf).decode()}).json()
    assert body["pages"][0]["lines"][0]["spans"][0][0] == "Hello there"
    assert client.post("/v1/parse/pdf-text", json={"pdf_base64": "%%%"}).json()["pages"] == []
    assert client.post("/v1/parse/pdf-figures", json={"pdf_base64": base64.b64encode(pdf).decode(), "figures": [{"page": 1, "box": [0, 0, 90, 90]}]}).json()["figures"][0]["mime"]
    assert body_limit_for("/v1/parse/pdf-figures") == body_limit_for("/v1/parse/pdf-tables")
    assert body_limit_for("/v1/parse/pdf-text") == body_limit_for("/v1/parse/pdf-tables")


def test_a_false_space_after_joined_letters_goes():
    def w(x0, x1, text, line=0):
        return (x0, 100.0, x1, 110.0, text, 0, line, 0)

    words = [w(72, 90, "(Defi"), w(90, 100, "cit,"), w(103, 120, "off"), w(123, 140, "site"), w(150, 160, "Eff"), w(160, 170, "ects", 1)]
    out, joined = join_split_words(words)
    assert [x[4] for x in out] == ["(Deficit,", "off", "site", "Eff", "ects"]  # a real gap, another line: two words
    assert joined == {"Defi cit": "Deficit"}
    assert join_in("(Defi cit, Defi citation", joined) == "(Deficit, Defi citation"
    sideways = [(390.0, 200.0, 401.0, 211.0, "Offi", 0, 0, 0), (390.0, 193.0, 401.0, 200.0, "ce", 0, 0, 1), (390.0, 184.0, 401.0, 190.0, "of", 0, 0, 2)]
    assert [x[4] for x in join_split_words(sideways)[0]] == ["Office", "of"]
    assert join_in("the Offi  ce, Offi ce", {"Offi ce": "Office"}) == "the Office, Office"
    assert join_split_words([w(1, 5, "eff"), w(5, 9, "ff"), w(9, 12, "x")])[1]["eff ff x"] == "effffx"


def test_the_extension_font_is_read_by_its_glyph_names():
    assert [symbol_named(n) for n in ("parenleftbig", "bracerightBigg", "bracketlefttp", "parenrightbt", "summationdisplay")] == ["(", "}", "⎡", "⎠", "∑"]
    assert [symbol_named(n) for n in ("A", "big", "hatwide", "floorlefttp")] == [None] * 4
    cmap = "2 beginbfchar\n<00> <FFFD>\n<41> <0041>\nendbfchar\nendcmap"
    fixed = named_cmap(cmap, {0: "("})
    assert "<00> <0028>" in fixed and "FFFD" not in fixed and "1 beginbfchar\n<41> <0041>" in fixed
    assert "begincodespacerange" in named_cmap(None, {0: "("})


def test_large_brackets_stand_in_their_line():
    src = pymupdf.open(FIPS)
    part = pymupdf.open()
    for number in (12, 13, 20, 21):
        part.insert_pdf(src, from_page=number - 1, to_page=number - 1)
    pages = [["".join(s[0] for s in ln["spans"]) for ln in p["lines"]] for p in read_pdf_text(part.tobytes())["pages"]]
    assert "Multiplication in GF(28). " in pages[0]
    assert any("form of the byte {10100011} is {a3}." in t for t in pages[1])
    assert any("original variable (i.e., by b" in t for t in pages[2])
    assert any(t.strip() == "{" for t in pages[3]) and not any("{{" in t for t in pages[3])  # one brace for several rows
    assert not any("\ufffd" in t for p in pages for t in p)


def test_a_tick_is_not_a_bullet():
    def draw(page):
        for n, code in enumerate("l47"):  # Zapf Dingbats: a bullet, a tick, a cross
            page.insert_text((72, 100 + 30 * n), code, fontname="zadb", fontsize=11)
            page.insert_text((90, 100 + 30 * n), "An item of the list", fontsize=11)

    text = "".join(s[0] for ln in read_pdf_text(_pdf(draw))["pages"][0]["lines"] for s in ln["spans"])
    assert [c for c in text if c in "•✔✗"] == ["•", "✔", "✗"]
