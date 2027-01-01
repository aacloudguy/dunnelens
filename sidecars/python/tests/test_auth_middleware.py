"""Sidecar request guard: token auth, Host allowlist, body caps (dummy token only).

Runs the middleware on a tiny FastAPI app so no torch/model code is imported.
"""
import os
import sys
from typing import Annotated

import pytest
from fastapi import FastAPI, File, Request, UploadFile
from fastapi.testclient import TestClient

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

from security.auth import (
    DEFAULT_BODY_LIMIT,
    MB,
    ROUTE_BODY_LIMITS,
    SidecarGuardMiddleware,
    body_limit_for,
    host_is_allowed,
    token_matches,
)

TOKEN = "0" * 64  # dummy per-launch token
AUTH = {"Authorization": f"Bearer {TOKEN}"}
SMALL_LIMITS = {"/v1/upload": 1024, "/v1/json": 256}


def _make_app(token, limits=None):
    app = FastAPI()

    @app.get("/v1/health")
    def health():
        return {"status": "ok"}

    @app.get("/v1/lifecycle/status")
    def lifecycle_status():
        return {"models": {}}

    @app.post("/v1/json")
    async def json_route(request: Request):
        data = await request.json()
        return {"n": len(data.get("texts", []))}

    @app.post("/v1/upload")
    async def upload(file: Annotated[UploadFile, File()]):
        return {"size": len(await file.read())}

    app.add_middleware(SidecarGuardMiddleware, token=token, read_env=False, body_limits=limits)
    return app


@pytest.fixture
def client():
    return TestClient(_make_app(TOKEN, SMALL_LIMITS), base_url="http://127.0.0.1:8765")


# --- token -----------------------------------------------------------------

def test_missing_token_rejected(client):
    res = client.get("/v1/lifecycle/status")
    assert res.status_code == 401
    assert res.json() == {"error": "unauthorized", "code": "UNAUTHORIZED"}


def test_wrong_token_rejected(client):
    res = client.get("/v1/lifecycle/status", headers={"Authorization": "Bearer " + "1" * 64})
    assert res.status_code == 401


def test_non_bearer_scheme_rejected(client):
    res = client.get("/v1/lifecycle/status", headers={"Authorization": f"Basic {TOKEN}"})
    assert res.status_code == 401


def test_correct_token_accepted(client):
    res = client.get("/v1/lifecycle/status", headers=AUTH)
    assert res.status_code == 200
    assert res.json() == {"models": {}}


def test_bearer_scheme_case_insensitive(client):
    res = client.get("/v1/lifecycle/status", headers={"Authorization": f"bearer {TOKEN}"})
    assert res.status_code == 200


def test_health_exempt_from_token(client):
    res = client.get("/v1/health?check=/ready")
    assert res.status_code == 200
    assert res.json() == {"status": "ok"}


def test_health_exemption_is_get_only(client):
    assert client.post("/v1/health").status_code == 401


def test_auth_disabled_when_token_empty(caplog):
    with caplog.at_level("WARNING", logger="dunnelens.sidecar.auth"):
        app = _make_app("", SMALL_LIMITS)
        c = TestClient(app, base_url="http://127.0.0.1:8765")
        assert c.get("/v1/lifecycle/status").status_code == 200
        c.get("/v1/lifecycle/status")
    warnings = [r for r in caplog.records if "DISABLED" in r.getMessage()]
    assert len(warnings) == 1


def test_auth_disabled_still_checks_host_and_size():
    c = TestClient(_make_app("", SMALL_LIMITS), base_url="http://evil.example:8765")
    assert c.get("/v1/health").status_code == 403
    c = TestClient(_make_app("", SMALL_LIMITS), base_url="http://127.0.0.1:8765")
    assert c.post("/v1/json", content=b"x" * 1000).status_code == 413


def test_token_read_from_env(monkeypatch):
    monkeypatch.setenv("DUNNELENS_TOKEN", TOKEN)
    app = FastAPI()

    @app.get("/x")
    def x():
        return {}

    app.add_middleware(SidecarGuardMiddleware)
    c = TestClient(app, base_url="http://localhost")
    assert c.get("/x").status_code == 401
    assert c.get("/x", headers=AUTH).status_code == 200


