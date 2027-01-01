"""Phase 2: the sidecar exits when the Tauri shell that launched it is gone."""
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

from parent_watchdog import (
    SUPERVISOR_PID_ENV,
    expected_supervisor_pid,
    start_parent_watchdog,
)


class ExpectedPidTests(unittest.TestCase):
    def test_inactive_cases(self):
        self.assertIsNone(expected_supervisor_pid({}))
        self.assertIsNone(expected_supervisor_pid({SUPERVISOR_PID_ENV: "4242"}, platform="win32"))
        for bad in ("", "abc", "0", "1", "-5"):
            self.assertIsNone(expected_supervisor_pid({SUPERVISOR_PID_ENV: bad}, platform="darwin"), bad)

    def test_valid_pid(self):
        self.assertEqual(expected_supervisor_pid({SUPERVISOR_PID_ENV: "4242"}, platform="linux"), 4242)


class WatchdogTests(unittest.TestCase):
    def test_not_started_without_env(self):
        self.assertIsNone(start_parent_watchdog(lambda: None, env={}))

    def test_quiet_while_parent_matches_then_fires_once(self):
        ppid = [4242]
        fired = threading.Event()
        calls = []

        def on_orphaned():
            calls.append(1)
            fired.set()

        stop = start_parent_watchdog(
            on_orphaned,
            env={SUPERVISOR_PID_ENV: "4242"},
            get_ppid=lambda: ppid[0],
            platform="darwin",
            interval_s=0.01,
        )
        self.assertIsNotNone(stop)
        time.sleep(0.05)
        self.assertEqual(calls, [])
        ppid[0] = 1
        self.assertTrue(fired.wait(1.0))
        time.sleep(0.05)
        self.assertEqual(calls, [1])

    def test_terminate_survives_closed_stderr(self):
        # The shell owned the stderr pipe; once it is gone, printing raises.
        class DeadPipe:
            def write(self, _s):
                raise BrokenPipeError(32, "Broken pipe")

            def flush(self):
                raise BrokenPipeError(32, "Broken pipe")

        import parent_watchdog

        killed = []
        with mock.patch.object(sys, "stderr", DeadPipe()), \
                mock.patch.object(parent_watchdog.os, "kill", lambda pid, sig: killed.append((pid, sig))), \
                mock.patch.object(parent_watchdog.threading, "Timer") as timer:
            parent_watchdog._terminate_self()
        self.assertEqual(killed, [(os.getpid(), signal.SIGTERM)])
        timer.return_value.start.assert_called_once()

    @unittest.skipIf(sys.platform == "win32", "Unix re-parenting only")
    def test_real_orphaned_child_exits(self):
        with tempfile.TemporaryDirectory() as tmp:
            marker = os.path.join(tmp, "exited")
            child = os.path.join(tmp, "child.py")
            with open(child, "w", encoding="utf-8") as fh:
                fh.write(
                    "import sys, time\n"
                    f"sys.path.insert(0, {sys_path_dir!r})\n"
                    "from parent_watchdog import start_parent_watchdog\n"
                    f"start_parent_watchdog(lambda: (open({marker!r}, 'w').close()), interval_s=0.05)\n"
                    "time.sleep(10)\n"
                )
            # sh starts the watcher with sh's own PID, prints the child PID, exits.
            out = subprocess.run(
                ["/bin/sh", "-c", f'{SUPERVISOR_PID_ENV}=$$ "$0" -I "$1" >/dev/null 2>&1 & echo $!', sys.executable, child],
                capture_output=True, text=True, check=True,
            )
            child_pid = int(out.stdout.strip())
            try:
                deadline = time.time() + 5
                while not os.path.exists(marker) and time.time() < deadline:
                    time.sleep(0.05)
                self.assertTrue(os.path.exists(marker), "orphaned child should notice the parent is gone")
            finally:
                try:
                    os.kill(child_pid, 9)
                except ProcessLookupError:
                    pass


if __name__ == "__main__":
    unittest.main()
