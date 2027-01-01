"""Log redaction for the sidecar, mirroring backend/utils/redact.js.

install_log_redaction() swaps the logging record factory so every log record
(including uvicorn's access and error logs) is redacted when it is created,
whatever handler later prints it.
"""

from __future__ import annotations

import logging
import os
import re

MASK = "[REDACTED]"

_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\bsk-[A-Za-z0-9_-]{16,}"), MASK),
    (re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b"), MASK),
    (re.compile(r"\bhf_[A-Za-z0-9]{30,}\b"), MASK),
    (re.compile(r"\bgh[pousr]_[A-Za-z0-9]{36,}\b"), MASK),
    (re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"), MASK),
    (re.compile(r"\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}", re.IGNORECASE), r"\1 " + MASK),
    (
        re.compile(
            r"((?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|passwd|x-api-key)"
            r"[\"']?\s*[:=]\s*[\"']?)[^\s\"',;&}]+",
            re.IGNORECASE,
        ),
        r"\1" + MASK,
    ),
    (re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}"), "[email]"),
]


def _home_pattern() -> re.Pattern[str] | None:
    home = os.path.expanduser("~")
    if not home or len(home) < 3 or home == "~":
        return None
    variants = {home, home.replace("\\", "/"), home.replace("/", "\\")}
    flags = re.IGNORECASE if os.name == "nt" else 0
    return re.compile("|".join(re.escape(v) for v in variants), flags)


_HOME = _home_pattern()


def redact(text: str) -> str:
    if not isinstance(text, str) or not text:
        return text
    out = text
    for pattern, replacement in _PATTERNS:
        out = pattern.sub(replacement, out)
    if _HOME is not None:
        out = _HOME.sub("~", out)
    return out


_installed = False


def install_log_redaction() -> None:
    global _installed
    if _installed:
        return
    _installed = True
    base_factory = logging.getLogRecordFactory()

    def factory(*args, **kwargs):
        record = base_factory(*args, **kwargs)
        # Redact the format string and each argument separately: some formatters
        # (uvicorn's access log) unpack record.args as a tuple.
        try:
            if isinstance(record.msg, str):
                record.msg = redact(record.msg)
            if isinstance(record.args, tuple):
                record.args = tuple(redact(a) if isinstance(a, str) else a for a in record.args)
            elif isinstance(record.args, dict):
                record.args = {k: redact(v) if isinstance(v, str) else v for k, v in record.args.items()}
        except Exception:  # noqa: S110 - logging from here would recurse; never break logging
            pass
        return record

    logging.setLogRecordFactory(factory)
