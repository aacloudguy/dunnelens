"""
Common utilities and system initialization for the Python sidecar.
"""
import contextlib
import importlib.util
import os
import sys
import threading

# Bundle identifier from src-tauri/tauri.conf.json. The Tauri shell passes the
# resolved directories explicitly; these defaults only apply when the sidecar
# runs standalone (dev, tests) and match Tauri's app_local_data_dir().
APP_IDENTIFIER = "com.dunnecorp.dunnelens"

_VALID_DEVICES = ("cuda", "mps", "cpu")
_VALID_ENGINES = ("torch", "onnx")


def setup_system_io():
    """
    Reconfigures sys.stdout and sys.stderr to UTF-8 encoding.
    This is required on Windows so that Chinese, multi-language,
    and Unicode text log cleanly to stdout/stderr without UnicodeEncodeError.
    """
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")


def data_dir() -> str:
    """App data directory: ``$DUNNELENS_DATA_DIR`` or the per-OS default
    (``~/Library/Application Support/com.dunnecorp.dunnelens``,
    ``%LOCALAPPDATA%\\com.dunnecorp.dunnelens``, ``~/.local/share/com.dunnecorp.dunnelens``)."""
    explicit = os.environ.get("DUNNELENS_DATA_DIR")
    if explicit:
        return os.path.abspath(explicit)
    from platformdirs import user_data_dir

    return user_data_dir(APP_IDENTIFIER, appauthor=False, roaming=False)


def model_dir() -> str:
    """Model root: ``$DUNNELENS_MODEL_DIR`` or ``<data_dir>/models``."""
    explicit = os.environ.get("DUNNELENS_MODEL_DIR")
    if explicit:
        return os.path.abspath(explicit)
    return os.path.join(data_dir(), "models")


def pick_device() -> str:
    """Best available torch device: CUDA, then Apple Metal (MPS), then CPU.

    ``DUNNELENS_DEVICE`` (cuda|mps|cpu) forces a choice; an unavailable forced
    device falls back to CPU rather than failing to load.
    """
    import torch

    def available(dev: str) -> bool:
        if dev == "cuda":
            return torch.cuda.is_available()
        if dev == "mps":
            mps = getattr(torch.backends, "mps", None)
            return bool(mps and mps.is_available())
        return dev == "cpu"

    forced = (os.environ.get("DUNNELENS_DEVICE") or "").strip().lower()
    if forced in _VALID_DEVICES:
        if available(forced):
            return forced
        print(f"[Device] DUNNELENS_DEVICE={forced} is not available; using CPU", file=sys.stderr)
        return "cpu"
    for dev in ("cuda", "mps"):
        if available(dev):
            return dev
    return "cpu"


_torch_libs_warmed = False
_torch_libs_lock = threading.Lock()


def warm_torch_libraries() -> None:
    """Reads torch's native libraries into the OS file cache before ``import torch``.

    ``import torch`` loads ~350 MB of libraries (``torch/lib/*.dylib``) while it
    holds Python's GIL, so every other thread stops until the disk has served
    them: a cold Kokoro load from the external disk froze ``/v1/tts/status`` for
    9 s. Plain file reads release the GIL (``ctypes`` dlopen does not, on 3.11),
    so reading the files first moves that wait outside the lock; the import then
    stalls ~0.1 s instead of 0.5-9 s, for ~1.5 s more read on a 65-245 s load.

    macOS only: a CUDA build's ``torch/lib`` holds several GB that ``import
    torch`` never touches. Runs once, and not at all once torch is imported.
    """
    global _torch_libs_warmed
    if sys.platform != "darwin" or "torch" in sys.modules:
        return
    with _torch_libs_lock:
        if _torch_libs_warmed:
            return
        _torch_libs_warmed = True
        try:
            spec = importlib.util.find_spec("torch")
        except (ImportError, ValueError):
            return
        if spec is None or not spec.origin:
            return
        lib_dir = os.path.join(os.path.dirname(spec.origin), "lib")
        buf = memoryview(bytearray(1 << 22))
        try:
            names = sorted(os.listdir(lib_dir))
        except OSError:
            return
        for name in names:
            if not name.endswith(".dylib"):
                continue
            with contextlib.suppress(OSError), open(os.path.join(lib_dir, name), "rb", buffering=0) as f:
                while f.readinto(buf):
                    pass


