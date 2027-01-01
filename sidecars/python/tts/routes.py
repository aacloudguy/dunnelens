"""
sidecars/python/tts/routes.py

FastAPI routes for Kokoro TTS synthesis and status.
"""

from fastapi import APIRouter, Response, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

import model_memory
from lifecycle import lifecycle_manager

from .synthesize import (
    VOICE_WHITELIST,
    InputTooLongError,
    ModelNotInstalledError,
    UnsupportedLanguageError,
    available_voices,
    estimate_duration_ms,
    is_model_installed,
    synthesize_sentence,
)

router = APIRouter(prefix="", tags=["tts"])


# Input caps. synthesize_sentence() already rejects cleaned text over 1,000
# characters with INPUT_TOO_LONG; the raw cap is 4x that so markup/whitespace
# that cleaning strips never trips the schema first. Voices are short names
# from VOICE_WHITELIST.
TTS_MAX_TEXT_CHARS = 4_000
TTS_MAX_VOICE_CHARS = 64
TTS_MAX_FORMAT_CHARS = 16


class SynthesizeRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    text: str = Field(max_length=TTS_MAX_TEXT_CHARS)
    voice: str | None = Field(default="af_heart", max_length=TTS_MAX_VOICE_CHARS)
    speed: float | None = 1.0
    format: str | None = Field(default="wav", max_length=TTS_MAX_FORMAT_CHARS)


@router.post("/v1/tts/synthesize")
def synthesize_endpoint(payload: SynthesizeRequest):
    """
    Synthesizes a sentence to 24kHz 16-bit mono WAV audio.
    Acquires 'tts' model lock through LifecycleManager.
    """
    try:
        with lifecycle_manager.acquire("tts"):
            wav_bytes = synthesize_sentence(
                text=payload.text,
                voice=payload.voice or "af_heart",
                speed=payload.speed or 1.0,
            )

        voice_name = payload.voice if (payload.voice and payload.voice in VOICE_WHITELIST) else "af_heart"
        duration_ms = estimate_duration_ms(wav_bytes)

        return Response(
            content=wav_bytes,
            media_type="audio/wav",
            headers={
                "X-TTS-Voice": voice_name,
                "X-TTS-Sample-Rate": "24000",
                "X-TTS-Duration-Ms": str(duration_ms),
                "X-TTS-Character-Count": str(len(payload.text)),
            },
        )
    except ModelNotInstalledError as e:
        return JSONResponse(
            status_code=status.HTTP_404_NOT_FOUND,
            content={
                "status": "error",
                "code": "MODEL_NOT_INSTALLED",
                "message": str(e),
                "model": "tts",
            },
        )
    except UnsupportedLanguageError as e:
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            content={
                "status": "error",
                "code": "UNSUPPORTED_LANGUAGE",
                "message": str(e),
                "model": "tts",
            },
        )
    except InputTooLongError as e:
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content={
                "status": "error",
                "code": "INPUT_TOO_LONG",
                "message": str(e),
                "model": "tts",
            },
        )
    except ValueError as e:
        msg = str(e)
        if "cannot find the requested files" in msg or "offline mode is enabled" in msg or "EntryNotFound" in type(e).__name__:
            return JSONResponse(
                status_code=status.HTTP_404_NOT_FOUND,
                content={
                    "status": "error",
                    "code": "MODEL_NOT_INSTALLED",
                    "message": msg,
                    "model": "tts",
                },
            )
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content={
                "status": "error",
                "code": "INVALID_INPUT",
                "message": msg,
                "model": "tts",
            },
        )
    except Exception as e:
        import sys
        print(f"[TTS Error] synthesize_endpoint unhandled exception: {type(e).__name__}: {e}", file=sys.stderr)
        msg = str(e)
        if "cannot find the requested files" in msg or "offline mode is enabled" in msg:
            return JSONResponse(
                status_code=status.HTTP_404_NOT_FOUND,
                content={
                    "status": "error",
                    "code": "MODEL_NOT_INSTALLED",
                    "message": msg,
                    "model": "tts",
                },
            )
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={
                "status": "error",
                "code": "SYNTHESIS_FAILED",
                "message": msg,
                "model": "tts",
            },
        )


@router.get("/v1/tts/status")
def status_endpoint():
    """
    Returns the current readiness and lifecycle state of the TTS engine.
    """
    state = lifecycle_manager.get_state("tts") or "UNLOADED"
    installed = is_model_installed()
    available = available_voices()
    return {
        "ready": state == "LOADED",
        "modelState": state,
        "installed": installed,
        "voices": VOICE_WHITELIST,
        "availableVoices": available,
        # For the Reader's "Loading the voice" line: how long this load has run,
        # and the median of recent loads on this machine (None = no history yet).
        "loadingSeconds": lifecycle_manager.loading_seconds("tts"),
        "typicalLoadSeconds": model_memory.typical_load_seconds("tts"),
        "loadCount": model_memory.load_count("tts"),
    }

