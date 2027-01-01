"""
sidecars/python/tts/synthesize.py

Synthesis engine for Kokoro-82M TTS.
Provides sentence-level 24kHz 16-bit mono PCM WAV audio generation.
"""

import contextlib
import io
import os
import re
import sys
import unicodedata
import wave

_sidecar_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if _sidecar_root not in sys.path:
    sys.path.insert(0, _sidecar_root)

def _resolve_kokoro_dir() -> str:
    if os.environ.get('DUNNELENS_KOKORO_DIR'):
        return os.environ['DUNNELENS_KOKORO_DIR']
    from common import model_dir
    return os.path.join(model_dir(), 'kokoro')


MODEL_DIR = _resolve_kokoro_dir()

VOICE_WHITELIST = ['af_heart', 'am_adam', 'bf_alice', 'bm_george']


class ModelNotInstalledError(Exception):
    """Raised when Kokoro model weights or package are not found."""


class UnsupportedLanguageError(Exception):
    """Raised when input text contains predominantly non-Latin/non-English scripts."""


class InputTooLongError(Exception):
    """Raised when input text exceeds 1,000 characters."""


_engine = None


def _resolve_voice_path(voice_name: str) -> str | None:
    """
    Finds the absolute path to a Kokoro voice file (.pt) across local locations,
    preventing any unexpected calls to Hugging Face Hub in offline mode.
    """
    if not voice_name or not isinstance(voice_name, str):
        return None

    clean_voice = voice_name.strip()
    if clean_voice.lower().endswith('.pt'):
        clean_voice = clean_voice[:-3]
    clean_voice = os.path.basename(clean_voice).lower().strip()
    filename = f"{clean_voice}.pt"

    candidate_dirs = [
        # 1. Kokoro model directory / voices (the managed, hash-pinned location)
        os.path.join(MODEL_DIR, "voices"),
        MODEL_DIR,
        # 2. Project / repo paths (dev only)
        os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "models", "kokoro", "voices")),
        os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "models", "kokoro")),
        os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "resources", "models", "kokoro", "voices")),
        os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "resources", "models", "kokoro")),
    ]

    for c_dir in candidate_dirs:
        candidate_file = os.path.join(c_dir, filename)
        if os.path.isfile(candidate_file):
            return candidate_file

    # 4. Search in HuggingFace cache snapshots (offline local cache)
    hf_homes = [
        os.environ.get("HF_HOME"),
        os.path.expanduser(os.path.join("~", ".cache", "huggingface")),
    ]
    for hf_home in hf_homes:
        if not hf_home or not os.path.isdir(hf_home):
            continue
        snapshots_dir = os.path.join(hf_home, "hub", "models--hexgrad--Kokoro-82M", "snapshots")
        if os.path.isdir(snapshots_dir):
            try:
                for snap in os.listdir(snapshots_dir):
                    v_file = os.path.join(snapshots_dir, snap, "voices", filename)
                    if os.path.isfile(v_file):
                        # Copy to MODEL_DIR/voices so subsequent lookups are local and immediate
                        # The copy is a cache: if it fails, use the snapshot file in place.
                        with contextlib.suppress(OSError):
                            target_dir = os.path.join(MODEL_DIR, "voices")
                            os.makedirs(target_dir, exist_ok=True)
                            target_file = os.path.join(target_dir, filename)
                            if not os.path.exists(target_file):
                                import shutil
                                shutil.copyfile(v_file, target_file)
                                return target_file
                        return v_file
            except OSError:
                pass  # unreadable cache folder: no voice from here

    return None


def get_model_path() -> str:
    return os.path.join(MODEL_DIR, 'kokoro-v1_0.pth')


def get_onnx_model_root() -> str:
    """onnx-community/Kokoro-82M-v1.0-ONNX (``kokoro-onnx`` in backend/config/models.json)."""
    from common import model_dir
    return os.path.join(model_dir(), 'onnx', 'models--onnx-community--Kokoro-82M-v1.0-ONNX')


