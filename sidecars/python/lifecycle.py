# Layout Choice: Option 2 (sidecars/python/lifecycle.py at root).
# Rationale: sidecars/python/common.py is an existing file, not a directory.
# Option 2 avoids converting common.py into a package, avoiding any risk to existing imports.

import atexit
import contextlib
import gc
import inspect
import os
import sys
import threading
import time
from collections.abc import Callable
from enum import Enum
from typing import Any

import model_memory
from common import inference_guard

# How long unload() waits for a model's lock (taken briefly by requests starting and ending;
# held for minutes only by a load, which unload() does not wait for).
UNLOAD_LOCK_WAIT_SEC = 2.0

# One model load at a time. While transformers builds a model it changes torch's
# default dtype and patches its own classes for the whole process, not for its
# thread. Two loads at once gave models with part of their weights in fp32 and
# part in fp16, and could leave the default at fp16 for good. On MPS the first
# call to such a model aborts the process (2026-12-24: "Destination NDArray and
# Accumulator NDArray cannot have different datatype").
# Lock order: a per-model lock, then this one, then the device lock (common.py).
_LOAD_LOCK = threading.Lock()


class ModelState(str, Enum):
    UNLOADED = "UNLOADED"
    LOADING = "LOADING"
    LOADED = "LOADED"
    UNLOADING = "UNLOADING"


class ModelRegistration:
    """Holds state, lifecycle hooks, and synchronization primitives for a managed model."""
    def __init__(
        self,
        name: str,
        load_fn: Callable | None = None,
        unload_fn: Callable | None = None,
        idle_ttl_sec: int | None = None,
        parallel_load: bool = False
    ):
        self.name = name
        # True: this loader never uses torch, so it need not wait for _LOAD_LOCK.
        self.parallel_load = parallel_load
        self.state = ModelState.UNLOADED
        self.last_accessed_timestamp = time.time()
        self.in_flight_requests = 0
        self.load_fn = load_fn
        self.unload_fn = unload_fn
        # F43 Phase 2: Track configured idle timeout in seconds (used by eviction daemon in Phase 3)
        self.idle_ttl_sec = idle_ttl_sec
        # F43 Phase 2: Retain loaded engine/model instance across requests
        self.instance: Any = None
        self.lock = threading.RLock()
        # time.monotonic() when the current load began; None unless LOADING. Lets
        # status() say how long a load has run, so the app can show it beside the
        # typical load time on this machine (UI standard §13).
        self.loading_started: float | None = None


class ModelAcquisitionContext:
    """Context manager supporting both synchronous (`with`) and asynchronous (`async with`) blocks."""
    def __init__(self, manager: 'LifecycleManager', model_name: str):
        self.manager = manager
        self.model_name = model_name

    def __enter__(self):
        # F43 Phase 2: Return loaded model instance directly to the caller's context block
        return self.manager._enter_acquire(self.model_name)

    def __exit__(self, exc_type, exc_val, exc_tb):
        self.manager._exit_acquire(self.model_name)
        return False

    async def __aenter__(self):
        # F43 Phase 2: Return loaded model instance directly to async caller's context block
        return self.manager._enter_acquire(self.model_name)

    async def __aexit__(self, exc_type, exc_val, exc_tb):
        self.manager._exit_acquire(self.model_name)
        return False


