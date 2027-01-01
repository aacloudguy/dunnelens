"""
How long models stay loaded when idle, and how long they take to load here.

Users choose the trade-off in Settings -> Performance ("models.unloadAfter",
docs in the in-app Help). Node is the only writer of settings.json; the
sidecar reads it here, at most once per file change, from the lifecycle
daemon's 10 s tick. So a changed setting takes effect within one tick without
any extra endpoint.

Load times feed that setting's help text ("reloading takes about N s on this
Mac"). They are measured, not guessed, and kept per model (the last 10 loads)
in <data dir>/model-load-times.json when DUNNELENS_DATA_DIR is set, which the
desktop shell always does. Without it (tests, ad-hoc runs) they stay in memory.
"""

from __future__ import annotations

import json
import os
import statistics
import threading
from typing import Any

# Models governed by "models.unloadAfter": the search and attribution models.
# TTS has its own "keep loaded" switch (tts.keepLoaded); OCR keeps its default.
POLICY_MODELS = frozenset({"embed", "reranker"})

# Values the setting can take, in minutes ("auto" and "never" are special).
UNLOAD_AFTER_CHOICES = ("auto", "2", "10", "30", "never")

# An explicit env var still wins over the setting (developer override).
ENV_OVERRIDES = {"embed": "SIDECAR_EMBED_IDLE_SEC", "reranker": "SIDECAR_RERANKER_IDLE_SEC"}

LOAD_HISTORY_LEN = 10
LOAD_TIMES_FILE = "model-load-times.json"

_lock = threading.Lock()
_settings_cache: dict[str, Any] = {"path": None, "mtime": None, "data": {}}
_load_times: dict[str, list[float]] | None = None


def settings_path() -> str:
    """settings.json as Node writes it: $SETTINGS_FILE_PATH (set by the desktop
    shell), else the repo's storage/settings.json (npm start in development)."""
    explicit = os.environ.get("SETTINGS_FILE_PATH")
    if explicit:
        return explicit
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    return os.path.join(root, "storage", "settings.json")


def read_settings() -> dict[str, Any]:
    """settings.json contents, re-read only when the file changes. {} if absent
    or unreadable (the defaults then apply)."""
    path = settings_path()
    try:
        mtime = os.stat(path).st_mtime_ns
    except OSError:
        return {}
    with _lock:
        if _settings_cache["path"] == path and _settings_cache["mtime"] == mtime:
            return _settings_cache["data"]
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            data = {}
    except (OSError, ValueError):
        data = {}
    with _lock:
        _settings_cache.update(path=path, mtime=mtime, data=data)
    return data


def unload_after_choice() -> str:
    raw = (read_settings().get("models") or {}).get("unloadAfter", "auto")
    raw = str(raw)
    return raw if raw in UNLOAD_AFTER_CHOICES else "auto"


def effective_idle_ttl(model_name: str, default_ttl: int | None) -> int | None:
    """Seconds of idleness before the daemon unloads ``model_name``; None means
    never unload. ``default_ttl`` is the model's registered default ("auto")."""
    if model_name not in POLICY_MODELS:
        return default_ttl
    env_var = ENV_OVERRIDES.get(model_name)
    if env_var and os.environ.get(env_var):
        return default_ttl  # registration already applied the env override
    choice = unload_after_choice()
    if choice == "auto":
        return default_ttl
    if choice == "never":
        return None
    return int(choice) * 60


def _load_times_path() -> str | None:
    data_dir = os.environ.get("DUNNELENS_DATA_DIR")
    return os.path.join(os.path.abspath(data_dir), LOAD_TIMES_FILE) if data_dir else None


def _history() -> dict[str, list[float]]:
    global _load_times
    if _load_times is None:
        _load_times = {}
        path = _load_times_path()
        if path:
            try:
                with open(path, encoding="utf-8") as f:
                    raw = json.load(f)
                if isinstance(raw, dict):
                    _load_times = {
                        str(k): [float(x) for x in v if isinstance(x, (int, float))][-LOAD_HISTORY_LEN:]
                        for k, v in raw.items()
                        if isinstance(v, list)
                    }
            except (OSError, ValueError):
                pass
    return _load_times


def record_load(model_name: str, seconds: float) -> None:
    """Remembers one completed load (and persists it when a data dir is set)."""
    with _lock:
        history = _history()
        runs = history.setdefault(model_name, [])
        runs.append(round(float(seconds), 2))
        del runs[:-LOAD_HISTORY_LEN]
        path = _load_times_path()
        if not path:
            return
        try:
            tmp = path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(history, f)
            os.replace(tmp, path)
        except OSError:
            pass


def typical_load_seconds(model_name: str) -> float | None:
    """Median of the recent loads on this machine, or None with no history."""
    with _lock:
        runs = list(_history().get(model_name, []))
    return round(statistics.median(runs), 1) if runs else None


def load_count(model_name: str) -> int:
    with _lock:
        return len(_history().get(model_name, []))


def reset_for_tests() -> None:
    global _load_times
    with _lock:
        _load_times = None
        _settings_cache.update(path=None, mtime=None, data={})