def is_model_installed() -> bool:
    from common import engine
    if engine() == 'onnx':
        root = get_onnx_model_root()
        return os.path.exists(os.path.join(root, 'onnx', 'model.onnx')) and os.path.exists(os.path.join(root, 'tokenizer.json'))
    return os.path.exists(get_model_path())


def available_voices() -> list:
    """Whitelisted voices whose pack is on disk for the active engine."""
    from common import engine
    if engine() == 'onnx':
        vdir = os.path.join(get_onnx_model_root(), 'voices')
        return [v for v in VOICE_WHITELIST if os.path.isfile(os.path.join(vdir, f"{v}.bin"))]
    return [v for v in VOICE_WHITELIST if _resolve_voice_path(v) is not None]


def load_engine():
    """Loads Kokoro under the device lock (see common.inference_guard).

    Kokoro is small (82M) and builds straight onto the device, so unlike the
    embedder and reranker the whole load holds the lock.
    """
    if _engine is not None:
        return _engine
    from common import inference_guard
    with inference_guard():
        return _load_engine_unlocked()


def _load_engine_unlocked():
    """
    Loads Kokoro pipeline. Uses lazy import so the sidecar can boot
    even if the kokoro package or model weights are absent.
    """
    global _engine
    if _engine is not None:
        return _engine

    from common import engine
    if engine() == 'onnx':
        _engine = _load_onnx_engine()
        return _engine

    model_path = get_model_path()
    if not os.path.exists(model_path):
        raise ModelNotInstalledError(f"Kokoro weights not found at {model_path}")

    from common import warm_torch_libraries
    warm_torch_libraries()  # keeps import torch from freezing /v1/tts/status
    try:
        import torch  # noqa: F401  # availability check: no torch means Kokoro cannot run
        from kokoro import KModel, KPipeline

        from security.integrity import (
            load_verified_checkpoint_stream,
            safe_torch_load,
            verify_model_file,
        )
    except ImportError as e:
        raise ModelNotInstalledError(f"Kokoro library not installed: {e}")

    from common import pick_device
    from tts.espeak_path import prepare_espeak
    prepare_espeak()  # before KPipeline builds its eSpeak fallback
    device = pick_device()
    print(f"[TTS] Loading Kokoro pipeline from {model_path} (device={device})...")
    try:
        model_dir = os.path.dirname(model_path)
        config_path = os.path.join(model_dir, 'config.json')

        if not os.path.exists(config_path):
            candidate_fallback_paths = [
                os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'models', 'kokoro', 'config.json')),
                os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..', 'backend', 'config', 'kokoro-config.json')),
                os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..', 'resources', 'models', 'kokoro', 'config.json')),
            ]
            for candidate in candidate_fallback_paths:
                if os.path.exists(candidate):
                    try:
                        import shutil
                        os.makedirs(model_dir, exist_ok=True)
                        shutil.copyfile(candidate, config_path)
                    except OSError:
                        config_path = candidate
                    break

        if os.path.exists(config_path):
            verify_model_file(config_path)
            print(f"[TTS] Found local Kokoro config at {config_path}")
            model_stream = load_verified_checkpoint_stream(model_path)
            try:
                kmodel = KModel(repo_id='hexgrad/Kokoro-82M', config=config_path, model=model_stream).to(device).eval()
                _engine = KPipeline(lang_code='a', repo_id='hexgrad/Kokoro-82M', model=kmodel, device=device)
            except TypeError:
                try:
                    model_stream.seek(0)
                    kmodel = KModel(config=config_path, model=model_stream).to(device).eval()
                    _engine = KPipeline(lang_code='a', model=kmodel, device=device)
                except TypeError:
                    model_stream.seek(0)
                    _engine = KPipeline(lang_code='a', model=model_stream, config=config_path, device=device)
        else:
            if os.environ.get("HF_HUB_OFFLINE") == "1":
                raise ModelNotInstalledError(
                    f"Kokoro config.json was not found in {model_dir} and HF_HUB_OFFLINE=1 prevents downloading it from HuggingFace."
                )
            model_stream = load_verified_checkpoint_stream(model_path)
            try:
                kmodel = KModel(repo_id='hexgrad/Kokoro-82M', model=model_stream).to(device).eval()
                _engine = KPipeline(lang_code='a', repo_id='hexgrad/Kokoro-82M', model=kmodel, device=device)
            except Exception:
                model_stream.seek(0)
                _engine = KPipeline(lang_code='a', model=model_stream, device=device)

        # Attach offline voice resolver to pipeline so it never invokes hf_hub_download
        def _custom_load_single_voice(voice: str):
            if hasattr(_engine, 'voices') and voice in _engine.voices:
                return _engine.voices[voice]
            clean_name = str(voice or '').strip().lower()
            clean_name = clean_name.removesuffix('.pt')
            clean_name = os.path.basename(clean_name).strip().lower()
            if hasattr(_engine, 'voices') and clean_name in _engine.voices:
                return _engine.voices[clean_name]

            v_path = _resolve_voice_path(clean_name)
            if v_path and os.path.isfile(v_path):
                pack = safe_torch_load(v_path, weights_only=True)
                if hasattr(_engine, 'voices'):
                    _engine.voices[voice] = pack
                    _engine.voices[clean_name] = pack
                return pack

            raise ModelNotInstalledError(
                f"Kokoro voice '{clean_name}' not found locally. Please ensure voice weights are installed in {os.path.join(MODEL_DIR, 'voices')}."
            )

        _engine.load_single_voice = _custom_load_single_voice

        # Pre-load all whitelisted voices if available
        for v in VOICE_WHITELIST:
            try:
                _custom_load_single_voice(v)
            except Exception as e:
                print(f"[TTS] Pre-loading voice {v} notice: {e}")

        print("[TTS] Kokoro pipeline loaded successfully.")
        return _engine
    except Exception as e:
        print(f"[TTS Error] Failed to load Kokoro pipeline: {e}", file=sys.stderr)
        raise


