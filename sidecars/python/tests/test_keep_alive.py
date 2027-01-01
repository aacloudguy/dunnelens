"""The sidecar outlives Node's idle connections, so a request never meets one just closed."""

import http.client
import re
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
UVICORN_DEFAULT_S = 5


def test_idle_connection_is_still_open_after_uvicorns_default() -> None:
    proc = subprocess.Popen(
        [sys.executable, "main.py", "--port", "0"],
        cwd=ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
    )
    try:
        assert proc.stdout is not None
        port = 0
        for line in proc.stdout:
            found = re.search(r"python-sidecar port=(\d+)", line)
            if found:
                port = int(found.group(1))
                break
        assert port, "the sidecar did not start"
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        conn.request("GET", "/v1/health")
        conn.getresponse().read()
        sock = conn.sock
        time.sleep(UVICORN_DEFAULT_S + 1.5)
        conn.request("GET", "/v1/health")
        assert conn.getresponse().status == 200
        assert conn.sock is sock, "the same connection answered"
    finally:
        proc.terminate()
        proc.wait(timeout=20)
