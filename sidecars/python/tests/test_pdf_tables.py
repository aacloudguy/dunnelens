"""POST /v1/parse/pdf-tables: ruled tables in a PDF (roadmap 5b, docs/MATHS_AND_TABLES.md)."""
import base64
import os
import sys

import pymupdf
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

from parse.pdf_tables import (
    _whole_words,
    budget_for,
    detect_tables,
    split_header,
    table_quality,
)
from parse.routes import router
from security.auth import SidecarGuardMiddleware, body_limit_for

MB = 1024 * 1024
PROSE = (
    "This page is ordinary prose. It has a rule under the heading but no table, and the "
    "detector must leave it alone so the paragraph stays a paragraph."
)


def _ruled_table_pdf() -> bytes:
    """Page 1: a heading, a 3 x 3 ruled table with a header row, a paragraph. Page 2: prose."""
    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)
    page.insert_text((72, 80), "Table 1. Tea by region", fontsize=12)
    cells = [["Region", "Leaf", "Price"], ["Assam", "Black", "12.50"], ["Uji", "Green", "18.00"]]
    x0, y0, w, h = 72, 100, 120, 24
    for r, row in enumerate(cells):
        for c, text in enumerate(row):
            rect = pymupdf.Rect(x0 + c * w, y0 + r * h, x0 + (c + 1) * w, y0 + (r + 1) * h)
            page.draw_rect(rect, color=(0, 0, 0), width=0.8)
            page.insert_text((rect.x0 + 4, rect.y1 - 7), text, fontsize=10)
    page.insert_textbox(pymupdf.Rect(72, 200, 540, 300), PROSE, fontsize=10)
    page2 = doc.new_page(width=612, height=792)
    page2.insert_text((72, 80), "Heading", fontsize=14)
    page2.draw_line((72, 86), (540, 86))
    page2.insert_textbox(pymupdf.Rect(72, 100, 540, 300), PROSE * 3, fontsize=10)
    out = doc.tobytes()
    doc.close()
    return out


def _client() -> TestClient:
    app = FastAPI()
    app.add_middleware(SidecarGuardMiddleware, token="", read_env=False)
    app.include_router(router)
    return TestClient(app, base_url="http://127.0.0.1")


def test_finds_the_ruled_table_only():
    result = detect_tables(_ruled_table_pdf())
    assert result["page_count"] == 2 and result["pages_scanned"] == 2
    assert result["truncated"] is False
    assert len(result["tables"]) == 1
    table = result["tables"][0]
    assert table["page"] == 1
    assert table["headers"] == ["Region", "Leaf", "Price"]
    assert table["rows"] == [["Assam", "Black", "12.50"], ["Uji", "Green", "18.00"]]


def test_bbox_is_in_pdf_user_space():
    # MuPDF's top-down box (72, 100)-(432, 172) is (72, 620)-(432, 692) with the origin at the
    # bottom left, which is how pdfjs reports text positions.
    x0, y0, x1, y1 = detect_tables(_ruled_table_pdf())["tables"][0]["bbox"]
    assert abs(x0 - 72) < 2 and abs(x1 - 432) < 2
    assert abs(y0 - (792 - 172)) < 2 and abs(y1 - (792 - 100)) < 2


def test_quality_filter():
    assert table_quality([["a", "b"]]) == "too_few_rows"
    assert table_quality([["a"], ["b"]]) == "too_few_columns"
    assert table_quality([["a", ""], ["", ""], ["c", ""]]) == "sparse"
    long = "word " * 30
    assert table_quality([[long, long], [long, long]]) == "prose"
    assert table_quality([["Products", "36.5% 36.3% 35.3%"], ["Services 70.8% 71.7%", "x"]]) == "merged_columns"
    assert table_quality([["Key", "Nk"], ["AES-128", "4"], ["AES-256", "8"]]) is None


def test_a_first_row_of_data_is_not_a_header():
    grid = [["32", "88"], ["43", "5a"]]
    assert split_header(grid, None) == ([], grid)
    assert split_header([["Name", "Age"], ["Ann", "3"]], None) == (["Name", "Age"], [["Ann", "3"]])
    assert split_header([["Ann", "3"]], ["Name", "Age"]) == (["Name", "Age"], [["Ann", "3"]])