def _load_onnx_engine():
    """Kokoro on ONNX Runtime (CPU, fp32): Intel Macs, or DUNNELENS_ENGINE=onnx."""
    root = get_onnx_model_root()
    if not is_model_installed():
        raise ModelNotInstalledError(f"Kokoro ONNX model not found at {root}")
    try:
        from security.integrity import verify_model_dir
        from tts.kokoro_onnx import OnnxKokoro
    except ImportError as e:
        raise ModelNotInstalledError(f"Kokoro ONNX dependencies not installed: {e}")
    print(f"[TTS] Loading Kokoro (engine=onnx, device=cpu) from {root}...")
    try:
        # Load only the pinned, hash-verified local copy (model, tokenizer, voices).
        verify_model_dir(root)
        model = OnnxKokoro(root, VOICE_WHITELIST)
        print("[TTS] Kokoro ONNX loaded successfully.")
        return model
    except Exception as e:
        print(f"[TTS Error] Failed to load Kokoro ONNX: {e}", file=sys.stderr)
        raise


def unload_engine(model=None):
    """
    Unloads the engine and releases RAM and accelerator (CUDA/MPS) memory.
    """
    global _engine
    print("[TTS] Unloading Kokoro engine...")
    _engine = None
    del model
    import gc
    gc.collect()
    from common import empty_device_cache
    empty_device_cache()


def is_predominantly_non_latin(text: str) -> bool:
    """
    Checks if text is predominantly composed of non-Latin characters.
    Ignores whitespace, common digits, and punctuation.
    """
    letters = [c for c in text if c.isalpha()]
    if not letters:
        return False

    latin_count = sum(
        1 for c in letters
        if ord(c) < 0x250 or 'LATIN' in unicodedata.name(c, '')
    )
    non_latin_count = len(letters) - latin_count
    return non_latin_count > latin_count


