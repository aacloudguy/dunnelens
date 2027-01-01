"""NLP route input caps and the chapter-break regex fix.

nlp.routes imports pysbd at module load; a stub is injected when pysbd is not
installed so the test needs no NLP/model dependencies.
"""
import os
import re
import sys
import types

import pytest
from pydantic import ValidationError

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

try:
    import pysbd  # noqa: F401
except ImportError:
    sys.modules["pysbd"] = types.ModuleType("pysbd")

from nlp import routes as nlp_routes
from nlp.routes import (
    RERANK_MAX_BATCHES,
    RERANK_MAX_CANDIDATES,
    RERANK_MAX_TEXT_CHARS,
    RERANK_MAX_TOTAL_PAIRS,
    RerankBatchRequest,
    RerankMultiBatchRequest,
    RerankRequest,
    is_chapter_break_title,
    nlp_rerank_batch_multi,
    rerank_total_pairs_error,
)


def _cands(n, text="passage"):
    return [{"id": f"c{i}", "text": text} for i in range(n)]


# --- regex fix -------------------------------------------------------------

def test_old_mid_pattern_inline_flag_is_invalid_on_this_python():
    # Mid-pattern global flags became an error in Python 3.11 (the sidecar floor).
    with pytest.raises(re.error):
        re.compile(r'^(?i)(?:chapter|part)\s+\d+')


@pytest.mark.parametrize("title", ["Chapter 1", "chapter 12: The Bishop", "PART 2", "Part 10 Fantine"])
def test_chapter_break_titles_match(title):
    assert is_chapter_break_title(title)


@pytest.mark.parametrize("title", ["", "Chapters", "Prologue", "1.2 Methods", "A Chapter 3", "Part two"])
def test_non_chapter_titles_do_not_match(title):
    assert not is_chapter_break_title(title)


def test_no_mid_pattern_inline_flags_left_in_sidecar():
    root = sys_path_dir
    offenders = []
    flag = re.compile(r"""re\.\w+\(\s*r?['"](.+?)['"]""")
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in (".venv", "__pycache__", "tests")]
        for name in filenames:
            if not name.endswith(".py"):
                continue
            path = os.path.join(dirpath, name)
            with open(path, encoding="utf-8") as fh:
                for lineno, line in enumerate(fh, 1):
                    for m in flag.finditer(line):
                        pat = m.group(1)
                        idx = pat.find("(?")
                        if idx > 0 and re.match(r"\(\?[aiLmsux]+\)", pat[idx:]):
                            offenders.append(f"{path}:{lineno}")
    assert offenders == []


# --- rerank caps -----------------------------------------------------------

def test_rerank_accepts_backend_sized_requests():
    # Backend: <=75 candidates per rerank-batch call, 20 batches x 5 candidates per multi call.
    RerankBatchRequest(query="q", candidates=_cands(75))
    RerankMultiBatchRequest(batches=[{"id": f"p-{i}", "query": "q", "candidates": _cands(5)} for i in range(20)])
    RerankRequest(query="q" * 8000, candidates=_cands(5, "t" * 8000))


def test_rerank_too_many_candidates_rejected():
    with pytest.raises(ValidationError):
        RerankRequest(query="q", candidates=_cands(RERANK_MAX_CANDIDATES + 1))
    with pytest.raises(ValidationError):
        RerankBatchRequest(query="q", candidates=_cands(RERANK_MAX_CANDIDATES + 1))


def test_rerank_text_too_long_rejected():
    with pytest.raises(ValidationError):
        RerankRequest(query="q", candidates=_cands(1, "t" * (RERANK_MAX_TEXT_CHARS + 1)))
    with pytest.raises(ValidationError):
        RerankRequest(query="q" * (RERANK_MAX_TEXT_CHARS + 1), candidates=_cands(1))


def test_rerank_too_many_batches_rejected():
    with pytest.raises(ValidationError):
        RerankMultiBatchRequest(
            batches=[{"id": str(i), "query": "q", "candidates": []} for i in range(RERANK_MAX_BATCHES + 1)]
        )


def test_rerank_total_pairs_cap_returns_413(monkeypatch):
    per = RERANK_MAX_CANDIDATES
    n_batches = RERANK_MAX_TOTAL_PAIRS // per + 1
    assert n_batches <= RERANK_MAX_BATCHES
    req = RerankMultiBatchRequest(
        batches=[{"id": str(i), "query": "q", "candidates": _cands(per)} for i in range(n_batches)]
    )
    assert rerank_total_pairs_error(req.batches) is not None
    # The route must refuse before touching the model.
    monkeypatch.setattr(nlp_routes, "is_reranker_installed", lambda: pytest.fail("model path checked"))
    res = nlp_rerank_batch_multi(req)
    assert res.status_code == 413
    assert b"RERANK_BATCH_TOO_LARGE" in res.body


def test_rerank_route_returns_422_over_http():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    app.include_router(nlp_routes.router)
    c = TestClient(app)
    res = c.post("/v1/nlp/rerank-batch", json={"query": "q", "candidates": _cands(RERANK_MAX_CANDIDATES + 1)})
    assert res.status_code == 422
    assert "candidates" in res.text