def test_bad_input_returns_warnings_not_errors():
    assert detect_tables(b"")["warnings"] == ["empty_pdf_input"]
    assert detect_tables(b"not a pdf")["warnings"][0].startswith("failed_to_open_pdf")


def test_time_budget_truncates():
    result = detect_tables(_ruled_table_pdf(), max_seconds=0)
    # The budget has a 1 s floor, so a two-page file still finishes.
    assert result["pages_scanned"] == 2
    assert budget_for(10) == 60 and budget_for(400) == 200 and budget_for(5000) == 900


def test_endpoint():
    pdf = _ruled_table_pdf()
    res = _client().post("/v1/parse/pdf-tables", json={"pdf_base64": base64.b64encode(pdf).decode()})
    assert res.status_code == 200
    body = res.json()
    assert len(body["tables"]) == 1 and body["tables"][0]["page"] == 1
    bad = _client().post("/v1/parse/pdf-tables", json={"pdf_base64": "%%%"})
    assert bad.status_code == 200 and bad.json()["warnings"][0].startswith("invalid_base64_payload")


def test_body_limit_fits_a_200_mb_pdf_as_base64():
    assert body_limit_for("/v1/parse/pdf-tables") >= (200 * MB * 4) // 3


def test_fips_197_fixture():
    path = os.path.join(sys_path_dir, "..", "..", "backend", "tests", "fixtures", "stress", "math-heavy.pdf")
    with open(path, "rb") as f:
        result = detect_tables(f.read())
    pages = {t["page"] for t in result["tables"]}
    assert {13, 14, 15, 42, 43} <= pages
    state = next(t for t in result["tables"] if t["page"] == 42)
    assert state["headers"] == [] and len(state["rows"]) == 4  # a 4 x 4 state matrix


def _statement_pdf(rows: list[tuple[str, list[str]]], rules: bool = True, group: bool = True) -> bytes:
    """A statement: rules under the headings only, "Years ended" over all three columns."""
    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)
    page.insert_textbox(pymupdf.Rect(50, 40, 560, 80), PROSE, fontsize=9)
    edges = [(350, 410), (420, 480), (490, 550)]
    if group:
        page.insert_text((425, 110), "Years ended", fontsize=9)
        page.draw_line((350, 113), (550, 113), width=0.5)
    page.insert_text((50, 125), "Segment", fontsize=9)
    for (a, b), year in zip(edges, ["2023", "2022", "2021"], strict=True):
        page.insert_text((a + 20, 125), year, fontsize=9)
        if rules:
            page.draw_line((a, 128), (b, 128), width=0.5)
    for n, (label, figures) in enumerate(rows):
        y = 142 + n * 14
        page.insert_text((50, y), label, fontsize=9)
        for (_, b), f in zip(edges, figures, strict=False):
            page.insert_text((b - pymupdf.get_text_length(f, fontsize=9), y), f, fontsize=9)
    page.insert_textbox(pymupdf.Rect(50, 170 + 14 * len(rows), 560, 400), PROSE, fontsize=9)
    out = doc.tobytes()
    doc.close()
    return out


STATEMENT = [
    ("Net sales:", []),
    ("Products", ["298,085", "316,199", "297,392"]),
    ("Services", ["85,200", "78,129", "68,425"]),
    ("Other income/(expense), net", ["(565)", "(334)", "258"]),
]


def test_a_statement_is_read_from_the_rules_under_its_headings():
    tables = detect_tables(_statement_pdf(STATEMENT))["tables"]
    assert len(tables) == 1
    assert tables[0]["headers"] == ["Segment", "Years ended 2023", "Years ended 2022", "Years ended 2021"]
    assert tables[0]["rows"] == [[a, *(b or ["", "", ""])] for a, b in STATEMENT]


def test_a_doubtful_statement_stays_text():
    assert detect_tables(_statement_pdf(STATEMENT, rules=False))["tables"] == []
    # One line of figures is not a table.
    assert detect_tables(_statement_pdf(STATEMENT[:2]))["tables"] == []
    # A sentence between the headings and the figures.
    assert detect_tables(_statement_pdf([(PROSE[:110], []), *STATEMENT]))["tables"] == []