def sanitize_text(text: str) -> str:
    """
    Cleans citation tags, collapses whitespace, and NFC normalizes.
    """
    if not text:
        return ""
    # Strip citation brackets e.g. [Source 1], (Sources 1-3)
    cleaned = re.sub(r'\s*\[Source \d+\]', '', text)
    cleaned = re.sub(r'\s*\(Sources? \d+(?:\s*-\s*\d+)?(?:\s*,\s*\d+(?:\s*-\s*\d+)?)*\)', '', cleaned)
    # Normalize unicode to NFC
    cleaned = unicodedata.normalize('NFC', cleaned)
    # Collapse whitespace
    cleaned = re.sub(r'\s+', ' ', cleaned).strip()
    return cleaned


def estimate_duration_ms(wav_bytes: bytes) -> int:
    """
    Calculates audio duration in milliseconds from 24kHz 16-bit mono WAV PCM data.
    44-byte standard RIFF header is excluded.
    """
    pcm_bytes = max(0, len(wav_bytes) - 44)
    # 24,000 samples/sec * 2 bytes/sample (16-bit mono) = 48,000 bytes/sec
    return round((pcm_bytes / (24000 * 2)) * 1000)


def synthesize_sentence(text: str, voice: str = 'af_heart', speed: float = 1.0) -> bytes:
    """
    Synthesizes a single sentence into 24kHz 16-bit mono WAV bytes.
    """
    if not text or not isinstance(text, str) or not text.strip():
        raise ValueError("Text cannot be empty")

    cleaned = sanitize_text(text)
    if not cleaned:
        # Generate 250ms silence WAV so citation-only sentences do not crash playback
        sample_rate = 24000
        silence_samples = int(sample_rate * 0.25)
        raw_pcm_bytes = b"\x00\x00" * silence_samples
        buf = io.BytesIO()
        with wave.open(buf, 'wb') as wav_file:
            wav_file.setnchannels(1)
            wav_file.setsampwidth(2)
            wav_file.setframerate(sample_rate)
            wav_file.writeframes(raw_pcm_bytes)
        return buf.getvalue()

    if len(cleaned) > 1000:
        raise InputTooLongError(
            f"Input text length ({len(cleaned)}) exceeds maximum allowed limit of 1000 characters."
        )

    if is_predominantly_non_latin(cleaned):
        raise UnsupportedLanguageError(
            "Predominantly non-English/non-Latin scripts are not supported in v1.0."
        )

    norm_voice = (voice or 'af_heart').lower().strip()
    if norm_voice not in VOICE_WHITELIST:
        norm_voice = 'af_heart'

    clamped_speed = max(0.5, min(2.0, float(speed if speed is not None else 1.0)))

    # Ensure engine is loaded
    engine = load_engine()

    try:
        import numpy as np
    except ImportError:
        np = None  # type: ignore[assignment]  # optional dependency

    # Call Kokoro pipeline
    # Kokoro generator yields tuples: (graphemes, phonemes, audio)
    audio_chunks = []
    # The generator runs the model lazily, so hold the device lock for the
    # whole loop (see common.inference_guard).
    from common import inference_guard
    with inference_guard():
        for _, _, audio in engine(cleaned, voice=norm_voice, speed=clamped_speed):
            if audio is not None:
                if hasattr(audio, 'numpy'):
                    audio = audio.numpy()
                audio_chunks.append(audio)

    if not audio_chunks:
        raise RuntimeError("Kokoro engine produced no audio output.")

    if np is not None:
        full_audio = np.concatenate(audio_chunks)
        # Convert float32 [-1.0, 1.0] to int16 PCM [-32768, 32767]
        pcm_int16 = (full_audio * 32767).clip(-32768, 32767).astype(np.int16)
        raw_pcm_bytes = pcm_int16.tobytes()
    else:
        import array
        raw_pcm_bytes = b"".join(
            array.array('h', [int(max(-1.0, min(1.0, float(x))) * 32767) for x in chunk]).tobytes()
            for chunk in audio_chunks
        )

    # Encode to 24kHz 16-bit mono WAV
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as wav_file:
        wav_file.setnchannels(1)      # Mono
        wav_file.setsampwidth(2)      # 16-bit
        wav_file.setframerate(24000)  # 24kHz
        wav_file.writeframes(raw_pcm_bytes)

    return buf.getvalue()

