"""
Keeps the eSpeak NG data path short enough for libespeak-ng.

Kokoro's G2P (misaki) falls back to eSpeak NG for words it does not know, using
the library and data shipped in ``espeakng_loader``. libespeak-ng 1.52 copies
the data path into a 160-byte buffer (``N_PATH_HOME``) and appends
``/espeak-ng-data``; a longer path is cut off, the library falls back to its
compiled-in path (the wheel's CI build directory), finds no ``phontab`` and
calls ``exit()``, taking the whole sidecar down. Inside an app bundle the path
is ``<install dir>/DunneLens.app/Contents/Resources/sidecar/_internal/
espeakng_loader/espeak-ng-data``, so an install folder of ~70 characters is
enough to hit it.

``prepare_espeak()`` runs before the G2P is built. When the path is too long it
copies the files English needs (about 1.5 MB) to a temp folder, which is
short and reused by later launches, and points phonemizer there. A symlink would not do: phonemizer
resolves the path. If no short copy can be made, it points phonemizer at a
directory that does not exist, so building the fallback raises and both
pipelines (KPipeline and OnnxKokoro) run without it instead of crashing.
"""

from __future__ import annotations

import hashlib
import os
import shutil
import tempfile

# N_PATH_HOME is 160 bytes including the NUL; "/espeak-ng-data" and the file
# names appended later need the rest. The venv path is ~125, /Applications ~95.
MAX_DATA_PATH_BYTES = 140
_EN_FILES = ("phontab", "phonindex", "phondata", "intonations", "en_dict")
_EN_DIRS = ("lang", "voices")
_DONE = ".complete"
_MISSING = os.path.join(tempfile.gettempdir(), "dunnelens-espeak-unavailable")


def is_short_enough(path: str) -> bool:
    return len(os.fsencode(path)) <= MAX_DATA_PATH_BYTES


def copy_english_data(src: str, base: str | None = None) -> str:
    """Copies the English eSpeak data from ``src`` to a short folder under ``base`` (the temp dir); returns it.

    The folder name is keyed on ``src`` and its phontab, so every launch of the
    same install reuses one copy instead of leaving a new one behind (the shell
    stops the sidecar with SIGTERM/SIGKILL, so exit hooks would not run). It is
    filled in a scratch folder and renamed into place, so a half-written copy is
    never used.
    """
    base = base or tempfile.gettempdir()
    st = os.stat(os.path.join(src, "phontab"))
    key = hashlib.sha256(f"{os.path.realpath(src)}|{st.st_size}|{st.st_mtime_ns}".encode()).hexdigest()[:12]
    dest = os.path.join(base, f"dl-espeak-{key}")
    if os.path.isfile(os.path.join(dest, _DONE)):
        return dest
    work = tempfile.mkdtemp(prefix="dl-espeak-tmp-", dir=base)
    try:
        for name in _EN_FILES:
            shutil.copy2(os.path.join(src, name), os.path.join(work, name))
        for name in _EN_DIRS:
            shutil.copytree(os.path.join(src, name), os.path.join(work, name))
        open(os.path.join(work, _DONE), "w").close()
        shutil.rmtree(dest, ignore_errors=True)  # an incomplete copy from an interrupted run
        try:
            os.rename(work, dest)
        except OSError:
            if not os.path.isfile(os.path.join(dest, _DONE)):  # not another process winning the race
                raise
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return dest


def prepare_espeak() -> str | None:
    """Makes the eSpeak data path safe; returns the path in use, or None if there is no fallback."""
    try:
        from misaki import espeak  # type: ignore[import-untyped]  # noqa: F401 - sets the loader's paths
        from phonemizer.backend.espeak.wrapper import EspeakWrapper  # type: ignore[import-untyped]
    except Exception:  # no eSpeak: the pipelines already handle that
        return None

    current = EspeakWrapper._ESPEAK_DATA_PATH
    if not current or is_short_enough(str(current)):
        return current

    try:
        short = copy_english_data(str(current))
    except OSError as e:
        short = None
        print(f"[TTS] eSpeak data could not be copied to a short path ({e})")
    if short is None or not is_short_enough(short):
        print("[TTS] The app's install path is too long for eSpeak NG; unknown words are skipped. "
              "Moving DunneLens to /Applications fixes this.")
        EspeakWrapper.set_data_path(_MISSING)
        return None
    print(f"[TTS] eSpeak data path is too long for libespeak-ng; using a copy at {short}")
    EspeakWrapper.set_data_path(short)
    return short