def test_10_k_statements():
    path = os.path.join(sys_path_dir, "..", "..", "backend", "tests", "fixtures", "stress", "table-heavy.pdf")
    doc = pymupdf.open(path)
    pages = pymupdf.open()  # the pages with the hard cases only: all 80 take half a minute
    for n in (31, 34, 39, 45, 10):
        pages.insert_pdf(doc, from_page=n - 1, to_page=n - 1)
    tables = detect_tables(pages.tobytes())["tables"]
    assert [t["page"] for t in tables] == [1, 2, 3, 3]  # 45 has two label columns, 10 is prose
    income = tables[0]
    ended = "Years ended September"
    assert income["headers"] == ["", f"{ended} 30, 2023", f"{ended} 24, 2022", f"{ended} 25, 2021"]
    assert income["rows"][1] == ["Products", "$ 298,085", "$ 316,199", "$ 297,392"]
    assert ["Cost of sales:", "", "", ""] in income["rows"] and len(income["rows"]) == 24
    # A label over two lines is one row.
    withheld = "Common stock withheld related to net share settlement of equity awards"
    assert [withheld, "(3,521)", "(2,971)", "(2,627)"] in tables[1]["rows"]
    assert tables[2]["headers"][4] == "2023 Fair Value" and tables[3]["headers"][4] == "2022 Fair Value"


def _head_and_foot_pdf(rows: list[list[tuple[float, str]]], head: int = 2) -> bytes:
    """One table with rules only above the head, below it and at the foot. Cells are (x, text)."""
    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)
    page.insert_textbox(pymupdf.Rect(72, 40, 540, 90), PROSE, fontsize=10)
    top, step = 120.0, 16.0
    for y in (top, top + head * step, top + len(rows) * step):
        page.draw_line((100, y), (460, y), width=0.8)
    for x in (100.0, 180.0, 460.0):  # the outer sides, and one rule after the first column
        page.draw_line((x, top), (x, top + len(rows) * step), width=0.8)
    for r, row in enumerate(rows):
        for x, text in row:
            page.insert_text((x, top + (r + 1) * step - 4), text, fontsize=10)
    out = doc.tobytes()
    doc.close()
    return out


HEAD = [[(200, "Key length"), (300, "Rounds")], [(200, "Nk"), (225, "(bits)"), (310, "Nr")]]
BODY = [
    [(110, "AES-128"), (202, "4"), (230, "128"), (310, "10")],
    [(110, "AES-192"), (202, "6"), (230, "192"), (310, "12")],
    [(110, "AES-256"), (202, "8"), (230, "256"), (310, "14")],
]


def test_rows_without_rules_between_them_are_read_from_the_words():
    tables = detect_tables(_head_and_foot_pdf(HEAD + BODY))["tables"]
    assert len(tables) == 1
    assert tables[0]["headers"] == ["", "Key length Nk", "Key length (bits)", "Rounds Nr"]
    assert tables[0]["rows"] == [["AES-128", "4", "128", "10"], ["AES-192", "6", "192", "12"], ["AES-256", "8", "256", "14"]]


def test_a_doubtful_grid_stays_text():
    wrapped = BODY[:2] + [[(110, "(continued)")]] + BODY[2:]
    assert detect_tables(_head_and_foot_pdf(HEAD + wrapped))["tables"] == []
    # A first line of data is not a heading: the figures would become column names.
    data_first = [[(110, "AES-64"), (202, "2"), (230, "64"), (310, "8")]] + BODY
    assert detect_tables(_head_and_foot_pdf(data_first, head=1))["tables"] == []
    # A figure under no heading.
    stray = BODY[:2] + [BODY[2] + [(400, "99")]]
    assert detect_tables(_head_and_foot_pdf(HEAD + stray))["tables"] == []
    # Lines that do not say what they are about.
    unnamed = [[(110, "7")] + row[1:] for row in BODY]
    assert detect_tables(_head_and_foot_pdf(HEAD + unnamed))["tables"] == []


