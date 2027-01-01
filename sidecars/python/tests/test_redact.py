"""Sidecar log redaction (dummy values only)."""
import logging
import os

from security.redact import MASK, install_log_redaction, redact


def test_masks_keys_tokens_and_emails():
    out = redact("k=sk-test-0000aaaa1111bbbb2222 Authorization: Bearer abc.def.ghi-123456 jane@example.org")
    assert "sk-test-0000aaaa" not in out
    assert f"Bearer {MASK}" in out
    assert "[email]" in out


def test_masks_home_directory():
    p = os.path.join(os.path.expanduser("~"), "books", "a.pdf")
    assert redact(p).startswith("~")


def test_plain_text_untouched():
    s = "embedded 12 chunks in 80ms"
    assert redact(s) == s


def test_log_records_are_redacted_and_tuple_args_preserved(caplog):
    install_log_redaction()
    logger = logging.getLogger("redact-test")
    with caplog.at_level(logging.INFO, logger="redact-test"):
        logger.info('%s - "%s %s" %d', "127.0.0.1", "GET", "/v1/x?api_key=dummy999", 200)
    rec = caplog.records[-1]
    assert isinstance(rec.args, tuple) and len(rec.args) == 4
    assert "dummy999" not in rec.getMessage()
