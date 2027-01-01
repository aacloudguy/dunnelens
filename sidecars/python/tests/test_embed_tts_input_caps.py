"""Embed and TTS request-model caps (no model loading)."""
import os
import sys

import pytest
from pydantic import ValidationError

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

from embed.routes import EMBED_MAX_TEXT_CHARS, EmbedBatchRequest
from tts.routes import TTS_MAX_TEXT_CHARS, SynthesizeRequest


def test_embed_accepts_backend_batch():
    # Backend default: 16 chunks of <= 8000 chars.
    EmbedBatchRequest(texts=["t" * 8000] * 16)


def test_embed_text_too_long_rejected():
    with pytest.raises(ValidationError):
        EmbedBatchRequest(texts=["ok", "t" * (EMBED_MAX_TEXT_CHARS + 1)])


def test_tts_accepts_normal_sentence_and_ignores_extra_fields():
    req = SynthesizeRequest(text="Hello there.", voice="af_heart", speed=1.2, unknown_field=1)
    assert req.voice == "af_heart"
    assert not hasattr(req, "unknown_field")


def test_tts_text_and_voice_caps():
    with pytest.raises(ValidationError):
        SynthesizeRequest(text="t" * (TTS_MAX_TEXT_CHARS + 1))
    with pytest.raises(ValidationError):
        SynthesizeRequest(text="hi", voice="v" * 65)
