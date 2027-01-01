"""Request guard for the sidecar: Host allowlist, bearer token and body size caps.

Shared auth contract (Tauri shell, Node backend and sidecar all follow it):

* The Tauri shell generates a random per-launch token (64 lowercase hex chars)
  and hands it to the sidecar in the ``DUNNELENS_TOKEN`` environment variable.
* Every request must carry ``Authorization: Bearer <token>``. A missing or wrong
  token gets 401 ``{"error": "unauthorized", "code": "UNAUTHORIZED"}``.
* ``GET /v1/health`` is exempt from the token check (readiness polling; it
  returns no sensitive data).
* If ``DUNNELENS_TOKEN`` is unset or empty, the token check is disabled
  (dev/test mode) and one warning is logged. The Host allowlist and size caps
  still apply in that mode.
* The Host header must be ``127.0.0.1``, ``localhost`` or ``[::1]`` (any port),
  otherwise 403 ``{"error": "forbidden host", "code": "FORBIDDEN_HOST"}``. This
  defeats DNS rebinding and applies to every route, health included.

Body size caps are enforced twice: up front from ``Content-Length``, and while
the body streams in (chunked uploads without ``Content-Length``). Either path
answers 413 ``{"error": "payload too large", "code": "PAYLOAD_TOO_LARGE", ...}``.

This is a pure ASGI middleware so it never buffers the body itself.
"""

from __future__ import annotations

import hmac
import json
import logging
import os
from collections.abc import Awaitable, Callable, Iterable, MutableMapping
from typing import Any

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
ASGIApp = Callable[[Scope, Receive, Send], Awaitable[None]]

logger = logging.getLogger("dunnelens.sidecar.auth")

TOKEN_ENV = "DUNNELENS_TOKEN"
HEALTH_PATH = "/v1/health"
ALLOWED_HOSTS = frozenset({"127.0.0.1", "localhost", "[::1]"})

MB = 1024 * 1024

# Body size caps in bytes, matched by longest path prefix.
#
# The backend import ceiling is IMPORT_MAX_SIZE_MB = 200 (backend/config.js
# clamps it to 50-200 MB), so upload routes must accept a 200 MB file.
#
# * Multipart uploads (ocr/pdf, parse/docx, parse/rtf): 200 MB file plus
#   multipart framing -> 210 MB.
# * Base64-in-JSON PDF routes (parse/structure, parse/pdf-tables, math/extract): base64 inflates
#   by 4/3, so a 200 MB PDF is ~267 MB of JSON -> 280 MB.
# * Whole-text NLP routes (split, chunk, slice): the backend sends whole
#   chapter or book text. A very long novel is ~3-6 MB of text; JSON escaping
#   and per-section metadata at most double that -> 64 MB leaves wide headroom.
# * Embed and rerank: <=32 texts / <=1,000 candidates of a few KB each -> 16 MB.
# * TTS: one sentence of <=1,000 characters -> 1 MB.
# * Export to PDF: a book's Lens Reading plus its original text as HTML. The
#   largest test book is 3 MB; a very long novel with markup is ~15 MB -> 64 MB.
# * Everything else (lifecycle, status, ready): no meaningful body -> 1 MB.
ROUTE_BODY_LIMITS: dict[str, int] = {
    "/v1/ocr/pdf": 210 * MB,
    "/v1/parse/docx": 210 * MB,
    "/v1/parse/rtf": 210 * MB,
    "/v1/parse/structure": 280 * MB,
    "/v1/parse/pdf-tables": 280 * MB,
    "/v1/parse/pdf-text": 280 * MB,
    "/v1/parse/pdf-figures": 280 * MB,
    "/v1/math/extract": 280 * MB,
    "/v1/nlp/split": 64 * MB,
    "/v1/nlp/chunk": 64 * MB,
    "/v1/nlp/slice": 64 * MB,
    "/v1/nlp/rerank": 16 * MB,  # also covers rerank-batch and rerank-batch-multi
    "/v1/embed": 16 * MB,
    "/v1/tts": 1 * MB,
    "/v1/export/pdf": 64 * MB,
}
DEFAULT_BODY_LIMIT = 1 * MB


def body_limit_for(path: str, limits: dict[str, int] | None = None) -> int:
    """Return the body cap for ``path`` using the longest matching prefix."""
    table = ROUTE_BODY_LIMITS if limits is None else limits
    best = ""
    for prefix in table:
        if path.startswith(prefix) and len(prefix) > len(best):
            best = prefix
    return table[best] if best else DEFAULT_BODY_LIMIT