def _torch_installed() -> bool:
    try:
        return importlib.util.find_spec("torch") is not None
    except (ImportError, ValueError):
        return False


def engine() -> str:
    """Runtime for the text models (BGE-M3, reranker) and Kokoro: ``torch`` or ``onnx``.

    ``onnx`` (ONNX Runtime, CPU, fp32; see onnxmodels.py and docs/INTEL_MAC.md)
    when torch is not installed, as on Intel Macs, or when
    ``DUNNELENS_ENGINE=onnx``; otherwise ``torch``. A forced ``torch`` without
    torch installed falls back to ONNX rather than failing to load. Checked
    without importing torch, which is slow to import.
    """
    forced = (os.environ.get("DUNNELENS_ENGINE") or "").strip().lower()
    has_torch = _torch_installed()
    if forced in _VALID_ENGINES:
        if forced == "torch" and not has_torch:
            print("[Engine] DUNNELENS_ENGINE=torch but torch is not installed; using ONNX Runtime", file=sys.stderr)
            return "onnx"
        return forced
    return "torch" if has_torch else "onnx"


# Models whose fp16 output was checked against fp32 on MPS (8 GB M1, 2026-11-30,
# 200 real chunk pairs from the sample books):
# - reranker: identical top-1 and full ranking in 40/40 batches, max score
#   difference 0.005; 5.4x faster (55 s vs 297 s), and less memory, which
#   matters on 8 GB Macs where fp32 long-input batches swapped.
# - embed (BGE-M3): vector cosine vs fp32 >= 0.99975; top-1 retrieval identical
#   in 40/40 queries, both against stored fp32 vectors and fully re-embedded;
#   top-5 order identical 40/40 against fp32 libraries, 35/40 fully fp16
#   (near-tie swaps). 1.4x faster.
MPS_FP16_VERIFIED = frozenset({"reranker", "embed"})
# CUDA (fp16 by default) was checked the same way with tools/precision_check.py on an
# RTX 3080 Ti (Windows, 2026-12-02, 200 sample-book passages, 40 queries): embed cosine
# >= 0.99968, top-1 retrieval 40/40, top-5 order 38/40 fully fp16 (near-tie swaps) and
# 40/40 against fp32 libraries; reranker top-1 and full order 40/40, max score diff 0.0016.
# 2.3x / 3.3x faster.


def use_fp16(device: str, model: str | None = None) -> bool:
    """Half precision on CUDA by default; CPU stays fp32. On MPS, fp16 is the
    default only for models in ``MPS_FP16_VERIFIED``. ``DUNNELENS_MPS_FP16=1``
    or ``=0`` forces it on or off for every model."""
    if device == "cuda":
        return True
    if device == "mps":
        forced = os.environ.get("DUNNELENS_MPS_FP16")
        if forced in ("0", "1"):
            return forced == "1"
        return model in MPS_FP16_VERIFIED
    return False


def _mps_available(torch) -> bool:
    mps = getattr(torch.backends, "mps", None)
    return bool(mps and mps.is_available())


# One process-wide lock around everything that runs work on the accelerator:
# model forward passes, model load/unload and cache release. FastAPI runs the
# sync routes on a thread pool, so without it two requests (an embed batch and
# a rerank, or two embed batches) drive torch at the same time. MPS is not
# thread-safe: on 2026-11-29 that corrupted the heap inside
# MetalShaderLibrary::exec_unary_kernel and the sidecar died with SIGTRAP.
# The accelerator runs one kernel stream at a time anyway, so serialising costs
# little, and it also bounds peak VRAM on small CUDA cards.
# Lock order: a lifecycle per-model lock may be held when taking this one,
# never the other way round.
_DEVICE_LOCK = threading.RLock()


class DeviceBusy(RuntimeError):
    """The device lock was not free within the caller's wait budget."""