def test_fips_197_table_3_keeps_each_figure_under_its_name():
    path = os.path.join(sys_path_dir, "..", "..", "backend", "tests", "fixtures", "stress", "math-heavy.pdf")
    with open(path, "rb") as f:
        tables = [t for t in detect_tables(f.read())["tables"] if t["page"] == 19]
    assert len(tables) == 1
    assert tables[0]["headers"] == [
        "", "Key length Nk", "Key length (in bits)", "Block size Nb", "Block size (in bits)", "Number of rounds Nr",
    ]
    assert tables[0]["rows"] == [
        ["AES-128", "4", "128", "4", "128", "10"],
        ["AES-192", "6", "192", "4", "128", "12"],
        ["AES-256", "8", "256", "4", "128", "14"],
    ]


def _row_ruled(page, x: float, heads: list[list[str]], rows: list[list[str]], width: float = 230, titles: list[tuple[float, str]] | None = None) -> None:
    """A rule under the headings and under each row but the last, all of one width. Headings are centred on their column."""
    def put(right: float, y: float, text: str) -> None:
        page.insert_text((right - pymupdf.get_text_length(text, fontsize=9), y), text, fontsize=9)

    step = (width - 90) / (len(rows[0]) - 1)
    for middle, title in titles or []:
        page.insert_text((x + middle - pymupdf.get_text_length(title, fontsize=9) / 2, 110 - 11 * len(heads)), title, fontsize=9)
    for n, line in enumerate(heads):
        y = 117 - 11 * (len(heads) - n - 1)
        page.insert_text((x + 4, y), line[0], fontsize=9)
        for k, text in enumerate(line[1:]):
            page.insert_text((x + 90 + step * (k + 0.5) - pymupdf.get_text_length(text, fontsize=9) / 2, y), text, fontsize=9)
    for n, row in enumerate(rows):
        page.draw_line((x, 120 + 15 * n), (x + width, 120 + 15 * n), width=0.4)
        page.insert_text((x + 4, 132 + 15 * n), row[0], fontsize=9)
        for k, text in enumerate(row[1:]):
            put(x + 90 + step * (k + 0.5) + 12, 132 + 15 * n, text)


def _page_with(draw) -> bytes:
    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)
    draw(page)
    page.insert_textbox(pymupdf.Rect(50, 400, 560, 700), PROSE, fontsize=11)
    out = doc.tobytes()
    doc.close()
    return out


LEFT = [["Communist China", "-338.1"], ["Mexico", "-108.2"], ["Canada", "-72.4"]]
RIGHT = [["South Korea", "-35.6"], ["India", "-33.8"], ["Indonesia", "-21.1"], ["Total", "-1,138.0"]]


def test_two_tables_side_by_side_are_two_tables():
    def draw(page):
        _row_ruled(page, 50, [["Country", "Deficit"]], LEFT)
        _row_ruled(page, 320, [["Country", "Deficit"]], RIGHT)

    tables = detect_tables(_page_with(draw))["tables"]
    assert [(t["headers"], t["rows"]) for t in tables] == [(["Country", "Deficit"], LEFT), (["Country", "Deficit"], RIGHT)]
    assert tables[0]["bbox"][2] < tables[1]["bbox"][0]


FOUR = [["India", "5.0", "24%", "18.7", "88%"], ["Taiwan", "1.0", "6%", "9.2", "59%"], ["Total", "6.0", "4%", "27.9", "5%"]]
FOUR_HEADS = [["", "Change", "Share", "Change", "Share"], ["Country", "($ bn)", "of 2018", "($ bn)", "of 2018"]]


def test_group_titles_go_to_every_column_under_them():
    def draw(page, titles):
        _row_ruled(page, 50, FOUR_HEADS, FOUR, width=490, titles=titles)

    named = detect_tables(_page_with(lambda p: draw(p, [(190, "Scenario One: partners match U.S. rates"), (390, "Scenario Two: the U.S. matches its partners")])))["tables"]
    assert [t["rows"] for t in named] == [FOUR]
    assert [h.split(":")[0] for h in named[0]["headers"]] == ["Country", "Scenario One", "Scenario One", "Scenario Two", "Scenario Two"]
    assert named[0]["headers"][2].endswith("Share of 2018")
    # Without titles, or with one that covers only some columns, two columns have one name: text.
    assert detect_tables(_page_with(lambda p: draw(p, None)))["tables"] == []
    assert detect_tables(_page_with(lambda p: draw(p, [(190, "Scenario One: partners match U.S. rates")])))["tables"] == []