def host_is_allowed(host_header: str | None) -> bool:
    """True when the Host header names a loopback host (any port, or none)."""
    if not host_header:
        return False
    host = host_header.strip().lower()
    if host.startswith("["):
        end = host.find("]")
        if end == -1:
            return False
        name, rest = host[: end + 1], host[end + 1 :]
    else:
        name, sep, rest = host.partition(":")
        rest = sep + rest
    if rest and not (rest.startswith(":") and rest[1:].isdigit()):
        return False
    return name in ALLOWED_HOSTS


def _header(scope: Scope, name: bytes) -> str | None:
    for key, value in scope.get("headers") or []:
        if key.lower() == name:
            return value.decode("latin-1")
    return None


def token_matches(auth_header: str | None, expected: str) -> bool:
    """Constant-time check of an ``Authorization: Bearer <token>`` header."""
    if not auth_header:
        return False
    scheme, _, presented = auth_header.strip().partition(" ")
    if scheme.lower() != "bearer":
        return False
    return hmac.compare_digest(presented.strip().encode("utf-8"), expected.encode("utf-8"))


class _BodyTooLarge(Exception):
    pass


async def _send_json(send: Send, status: int, payload: dict[str, Any]) -> None:
    body = json.dumps(payload).encode("utf-8")
    await send(
        {
            "type": "http.response.start",
            "status": status,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode("ascii")),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})


def _too_large_payload(limit: int) -> dict[str, Any]:
    return {"error": "payload too large", "code": "PAYLOAD_TOO_LARGE", "limit_bytes": limit}


class SidecarGuardMiddleware:
    """ASGI middleware applying the Host allowlist, token auth and body caps."""

    def __init__(
        self,
        app: ASGIApp,
        token: str | None = None,
        *,
        read_env: bool = True,
        body_limits: dict[str, int] | None = None,
        exempt_paths: Iterable[str] = (HEALTH_PATH,),
    ) -> None:
        self.app = app
        if token is None and read_env:
            token = os.environ.get(TOKEN_ENV, "")
        self.token = (token or "").strip()
        self.body_limits = body_limits
        self.exempt_paths = frozenset(exempt_paths)
        if not self.token:
            logger.warning(
                "%s is not set: sidecar token auth is DISABLED (dev/test mode). "
                "Host allowlist and body size caps remain active.",
                TOKEN_ENV,
            )

    @property
    def auth_enabled(self) -> bool:
        return bool(self.token)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        scope_type = scope.get("type")
        if scope_type not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return

        if not host_is_allowed(_header(scope, b"host")):
            if scope_type == "websocket":
                await send({"type": "websocket.close", "code": 1008})
                return
            await _send_json(send, 403, {"error": "forbidden host", "code": "FORBIDDEN_HOST"})
            return

        path = scope.get("path", "")
        method = scope.get("method", "GET")
        exempt = method == "GET" and path in self.exempt_paths
        authorized = exempt or not self.auth_enabled or token_matches(
            _header(scope, b"authorization"), self.token
        )
        if not authorized:
            if scope_type == "websocket":
                await send({"type": "websocket.close", "code": 1008})
                return
            await _send_json(send, 401, {"error": "unauthorized", "code": "UNAUTHORIZED"})
            return

        if scope_type != "http":
            await self.app(scope, receive, send)
            return

        limit = body_limit_for(path, self.body_limits)
        content_length = _header(scope, b"content-length")
        if content_length is not None:
            try:
                declared = int(content_length)
            except ValueError:
                await _send_json(send, 400, {"error": "bad content-length", "code": "BAD_REQUEST"})
                return
            if declared > limit:
                await _send_json(send, 413, _too_large_payload(limit))
                return

        await self._call_with_streaming_cap(scope, receive, send, limit)

    async def _call_with_streaming_cap(
        self, scope: Scope, receive: Receive, send: Send, limit: int
    ) -> None:
        received = 0
        exceeded = False
        response_started = False

        async def capped_receive() -> Message:
            nonlocal received, exceeded
            message = await receive()
            if message.get("type") == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    exceeded = True
                    raise _BodyTooLarge()
            return message

        async def guarded_send(message: Message) -> None:
            nonlocal response_started
            if exceeded:
                # The app may turn our exception into its own error response
                # (FastAPI maps body-read errors to 400). Replace it with 413.
                if message.get("type") == "http.response.start" and not response_started:
                    response_started = True
                    await _send_json(send, 413, _too_large_payload(limit))
                return
            if message.get("type") == "http.response.start":
                response_started = True
            await send(message)

        try:
            await self.app(scope, capped_receive, guarded_send)
        except _BodyTooLarge:
            if not response_started:
                await _send_json(send, 413, _too_large_payload(limit))
        except Exception:
            if not exceeded:
                raise
            if not response_started:
                await _send_json(send, 413, _too_large_payload(limit))