class LifecycleManager:
    """
    Manages neural model lifecycles (unloaded, loading, loaded, unloading).
    Provides thread-safe state transitions, idle tracking, and memory reclamation.
    """
    def __init__(self, daemon_interval_sec: float = 10.0):
        self._models: dict[str, ModelRegistration] = {}
        self._global_lock = threading.RLock()
        self._daemon_thread: threading.Thread | None = None
        self._stop_event = threading.Event()
        self._daemon_interval_sec = float(daemon_interval_sec)
        self._atexit_registered = False
        self._keep_warm_models: set = set()

    def set_keep_warm(self, model_name: str, keep_warm: bool = True):
        """Configures in-memory keep-warm override bypassing idle eviction."""
        with self._global_lock:
            if keep_warm:
                self._keep_warm_models.add(model_name)
            else:
                self._keep_warm_models.discard(model_name)

    def is_keep_warm(self, model_name: str) -> bool:
        """Checks if a model has keep-warm enabled in-memory, via env, or in settings.json."""
        with self._global_lock:
            if model_name in self._keep_warm_models:
                return True
        if model_name == "tts":
            env_val = os.environ.get("TTS_KEEP_LOADED", "").strip().lower()
            if env_val in ("true", "1", "yes", "on"):
                return True
            # settings.json from $SETTINGS_FILE_PATH (the installed app's data
            # dir). The old code read only <repo>/storage/settings.json, so the
            # "Keep the voice model loaded" switch did nothing in the app.
            if (model_memory.read_settings().get("tts") or {}).get("keepLoaded") is True:
                return True
        return False

    @property
    def models(self) -> dict[str, ModelRegistration]:
        return self._models

    def register(
        self,
        model_name: str | None = None,
        load_fn: Callable | None = None,
        unload_fn: Callable | None = None,
        *,
        name: str | None = None,
        loader: Callable | None = None,
        unloader: Callable | None = None,
        idle_ttl_sec: int | None = None,
        parallel_load: bool = False
    ):
        """Registers a model for lifecycle tracking. Starts in UNLOADED state.

        Loads run one at a time (see _LOAD_LOCK). ``parallel_load=True`` is only
        for a loader that never uses torch or transformers.
        """
        # F43 Phase 2: Support keyword parameters (name, loader, unloader, idle_ttl_sec)
        # matching model adapter registration across embed, ocr, and reranker
        target_name = name or model_name
        target_load = loader or load_fn
        target_unload = unloader or unload_fn
        if not target_name:
            raise ValueError("Model name must be specified.")
        with self._global_lock:
            self._models[target_name] = ModelRegistration(
                name=target_name,
                load_fn=target_load,
                unload_fn=target_unload,
                idle_ttl_sec=idle_ttl_sec,
                parallel_load=parallel_load
            )

    def is_registered(self, model_name: str) -> bool:
        return model_name in self._models

    def get_state(self, model_name: str) -> str | None:
        if model_name not in self._models:
            return None
        return self._models[model_name].state.value

    def loading_seconds(self, model_name: str) -> float | None:
        """How long the load in progress has run, or None when not loading.
        Read without the model's lock, which a load holds for its whole run."""
        info = self._models.get(model_name)
        started = info.loading_started if info is not None else None
        return round(time.monotonic() - started, 1) if started is not None else None

    def get_in_flight(self, model_name: str) -> int:
        if model_name not in self._models:
            return 0
        return self._models[model_name].in_flight_requests

    def is_busy(self, model_name: str) -> bool:
        if model_name not in self._models:
            return False
        info = self._models[model_name]
        # A load holds info.lock for its whole run (see warm): answer from the state first.
        if info.state in (ModelState.LOADING, ModelState.UNLOADING):
            return True
        with info.lock:
            return info.in_flight_requests > 0 or info.state in (ModelState.LOADING, ModelState.UNLOADING)

    def acquire(self, model_name: str) -> ModelAcquisitionContext:
        """
        Returns a context manager that ensures the model is LOADED and tracks active requests.
        Usable with `with manager.acquire(name):` or `async with manager.acquire(name):`.
        """
        if model_name not in self._models:
            raise KeyError(f"Model '{model_name}' is not registered.")
        return ModelAcquisitionContext(self, model_name)

    def _run_loader(self, info: ModelRegistration) -> None:
        """Runs the load hook and keeps the instance it returns. The caller holds info.lock.

        Loaders take inference_guard() themselves, only around the move onto the
        device, so a slow disk read never blocks other models' inference.
        """
        if info.load_fn is None:
            return
        # Set before any wait for another model's load, so status() shows time passing.
        info.loading_started = time.monotonic()
        try:
            with contextlib.nullcontext() if info.parallel_load else _LOAD_LOCK:
                # Only the load itself counts towards this machine's typical time.
                t0 = time.monotonic()
                loaded = info.load_fn()
                load_sec = time.monotonic() - t0
        finally:
            info.loading_started = None
        model_memory.record_load(info.name, load_sec)
        if loaded is not None:
            info.instance = loaded

    def _enter_acquire(self, model_name: str):
        if model_name not in self._models:
            raise KeyError(f"Model '{model_name}' is not registered.")
        
        info = self._models[model_name]
        with info.lock:
            if info.state == ModelState.UNLOADED:
                info.state = ModelState.LOADING
                try:
                    self._run_loader(info)
                    info.state = ModelState.LOADED
                except Exception:
                    info.instance = None
                    info.state = ModelState.UNLOADED
                    self._reclaim_memory()
                    raise
            elif info.state == ModelState.LOADING:
                # If currently loading by another thread, wait until transition completes
                pass

            if info.state != ModelState.LOADED:
                raise RuntimeError(f"Model '{model_name}' failed to load (state: {info.state.value}).")

            info.in_flight_requests += 1
            info.last_accessed_timestamp = time.time()
            # F43 Phase 2: Return loaded model instance to acquisition context
            return info.instance

    def _exit_acquire(self, model_name: str):
        if model_name not in self._models:
            return
        info = self._models[model_name]
        with info.lock:
            info.in_flight_requests = max(0, info.in_flight_requests - 1)
            info.last_accessed_timestamp = time.time()

    def warm(self, model_name: str) -> bool:
        """
        Transitions UNLOADED -> LOADED via load_fn. Idempotent if already LOADED.
        Returns True on success.
        """
        if model_name not in self._models:
            raise KeyError(f"Model '{model_name}' is not registered.")
        
        info = self._models[model_name]
        # A load already in progress holds info.lock for its whole duration
        # (minutes on a cold, slow disk). Waiting for it here would park one
        # request thread per warm call, and enough of them exhaust the worker
        # pool, so /v1/health and every sync route stop answering. Report
        # "not loaded yet" instead; callers poll /v1/lifecycle/status.
        if info.state == ModelState.LOADING:
            return False
        with info.lock:
            if info.state == ModelState.LOADED:
                info.last_accessed_timestamp = time.time()
                return True
            if info.state == ModelState.UNLOADED:
                info.state = ModelState.LOADING
                try:
                    self._run_loader(info)
                    info.state = ModelState.LOADED
                    info.last_accessed_timestamp = time.time()
                    return True
                except Exception:
                    info.instance = None
                    info.state = ModelState.UNLOADED
                    self._reclaim_memory()
                    raise
            return False

    def unload(self, model_name: str) -> bool:
        """
        Transitions LOADED -> UNLOADED only if in_flight == 0. Calls unload_fn.
        Returns True on transition, False if busy or already UNLOADED.
        """
        if model_name not in self._models:
            raise KeyError(f"Model '{model_name}' is not registered.")
        
        info = self._models[model_name]
        # A load holds info.lock for its whole run (see warm), and callers time out long
        # before a cold load ends: a model still loading is busy, not something to wait for.
        if info.state == ModelState.LOADING:
            return False
        if not info.lock.acquire(timeout=UNLOAD_LOCK_WAIT_SEC):
            return False
        try:
            if info.state == ModelState.UNLOADED:
                return False
            if info.in_flight_requests > 0 or info.state == ModelState.LOADING:
                return False

            info.state = ModelState.UNLOADING
            try:
                if info.unload_fn is not None:
                    # F43 Phase 2: Pass model instance to unload hook if parameter accepted;
                    # protect against unloader exceptions crashing the sidecar per design spec section 5
                    try:
                        sig = inspect.signature(info.unload_fn)
                        with inference_guard():
                            if len(sig.parameters) >= 1:
                                info.unload_fn(info.instance)
                            else:
                                info.unload_fn()
                    except Exception as err:
                        print(f"[Lifecycle Error] Unload hook failed for '{model_name}': {err}", file=sys.stderr)
            finally:
                # F43 Phase 2: Clear model instance reference prior to memory reclamation
                info.instance = None
                self._reclaim_memory()
                info.state = ModelState.UNLOADED
                info.last_accessed_timestamp = time.time()
            return True
        finally:
            info.lock.release()

    def status(self) -> dict[str, Any]:
        """
        Returns telemetry and status. Returns an empty dict if no models are registered.
        Otherwise returns per-model dictionary and memory statistics.
        """
        with self._global_lock:
            if not self._models:
                return {}

            now = time.time()
            models_dict = {
                name: {
                    "state": info.state.value,
                    "idle_seconds": round(now - info.last_accessed_timestamp, 2),
                    "in_flight": info.in_flight_requests,
                    "rss_mb": self._rss_mb(),
                    # None: never unloaded while idle (keep-warm or the user's choice).
                    "idle_ttl_sec": None if self.is_keep_warm(name) else model_memory.effective_idle_ttl(name, info.idle_ttl_sec),
                    "typical_load_seconds": model_memory.typical_load_seconds(name),
                    "load_count": model_memory.load_count(name),
                    "loading_seconds": self.loading_seconds(name),
                }
                for name, info in self._models.items()
            }

            res = {
                "models": models_dict,
                "memory": {
                    "rss_mb": self._rss_mb(),
                    "cuda_allocated_mb": self._cuda_allocated_mb(),
                    "cuda_reserved_mb": self._cuda_reserved_mb(),
                }
            }
            # Expose top-level model keys for direct access
            for name, m_stat in models_dict.items():
                if name not in res:
                    res[name] = m_stat
            return res

    @property
    def daemon_interval_sec(self) -> float:
        """Returns the background daemon eviction tick interval in seconds."""
        return self._daemon_interval_sec

    @daemon_interval_sec.setter
    def daemon_interval_sec(self, interval_sec: float):
        """Sets the background daemon eviction tick interval in seconds (configurable for tests)."""
        self._daemon_interval_sec = float(interval_sec)

    def set_daemon_interval(self, interval_sec: float):
        """Sets the background daemon eviction tick interval in seconds (configurable for tests)."""
        self._daemon_interval_sec = float(interval_sec)

    def start_daemon(self):
        """
        Starts the background eviction tick daemon. Idempotent (no-op if thread alive).
        Spawns a daemon thread targeting _daemon_loop.
        """
        with self._global_lock:
            if self._daemon_thread is not None and self._daemon_thread.is_alive():
                return
            self._stop_event.clear()
            if not self._atexit_registered:
                atexit.register(self.stop_daemon)
                self._atexit_registered = True

            enabled = os.environ.get("SIDECAR_IDLE_UNLOAD_ENABLED", "true").strip().lower() not in ("false", "0", "no", "off")
            interval_str = f"{int(self._daemon_interval_sec)}s" if self._daemon_interval_sec.is_integer() else f"{self._daemon_interval_sec}s"
            print(f"[Lifecycle] Daemon started (interval={interval_str}, enabled={enabled})", flush=True)

            self._daemon_thread = threading.Thread(
                target=self._daemon_loop,
                name="LifecycleDaemon",
                daemon=True
            )
            self._daemon_thread.start()

    def stop_daemon(self, timeout: float = 5.0):
        """
        Signals the background daemon to stop, sets _stop_event, and joins the thread.
        """
        thread = None
        with self._global_lock:
            if self._daemon_thread is None or not self._daemon_thread.is_alive():
                return
            self._stop_event.set()
            thread = self._daemon_thread
            self._daemon_thread = None

        if thread is not None:
            thread.join(timeout=timeout)
        print("[Lifecycle] Daemon stopped", flush=True)

    def _daemon_loop(self):
        """
        Background loop ticking every _daemon_interval_sec.
        Evaluates registered models and evicts idle models whose idle_ttl_sec has expired.
        """
        while not self._stop_event.wait(self._daemon_interval_sec):
            try:
                enabled = os.environ.get("SIDECAR_IDLE_UNLOAD_ENABLED", "true").strip().lower() not in ("false", "0", "no", "off")
                if not enabled:
                    continue

                with self._global_lock:
                    model_items = list(self._models.items())

                for name, info in model_items:
                    try:
                        if info.state != ModelState.LOADED:
                            continue
                        if info.in_flight_requests > 0:
                            continue
                        if self.is_keep_warm(name):
                            continue
                        idle_seconds = time.time() - info.last_accessed_timestamp
                        ttl = model_memory.effective_idle_ttl(name, info.idle_ttl_sec)
                        if ttl is not None and idle_seconds >= ttl:
                            rss_before = self._rss_mb()
                            cuda_before = self._cuda_allocated_mb()
                            evicted = self.unload(name)
                            if evicted:
                                rss_after = self._rss_mb()
                                cuda_after = self._cuda_allocated_mb()
                                idle_display = round(idle_seconds, 1)
                                print(
                                    f"[Lifecycle] Evicted '{name}' after {idle_display}s idle. "
                                    f"RSS: {rss_before}->{rss_after}MB, CUDA: {cuda_before}->{cuda_after}MB",
                                    flush=True
                                )
                    except Exception as model_err:
                        print(f"[Lifecycle Error] Eviction check failed for '{name}': {model_err}", file=sys.stderr, flush=True)
            except Exception as tick_err:
                print(f"[Lifecycle Error] Daemon tick error: {tick_err}", file=sys.stderr, flush=True)

    def _reclaim_memory(self):
        """Runs garbage collection and releases accelerator (CUDA/MPS) cache."""
        with inference_guard():
            gc.collect()
            from common import empty_device_cache
            empty_device_cache()

    def _rss_mb(self) -> float:
        """Returns process RSS in MB using psutil if available, else 0.0."""
        try:
            import psutil
            return round(psutil.Process().memory_info().rss / (1024 * 1024), 2)
        except Exception:
            return 0.0

    # The stats keys keep their historical ``cuda_*`` names; on Apple silicon
    # they report MPS (Metal) allocator memory instead.
    def _cuda_allocated_mb(self) -> float:
        """Accelerator allocated memory in MB (CUDA or MPS), else 0.0."""
        from common import device_memory_mb
        return device_memory_mb()["allocated"]

    def _cuda_reserved_mb(self) -> float:
        """Accelerator reserved memory in MB (CUDA or MPS), else 0.0."""
        from common import device_memory_mb
        return device_memory_mb()["reserved"]


# Shared singleton instance for sidecar runtime
lifecycle_manager = LifecycleManager()

try:
    from tts.synthesize import load_engine as _load_tts
    from tts.synthesize import unload_engine as _unload_tts
    lifecycle_manager.register(
        name="tts",
        loader=_load_tts,
        unloader=_unload_tts,
        idle_ttl_sec=int(os.environ.get("SIDECAR_TTS_IDLE_SEC", "300"))
    )
except ImportError:
    pass

