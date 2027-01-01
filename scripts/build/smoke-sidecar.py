"""
Smoke-test a packaged sidecar: start it, then embed, rerank and speak once.

The release build (build.mjs) checks the Node side; this checks that the
PyInstaller bundle actually runs the models on the target machine (it needs the
models, so it is not a build stage). Standard library only, so any Python 3
runs it, on the build machine or a test machine:

  python3 scripts/build/smoke-sidecar.py <sidecar executable> <model dir>

Exits 0 when all three answer. Prints the device each model reports and the
time each step took.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.request


def post(port: int, path: str, body: dict, timeout: float = 900) -> tuple[int, bytes]:
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}{path}",
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, r.read()


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__)
        return 2
    exe, models = sys.argv[1], sys.argv[2]
    env = {**os.environ, "DUNNELENS_MODEL_DIR": os.path.abspath(models), "PYTHONUNBUFFERED": "1"}
    env.pop("DUNNELENS_TOKEN", None)
    proc = subprocess.Popen([exe, "--port", "0"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env, text=True, errors="replace")
    lines: list[str] = []
    port: list[int] = []

    def read() -> None:
        assert proc.stdout is not None
        for line in proc.stdout:
            lines.append(line.rstrip())
            m = re.search(r"__DUNNELENS_BOOT__ python-sidecar port=(\d+)", line)
            if m:
                port.append(int(m.group(1)))

    threading.Thread(target=read, daemon=True).start()
    t0 = time.time()
    ok = True
    try:
        while not port and proc.poll() is None and time.time() - t0 < 300:
            time.sleep(0.2)
        if not port:
            print("FAILED: the sidecar did not report a port\n" + "\n".join(lines[-30:]))
            return 1
        print(f"started in {time.time() - t0:.1f} s on port {port[0]}")
        steps = [
            ("embed", "/v1/embed/batch", {"texts": ["DunneLens reads the whole book first.", "A second sentence."]}),
            ("rerank", "/v1/nlp/rerank", {"query": "Which animal purrs?", "candidates": [{"id": "a", "text": "Cats purr when content."}, {"id": "b", "text": "Rivers flow to the sea."}]}),
            ("tts", "/v1/tts/synthesize", {"text": "DunneLens can read this sentence aloud.", "voice": "af_heart"}),
        ]
        for name, path, body in steps:
            s = time.time()
            try:
                code, data = post(port[0], path, body)
                detail = f"{len(data)} bytes" if name == "tts" else data[:160].decode(errors="replace")
                print(f"{name}: HTTP {code} in {time.time() - s:.1f} s: {detail}")
                ok &= code == 200
            except Exception as e:  # noqa: BLE001 - report every failure and go on
                print(f"{name}: FAILED in {time.time() - s:.1f} s: {e}")
                ok = False
        for line in lines:
            if re.search(r"ready on|device|Loaded|loaded on", line, re.IGNORECASE):
                print(f"  log: {line[:200]}")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            proc.kill()
    if not ok:
        print("\n".join(lines[-25:]))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
