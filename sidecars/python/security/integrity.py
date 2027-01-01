"""
sidecars/python/security/integrity.py

Model integrity gate: every model file the sidecar deserialises is checked against
the SHA-256 and size pinned in a manifest that ships with the application, before
it is loaded.

Hash sources (all shipped with the app, never read from the writable models dir):
  1. The backend model manifest (``backend/config/models.json``, schema
     ``dunnelens-model-manifest/2``). It lists every file per model with its
     ``targetSubdir``, ``sha256`` and ``size``. Located via, in order:
       - ``$DUNNELENS_MODELS_MANIFEST`` (explicit path),
       - ``<sidecar>/models/models.json`` (bundle location for the frozen sidecar),
       - ``<repo>/backend/config/models.json`` (dev checkout).
  2. The legacy bundled ``<sidecar>/models/checksums.json`` (Kokoro + two weights).
If both sources pin the same file with different hashes, that file is refused.

Public API:
  - ``verify_model_file(path)``: size + SHA-256 check of one file.
  - ``verify_model_dir(path, strict=True)``: checks every pinned file of the model
    stored in ``path``; with ``strict`` it also refuses files the manifest does not
    list (a stray ``model.safetensors`` would otherwise be preferred by transformers).
  - ``load_verified_checkpoint_stream(path)`` / ``safe_torch_load(path)``: verify an
    in-memory copy, then deserialise that copy (no TOCTOU window), used for Kokoro.

Repeat launches stay fast: a verified hash is cached against the file's
(size, mtime_ns, ctime_ns, inode). The cache is kept in memory and in
``$DUNNELENS_MODEL_DIR/.integrity-cache.json`` (disable with
``DUNNELENS_INTEGRITY_CACHE=0``). The cache entry also stores the expected hash,
so changing a pin forces a re-hash.
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import sys
import threading
from dataclasses import dataclass
from typing import Any

_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_CHUNK = 4 * 1024 * 1024
CACHE_FILENAME = ".integrity-cache.json"

# Files that may sit in a model directory without being listed in the manifest.
_IGNORED_NAMES = {".DS_Store", "Thumbs.db", "desktop.ini", CACHE_FILENAME}

# Maps legacy checksums.json repositories to the directory the sidecar loads them from.
_LEGACY_REPO_TARGETS = {
    "hexgrad/Kokoro-82M": "kokoro",
    "BAAI/bge-m3": "sentence_transformers/models--BAAI--bge-m3",
    "BAAI/bge-reranker-v2-m3": "sentence_transformers/models--BAAI--bge-reranker-v2-m3",
}

_SIDECAR_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


class ModelIntegrityError(RuntimeError):
    """Raised when a neural model checkpoint fails cryptographic verification."""


@dataclass(frozen=True)
class FileSpec:
    model_id: str
    target_subdir: str
    rel_path: str
    sha256: str
    size: int
    conflict: bool = False


_lock = threading.RLock()
_CACHED_MANIFEST: dict[str, Any] | None = None
_CACHED_SPECS: dict[tuple[str, str], FileSpec] | None = None
_HASH_CACHE: dict[str, dict[str, Any]] = {}
_DISK_CACHE_LOADED_FROM: str | None = None


def reset_caches() -> None:
    """Drops every in-memory cache (manifests and verified hashes). For tests."""
    global _CACHED_MANIFEST, _CACHED_SPECS, _DISK_CACHE_LOADED_FROM
    with _lock:
        _CACHED_MANIFEST = None
        _CACHED_SPECS = None
        _HASH_CACHE.clear()
        _DISK_CACHE_LOADED_FROM = None


# ---------------------------------------------------------------------------
# Manifest loading
# ---------------------------------------------------------------------------

def get_manifest_path() -> str:
    """Resolves the legacy bundled checksum manifest (checksums.json)."""
    candidates = [
        os.path.join(_SIDECAR_ROOT, "models", "checksums.json"),
        os.path.abspath(os.path.join(_SIDECAR_ROOT, "..", "..", "resources", "models", "manifest.json")),
    ]
    for c in candidates:
        if os.path.isfile(c):
            return c
    raise ModelIntegrityError("Authoritative model checksum manifest not found in application package.")


def load_manifest() -> dict[str, Any]:
    """Loads and caches the legacy checksums.json (``repositories`` format)."""
    global _CACHED_MANIFEST
    with _lock:
        if _CACHED_MANIFEST is not None:
            return _CACHED_MANIFEST
        m_path = get_manifest_path()
        try:
            with open(m_path, "r", encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError) as e:
            raise ModelIntegrityError(f"Failed to parse model checksum manifest: {e}") from e
        _CACHED_MANIFEST = data
        return data


def get_model_manifest_paths() -> list[str]:
    """Candidate locations of the backend model manifest (models.json), in priority order."""
    candidates: list[str] = []
    env = os.environ.get("DUNNELENS_MODELS_MANIFEST")
    if env:
        candidates.append(os.path.abspath(env))
    candidates.append(os.path.join(_SIDECAR_ROOT, "models", "models.json"))
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(os.path.join(meipass, "models", "models.json"))
    candidates.append(os.path.abspath(os.path.join(_SIDECAR_ROOT, "..", "..", "backend", "config", "models.json")))
    return candidates


def _norm_rel(p: str) -> str:
    return p.replace("\\", "/").strip("/")


def _add_spec(specs: dict[tuple[str, str], FileSpec], spec: FileSpec) -> None:
    key = (spec.target_subdir.lower(), spec.rel_path.lower())
    prev = specs.get(key)
    if prev is None:
        specs[key] = spec
    elif prev.sha256 != spec.sha256 or prev.size != spec.size:
        specs[key] = FileSpec(prev.model_id, prev.target_subdir, prev.rel_path, prev.sha256, prev.size, conflict=True)


def _load_specs() -> dict[tuple[str, str], FileSpec]:
    """All pinned files keyed by (targetSubdir, relative path), lower-cased."""
    global _CACHED_SPECS
    with _lock:
        if _CACHED_SPECS is not None:
            return _CACHED_SPECS
        specs: dict[tuple[str, str], FileSpec] = {}

        env_path = os.environ.get("DUNNELENS_MODELS_MANIFEST")
        for path in get_model_manifest_paths():
            if not os.path.isfile(path):
                if env_path and os.path.abspath(env_path) == path:
                    raise ModelIntegrityError(f"DUNNELENS_MODELS_MANIFEST points to a missing file: {path}")
                continue
            try:
                with open(path, "r", encoding="utf-8") as f:
                    data = json.load(f)
            except (OSError, ValueError) as e:
                raise ModelIntegrityError(f"Failed to parse model manifest {path}: {e}") from e
            for model in data.get("models", []):
                if model.get("deprecated") or not isinstance(model.get("files"), list):
                    continue
                target = _norm_rel(str(model.get("targetSubdir", "")))
                for f in model["files"]:
                    sha = str(f.get("sha256") or "").lower()
                    size = f.get("size")
                    rel = _norm_rel(str(f.get("path", "")))
                    if not target or not rel or not _SHA256_RE.match(sha) or not isinstance(size, int):
                        continue  # unpinned entries never authorise anything
                    _add_spec(specs, FileSpec(str(model.get("id")), target, rel, sha, size))
            break  # first manifest found is authoritative

        try:
            legacy = load_manifest()
        except ModelIntegrityError:
            legacy = {}
        for repo, repo_data in (legacy.get("repositories") or {}).items():
            legacy_target = _LEGACY_REPO_TARGETS.get(repo)
            if not legacy_target:
                continue
            for rel, meta in (repo_data.get("files") or {}).items():
                sha = str(meta.get("sha256") or "").lower()
                size = meta.get("size")
                if _SHA256_RE.match(sha) and isinstance(size, int):
                    _add_spec(specs, FileSpec(repo, legacy_target, _norm_rel(rel), sha, size))

        _CACHED_SPECS = specs
        return specs


def _path_parts(path: str) -> list[str]:
    norm = os.path.normcase(os.path.abspath(path)).replace("\\", "/")
    return [p for p in norm.split("/") if p]


def _endswith(parts: list[str], suffix: list[str]) -> bool:
    return len(parts) >= len(suffix) and [p.lower() for p in parts[-len(suffix):]] == [s.lower() for s in suffix]


def lookup_model_file(path: str) -> FileSpec | None:
    """Finds the pin for a file by matching ``<targetSubdir>/<path>`` against its location."""
    parts = _path_parts(path)
    best: FileSpec | None = None
    best_len = 0
    for spec in _load_specs().values():
        suffix = (spec.target_subdir + "/" + spec.rel_path).split("/")
        if _endswith(parts, suffix) and len(suffix) > best_len:
            best, best_len = spec, len(suffix)
    return best


def lookup_model_dir(path: str) -> list[FileSpec]:
    """All pins of the model stored in directory ``path`` (matched by targetSubdir)."""
    parts = _path_parts(path)
    matched_target: str | None = None
    for spec in _load_specs().values():
        if _endswith(parts, spec.target_subdir.split("/")) and (
            matched_target is None or len(spec.target_subdir) > len(matched_target)
        ):
            matched_target = spec.target_subdir
    if matched_target is None:
        return []
    return sorted(
        (s for s in _load_specs().values() if s.target_subdir == matched_target),
        key=lambda s: s.rel_path,
    )


def lookup_checkpoint_metadata(filename: str) -> dict[str, Any] | None:
    """
    Legacy lookup: expected sha256/size for a checkpoint. Prefers an exact
    ``<targetSubdir>/<path>`` match; falls back to the legacy checksums.json match
    by relative key or basename.
    """
    spec = lookup_model_file(filename)
    if spec is not None:
        if spec.conflict:
            return {"conflict": True}
        return {"sha256": spec.sha256, "size": spec.size}

    manifest = load_manifest()
    clean_name = os.path.basename(filename).strip().lower()
    norm_name = filename.replace("\\", "/").strip().lower()
    for repo_data in (manifest.get("repositories") or {}).values():
        for rel_key, file_meta in (repo_data.get("files") or {}).items():
            rel_clean = rel_key.replace("\\", "/").strip().lower()
            if rel_clean == norm_name or rel_clean.endswith("/" + clean_name) or rel_clean == clean_name:
                return dict(file_meta)
    return None


# ---------------------------------------------------------------------------
# Hash cache
# ---------------------------------------------------------------------------

def _cache_enabled() -> bool:
    return os.environ.get("DUNNELENS_INTEGRITY_CACHE", "1") not in ("0", "false", "False")


def _disk_cache_path() -> str | None:
    model_dir = os.environ.get("DUNNELENS_MODEL_DIR")
    if not model_dir or not _cache_enabled():
        return None
    return os.path.join(model_dir, CACHE_FILENAME)


def _stat_key(st: os.stat_result) -> list[int]:
    return [int(st.st_size), int(st.st_mtime_ns), int(st.st_ctime_ns), int(st.st_ino)]


def _load_disk_cache() -> None:
    global _DISK_CACHE_LOADED_FROM
    path = _disk_cache_path()
    if path is None or _DISK_CACHE_LOADED_FROM == path:
        return
    _DISK_CACHE_LOADED_FROM = path
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict) and isinstance(data.get("files"), dict):
            for k, v in data["files"].items():
                if isinstance(v, dict) and k not in _HASH_CACHE:
                    _HASH_CACHE[k] = v
    except (OSError, ValueError):
        pass


def _save_disk_cache() -> None:
    path = _disk_cache_path()
    if path is None:
        return
    tmp = f"{path}.{os.getpid()}.tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"version": 1, "files": _HASH_CACHE}, f)
        os.replace(tmp, path)
    except OSError:
        try:
            os.remove(tmp)
        except OSError:
            pass


def _cache_hit(real: str, st: os.stat_result, expected_sha: str) -> bool:
    if not _cache_enabled():
        return False
    _load_disk_cache()
    entry = _HASH_CACHE.get(real)
    return entry is not None and entry.get("stat") == _stat_key(st) and entry.get("sha256") == expected_sha


def _cache_store(real: str, st: os.stat_result, sha: str) -> None:
    if not _cache_enabled():
        return
    _HASH_CACHE[real] = {"stat": _stat_key(st), "sha256": sha}
    _save_disk_cache()


def _hash_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            chunk = f.read(_CHUNK)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


# ---------------------------------------------------------------------------
# Verification
# ---------------------------------------------------------------------------

def _require_spec(path: str) -> FileSpec:
    spec = lookup_model_file(path)
    if spec is None:
        raise ModelIntegrityError(
            f"Untrusted or unregistered model file: '{path}'. It is not pinned in the application model manifest."
        )
    if spec.conflict:
        raise ModelIntegrityError(
            f"Conflicting pinned hashes for '{spec.target_subdir}/{spec.rel_path}' across manifests; refusing to load."
        )
    return spec


def verify_model_file(path: str) -> FileSpec:
    """
    Verifies one model file against its pinned size and SHA-256. Raises
    ModelIntegrityError on any problem. Uses the (size, mtime, ctime, inode)
    cache so unchanged files are not re-hashed on every launch.
    """
    spec = _require_spec(path)
    if not os.path.isfile(path):
        raise ModelIntegrityError(f"Pinned model file is missing: {path}")
    real = os.path.realpath(path)
    with _lock:
        st = os.stat(real)
        if st.st_size != spec.size:
            raise ModelIntegrityError(
                f"Checkpoint size mismatch for '{spec.rel_path}': expected {spec.size} bytes, got {st.st_size} bytes."
            )
        if _cache_hit(real, st, spec.sha256):
            return spec
        actual = _hash_file(real)
        if actual != spec.sha256:
            _HASH_CACHE.pop(real, None)
            raise ModelIntegrityError(
                f"Cryptographic integrity verification failed for '{spec.target_subdir}/{spec.rel_path}'!\n"
                f"  Expected SHA-256: {spec.sha256}\n"
                f"  Computed SHA-256: {actual}\n"
                f"Possible corruption, tampering, or unauthorized model replacement."
            )
        if _stat_key(os.stat(real)) == _stat_key(st):
            _cache_store(real, st, actual)
        return spec


def verify_model_dir(model_dir: str, strict: bool = True) -> list[str]:
    """
    Verifies every pinned file of the model stored in ``model_dir`` (matched by the
    manifest's ``targetSubdir``) before a loader such as SentenceTransformer or
    CrossEncoder is pointed at it. With ``strict`` (default), any other regular file
    in the directory tree is refused. Returns the verified absolute paths.
    """
    if not os.path.isdir(model_dir):
        raise ModelIntegrityError(f"Model directory does not exist: {model_dir}")
    specs = lookup_model_dir(model_dir)
    if not specs:
        raise ModelIntegrityError(
            f"Untrusted or unregistered model directory: '{model_dir}'. No pinned files in the application model manifest."
        )
    verified: list[str] = []
    expected_rel: set[str] = set()
    for spec in specs:
        expected_rel.add(spec.rel_path.lower())
        file_path = os.path.join(model_dir, *spec.rel_path.split("/"))
        verify_model_file(file_path)
        verified.append(os.path.abspath(file_path))

    if strict:
        unexpected: list[str] = []
        for root, _dirs, files in os.walk(model_dir):
            for name in files:
                if name in _IGNORED_NAMES:
                    continue
                rel = os.path.relpath(os.path.join(root, name), model_dir).replace("\\", "/")
                if rel.lower() not in expected_rel:
                    unexpected.append(rel)
        if unexpected:
            raise ModelIntegrityError(
                f"Unexpected files in model directory '{model_dir}' (not in the pinned manifest): "
                f"{', '.join(sorted(unexpected)[:10])}. Remove them or reinstall the model."
            )
    return verified


def load_verified_checkpoint_stream(filepath: str) -> io.BytesIO:
    """
    Reads a model checkpoint into a private in-memory buffer, verifies its size and
    SHA-256 against the pinned value, and returns the buffer. The bytes that are
    deserialised are the bytes that were hashed (no TOCTOU window).
    """
    if not os.path.isfile(filepath):
        raise ModelIntegrityError(f"Checkpoint file does not exist: {filepath}")

    meta = lookup_checkpoint_metadata(filepath)
    if meta and meta.get("conflict"):
        raise ModelIntegrityError(
            f"Conflicting pinned hashes for '{os.path.basename(filepath)}' across manifests; refusing to load."
        )
    if not meta or "sha256" not in meta:
        raise ModelIntegrityError(
            f"Untrusted or unregistered checkpoint: '{os.path.basename(filepath)}'. "
            f"Checkpoint is not present in authoritative application manifest."
        )

    expected_sha256 = str(meta["sha256"]).strip().lower()
    expected_size = meta.get("size")

    actual_file_size = os.path.getsize(filepath)
    if expected_size is not None and actual_file_size != expected_size:
        raise ModelIntegrityError(
            f"Checkpoint size mismatch for '{os.path.basename(filepath)}': "
            f"expected {expected_size} bytes, got {actual_file_size} bytes."
        )

    with open(filepath, "rb") as f:
        data = f.read()

    computed_sha256 = hashlib.sha256(data).hexdigest().lower()
    if computed_sha256 != expected_sha256:
        raise ModelIntegrityError(
            f"Cryptographic integrity verification failed for '{os.path.basename(filepath)}'!\n"
            f"  Expected (Git LFS OID): {expected_sha256}\n"
            f"  Computed SHA-256:       {computed_sha256}\n"
            f"Possible corruption, tampering, or unauthorized model replacement."
        )

    buf = io.BytesIO(data)
    buf.seek(0)
    return buf


def safe_torch_load(
    filepath_or_buffer: str | os.PathLike[str] | io.BytesIO,
    map_location: Any = None,
    weights_only: bool = True,
) -> Any:
    """
    Safely deserializes a PyTorch checkpoint. A file path is verified through the
    in-memory integrity gate before it reaches torch.load.
    """
    import torch  # lazy: keeps this module importable (and testable) without torch

    if isinstance(filepath_or_buffer, (str, os.PathLike)):
        stream = load_verified_checkpoint_stream(os.fspath(filepath_or_buffer))
        return torch.load(stream, map_location=map_location, weights_only=weights_only)
    elif isinstance(filepath_or_buffer, io.BytesIO):
        return torch.load(filepath_or_buffer, map_location=map_location, weights_only=weights_only)
    else:
        raise TypeError(f"Unsupported checkpoint source type: {type(filepath_or_buffer)}")
