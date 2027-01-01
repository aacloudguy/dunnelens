"""Exit the sidecar when the Tauri shell that launched it is gone.

On Unix the shell starts each child as its own process-group leader, so a
Ctrl+C in the terminal no longer reaches the child, and a shell that dies
without running its shutdown (SIGKILL, crash) would leave the sidecar
orphaned, still holding its models in memory. The shell passes its PID in
``DUNNELENS_SUPERVISOR_PID``; once the shell exits, this process is
re-parented and ``os.getppid()`` stops matching.

Does nothing when the variable is unset (dev runs, tests) or on Windows,
where the shell stops children with ``taskkill /T`` instead.
"""

from __future__ import annotations

import os
import signal
import sys
import threading
from collections.abc import Callable, Mapping

SUPERVISOR_PID_ENV = "DUNNELENS_SUPERVISOR_PID"
DEFAULT_INTERVAL_S = 2.0
# If the graceful shutdown hangs, nobody else is left to SIGKILL us.
HARD_EXIT_AFTER_S = 15.0


def _terminate_self() -> None:
    # SIGTERM lets uvicorn run its normal graceful shutdown.
    # stderr is a pipe to the shell, which is gone: printing can raise BrokenPipeError, which
    # used to end this thread before the kill and leave the sidecar running.
    try:
        print("[Sidecar] Supervisor exited; shutting down.", file=sys.stderr, flush=True)
    except (OSError, ValueError):
        pass
    hard_exit = threading.Timer(HARD_EXIT_AFTER_S, os._exit, args=(0,))
    hard_exit.daemon = True
    hard_exit.start()
    os.kill(os.getpid(), signal.SIGTERM)


def expected_supervisor_pid(env: Mapping[str, str], platform: str = sys.platform) -> int | None:
    """The shell's PID to watch, or None when the watchdog should stay off."""
    if platform == "win32":
        return None
    try:
        pid = int(env.get(SUPERVISOR_PID_ENV, ""))
    except ValueError:
        return None
    return pid if pid > 1 else None


def start_parent_watchdog(
    on_orphaned: Callable[[], None] = _terminate_self,
    *,
    env: Mapping[str, str] | None = None,
    get_ppid: Callable[[], int] = os.getppid,
    platform: str = sys.platform,
    interval_s: float = DEFAULT_INTERVAL_S,
) -> threading.Event | None:
    """Start the daemon thread. Returns an Event that stops it, or None if inactive."""
    expected = expected_supervisor_pid(os.environ if env is None else env, platform)
    if expected is None:
        return None
    stop = threading.Event()

    def watch() -> None:
        # The first check runs immediately: the shell may already be gone.
        while not stop.is_set():
            if get_ppid() != expected:
                on_orphaned()
                return
            stop.wait(interval_s)

    threading.Thread(target=watch, name="parent-watchdog", daemon=True).start()
    return stop