def test_token_matches_helper():
    assert token_matches(f"Bearer {TOKEN}", TOKEN)
    assert not token_matches(None, TOKEN)
    assert not token_matches("Bearer", TOKEN)
    assert not token_matches(f"Bearer {TOKEN}x", TOKEN)


# --- Host allowlist --------------------------------------------------------

@pytest.mark.parametrize(
    "host",
    ["127.0.0.1", "127.0.0.1:8765", "localhost", "LOCALHOST:3000", "[::1]", "[::1]:49152"],
)
def test_allowed_hosts(host):
    assert host_is_allowed(host)


@pytest.mark.parametrize(
    "host",
    [None, "", "evil.example", "evil.example:8765", "127.0.0.1.evil.example", "localhost.evil",
     "127.0.0.2", "0.0.0.0:8765", "[::2]", "[::1", "localhost:abc", "127.0.0.1:80:80"],
)
def test_rejected_hosts(host):
    assert not host_is_allowed(host)


def test_bad_host_rejected_even_on_health():
    c = TestClient(_make_app(TOKEN, SMALL_LIMITS), base_url="http://rebind.example:8765")
    res = c.get("/v1/health")
    assert res.status_code == 403
    assert res.json() == {"error": "forbidden host", "code": "FORBIDDEN_HOST"}
    assert c.get("/v1/lifecycle/status", headers=AUTH).status_code == 403


def test_ipv6_loopback_host_accepted():
    c = TestClient(_make_app(TOKEN, SMALL_LIMITS), base_url="http://[::1]:8765")
    assert c.get("/v1/lifecycle/status", headers=AUTH).status_code == 200


# --- body size caps --------------------------------------------------------

def test_oversized_content_length_rejected(client):
    res = client.post("/v1/json", content=b"x" * 300, headers={**AUTH, "Content-Type": "application/json"})
    assert res.status_code == 413
    body = res.json()
    assert body["code"] == "PAYLOAD_TOO_LARGE"
    assert body["limit_bytes"] == 256


def test_body_under_cap_accepted(client):
    res = client.post("/v1/json", json={"texts": ["a", "b"]}, headers=AUTH)
    assert res.status_code == 200
    assert res.json() == {"n": 2}


def test_oversized_streaming_body_rejected(client):
    def gen():
        for _ in range(10):
            yield b"x" * 100  # 1000 bytes, chunked, no Content-Length

    res = client.post("/v1/json", content=gen(), headers=AUTH)
    assert "content-length" not in {k.lower() for k in res.request.headers}
    assert res.status_code == 413
    assert res.json()["code"] == "PAYLOAD_TOO_LARGE"


def test_oversized_multipart_upload_rejected(client):
    res = client.post("/v1/upload", files={"file": ("a.pdf", b"x" * 4096)}, headers=AUTH)
    assert res.status_code == 413


def test_multipart_upload_under_cap_accepted(client):
    res = client.post("/v1/upload", files={"file": ("a.pdf", b"x" * 100)}, headers=AUTH)
    assert res.status_code == 200
    assert res.json() == {"size": 100}


def test_unauthenticated_oversized_request_gets_401_not_413(client):
    assert client.post("/v1/json", content=b"x" * 300).status_code == 401


def test_default_route_limits():
    assert body_limit_for("/v1/ocr/pdf") == 210 * MB
    assert body_limit_for("/v1/parse/docx") >= 200 * MB
    # base64 of a 200 MB PDF is ~267 MB
    assert body_limit_for("/v1/parse/structure") >= (200 * MB * 4) // 3
    assert body_limit_for("/v1/math/extract") >= (200 * MB * 4) // 3
    assert body_limit_for("/v1/embed/batch") == 16 * MB
    assert body_limit_for("/v1/nlp/rerank-batch-multi") == 16 * MB
    assert body_limit_for("/v1/nlp/slice") == 64 * MB
    assert body_limit_for("/v1/tts/synthesize") == 1 * MB
    assert body_limit_for("/v1/lifecycle/warm") == DEFAULT_BODY_LIMIT
    assert all(v > 0 for v in ROUTE_BODY_LIMITS.values())