def test_a_doubtful_row_ruled_table_stays_text():
    def tables(rows, heads=(("Country", "Deficit"),)):
        return detect_tables(_page_with(lambda p: _row_ruled(p, 50, [list(h) for h in heads], rows)))["tables"]

    assert len(tables(LEFT)) == 1
    assert tables([*LEFT[:2], ["Canada", "see below"]]) == []  # no figure
    assert tables(LEFT, [("Country", "")]) == []  # a column without a name
    assert tables(LEFT, [("Country", "-12.5")]) == []  # figures above: a row of another table
    assert tables(LEFT[:2]) == []  # two lines of one figure

    def goes_on(page):
        _row_ruled(page, 50, [["Country", "Deficit"]], LEFT)
        page.insert_text((54, 177), "Japan", fontsize=9)
        page.insert_text((200, 177), "-55.0", fontsize=9)

    assert detect_tables(_page_with(goes_on))["tables"] == []  # rows without rules follow


def _checklist(way: int, ticks: str = "4", heads: tuple[str, ...] = ("Practice", "Protects markets", "Takes technology", "Gains resources")) -> bytes:
    """A grid of ticks in Zapf Dingbats, across the page (0) or printed sideways: up (1) or down (-1)."""
    doc = pymupdf.open()
    page = doc.new_page(width=600, height=600)
    rows = [("Dumping below cost", "100"), ("Forced licences", "010"), ("Export limits", "001"), ("Spying", "010")]
    turn = {0: 0, 1: 90, -1: 270}[way]

    def at(x: float, y: float) -> pymupdf.Point:
        return pymupdf.Point(*{0: (x, y), 1: (y, 600 - x), -1: (600 - y, x)}[way])

    for r in range(len(rows) + 2):
        page.draw_line(at(50, 100 + 30 * r), at(530, 100 + 30 * r), width=0.5)
    for c in range(5):
        page.draw_line(at(50 + 120 * c, 100), at(50 + 120 * c, 100 + 30 * (len(rows) + 1)), width=0.5)
    for c, text in enumerate(heads):
        page.insert_text(at(55 + 120 * c, 120), text, fontsize=9, rotate=turn)
    for r, (label, marks) in enumerate(rows):
        page.insert_text(at(55, 150 + 30 * r), label, fontsize=9, rotate=turn)
        for c, on in enumerate(marks):
            if on == "1":
                page.insert_text(at(225 + 120 * c, 150 + 30 * r), ticks, fontname="zadb", fontsize=9, rotate=turn)
    out = doc.tobytes()
    doc.close()
    return out


CHECKLIST = [
    ["Dumping below cost", "✔", "", ""], ["Forced licences", "", "✔", ""], ["Export limits", "", "", "✔"], ["Spying", "", "✔", ""],
]


@pytest.mark.parametrize("way", [0, 1, -1])
def test_a_table_of_ticks_is_read_the_right_way_up(way):
    tables = detect_tables(_checklist(way))["tables"]
    assert [(t["headers"], t["rows"]) for t in tables] == [
        (["Practice", "Protects markets", "Takes technology", "Gains resources"], CHECKLIST)
    ]


def test_a_word_split_before_joined_letters_is_whole_in_its_cell():
    known = {"Tariffs", "Tariff", "to", "fix", "tofix"}
    assert _whole_words("Tari ffs, Tari ff-Rate, to fix, no flag", known) == "Tariffs, Tariff-Rate, to fix, no flag"


def test_mostly_empty_cells_need_ticks_and_names():
    assert table_quality([["", "A", "B", "C"], ["x", "✓", "", ""], ["y", "", "", "✗"], ["z", "", "", ""]]) is None
    assert table_quality([["", "A", "B", "C"], ["x", "1", "", ""], ["y", "", "", "2"], ["z", "", "", ""]]) == "sparse"
    assert table_quality([["", "A", "", "C"], ["x", "✓", "", ""], ["y", "", "", "✗"], ["z", "", "", ""]]) == "sparse"