@contextlib.contextmanager
def inference_guard(max_wait_ms: float | None = None):
    """Serialises accelerator work across threads.

    ``max_wait_ms`` bounds how long to queue for the lock. Callers that give up
    after a timeout (the backend's rerank and provenance calls) pass their
    budget, so the sidecar answers 503 SIDECAR_BUSY instead of running work
    whose caller has already gone; without it, abandoned requests piled up
    behind the lock under load. ``None`` (or <= 0) waits as long as it takes.
    """
    timeout = max_wait_ms / 1000.0 if max_wait_ms and max_wait_ms > 0 else -1
    if not _DEVICE_LOCK.acquire(timeout=timeout):
        raise DeviceBusy(f"device busy: lock not free within {max_wait_ms:.0f} ms")
    try:
        yield
    finally:
        _DEVICE_LOCK.release()


def materialize_weights(module) -> None:
    """Reads a model's weights fully into memory, without the device lock.

    safetensors maps weight files lazily, so constructing a model reads almost
    nothing; the real disk read happened later, inside ``model.to(device)``
    under ``inference_guard()``. On an external disk that held the device lock
    for 20+ s per model and starved every other request. Copying each tensor
    here moves the read outside the lock, leaving only a ~2 s memory copy in it.
    """
    import torch
    with torch.no_grad():
        for tensor in list(module.parameters()) + list(module.buffers()):
            tensor.data = tensor.data.clone()


def device_busy_response(err: DeviceBusy):
    """The 503 body the backend clients recognise (code SIDECAR_BUSY)."""
    from fastapi import status
    from fastapi.responses import JSONResponse
    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content={"status": "error", "code": "SIDECAR_BUSY", "message": str(err)},
    )


def _total_ram_bytes() -> int:
    try:
        return int(os.sysconf("SC_PAGE_SIZE")) * int(os.sysconf("SC_PHYS_PAGES"))
    except (AttributeError, OSError, ValueError):
        return 0


def idle_ttl_sec(env_var: str, default_sec: int, small_unified_sec: int) -> int:
    """Idle time before the lifecycle daemon unloads a model.

    ``env_var`` always wins. Otherwise, on macOS with 16 GB of RAM or less, GPU
    memory *is* system RAM: an idle reranker kept for ten minutes sat beside
    BGE-M3 (about 6 GB together in fp32) and pushed an 8 GB Mac deep into swap,
    slowing the next book's embedding from ~5 s to ~200 s a batch. Those
    machines get the shorter ``small_unified_sec``.
    """
    raw = os.environ.get(env_var)
    if raw:
        with contextlib.suppress(ValueError):
            return int(raw)
    ram = _total_ram_bytes()
    if sys.platform == "darwin" and 0 < ram <= 16 * 1024**3:
        return small_unified_sec
    return default_sec


def empty_device_cache() -> None:
    """Releases cached allocator memory on whichever accelerator is in use.

    Never imports torch (see device_memory_mb): until something has imported it,
    there is no cache to release. Unloading a model that never used torch (OCR on
    Apple Vision) or a load that failed before torch did used to import it cold
    here, under the device lock, freezing every route for the length of the import.
    """
    torch = sys.modules.get("torch")
    if torch is None:
        return
    with contextlib.suppress(RuntimeError, AttributeError):
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        elif _mps_available(torch):
            torch.mps.empty_cache()


def device_memory_mb() -> dict:
    """Allocated/reserved accelerator memory in MB (zeros when unavailable).

    Never imports torch: until something has imported it, no accelerator memory
    is in use. /v1/lifecycle/status runs on the event loop and calls this; an
    import here took ~20 s from an external disk and froze every async route,
    so read aloud's first status check timed out (2026-12-11).
    """
    out = {"allocated": 0.0, "reserved": 0.0}
    torch = sys.modules.get("torch")
    if torch is None:
        return out
    with contextlib.suppress(RuntimeError, AttributeError):
        if torch.cuda.is_available():
            out["allocated"] = round(torch.cuda.memory_allocated() / (1024 * 1024), 2)
            out["reserved"] = round(torch.cuda.memory_reserved() / (1024 * 1024), 2)
        elif _mps_available(torch):
            out["allocated"] = round(torch.mps.current_allocated_memory() / (1024 * 1024), 2)
            out["reserved"] = round(torch.mps.driver_allocated_memory() / (1024 * 1024), 2)
    return out
