"""Accelerator work must never run on two threads at once, nor queue forever.

FastAPI runs the sync routes on a thread pool. On 2026-11-29 two embed batches
ran BGE-M3 on MPS at the same time and corrupted the heap inside torch
(MetalShaderLibrary::exec_unary_kernel, SIGTRAP). common.inference_guard()
serialises every forward pass, load and cache release; these tests drive the
real routes from several threads with a fake model that records overlap.
"""
import os
import sys
import threading
import time
import unittest
from unittest.mock import patch

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

import embed.routes as embed_routes
from embed.routes import EmbedBatchRequest, embed_batch
from lifecycle import ModelState


class _OverlapRecorder:
    """Fake model whose inference call notes how many threads are inside it."""

    def __init__(self, result):
        self._result = result
        self._lock = threading.Lock()
        self.active = 0
        self.max_active = 0
        self.calls = 0

    def _run(self):
        with self._lock:
            self.active += 1
            self.calls += 1
            self.max_active = max(self.max_active, self.active)
        time.sleep(0.05)  # long enough for the other threads to arrive
        with self._lock:
            self.active -= 1
        return self._result

    def encode(self, texts, **_kwargs):
        return self._run()

    def predict(self, pairs):
        return self._run()


def _run_threads(target, n=6):
    errors = []

    def wrapped():
        try:
            target()
        except Exception as err:  # any failure is reported by the test
            errors.append(err)

    threads = [threading.Thread(target=wrapped) for _ in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=10)
    return errors


class TestInferenceSerialised(unittest.TestCase):
    def test_concurrent_embed_batches_do_not_overlap(self):
        model = _OverlapRecorder([[0.1, 0.2]])
        embed_routes._embedder = model
        try:
            with patch.object(embed_routes.lifecycle_manager, "get_state", return_value=ModelState.LOADED.value), \
                 patch.object(embed_routes.lifecycle_manager, "acquire") as acquire:
                acquire.return_value.__enter__.return_value = model
                results = []
                errors = _run_threads(lambda: results.append(embed_batch(EmbedBatchRequest(texts=["x"]))))
        finally:
            embed_routes._embedder = None
        self.assertEqual(errors, [])
        self.assertEqual(model.calls, 6)
        self.assertTrue(all(isinstance(r, dict) and r.get("status") == "success" for r in results))
        self.assertEqual(model.max_active, 1)

    def test_embed_and_rerank_share_one_lock(self):
        """An embed batch and a rerank must not run together either."""
        from common import inference_guard

        model = _OverlapRecorder([[0.1]])
        embed_routes._embedder = model

        def rerank_like():
            # Same pattern as nlp/routes.py around model.predict().
            with inference_guard():
                model.predict([("q", "p")])

        try:
            with patch.object(embed_routes.lifecycle_manager, "get_state", return_value=ModelState.LOADED.value), \
                 patch.object(embed_routes.lifecycle_manager, "acquire") as acquire:
                acquire.return_value.__enter__.return_value = model
                def embed_like():
                    embed_batch(EmbedBatchRequest(texts=["x"]))

                threads = [threading.Thread(target=rerank_like if i % 2 else embed_like) for i in range(6)]
                for t in threads:
                    t.start()
                for t in threads:
                    t.join(timeout=10)
        finally:
            embed_routes._embedder = None
        self.assertEqual(model.calls, 6)
        self.assertEqual(model.max_active, 1)

    def test_guard_is_reentrant(self):
        """A loader that runs a warm-up pass takes the guard twice on one thread."""
        from common import inference_guard

        done = threading.Event()

        def nested():
            with inference_guard():  # noqa: SIM117 - nesting is what this tests
                with inference_guard():
                    done.set()

        t = threading.Thread(target=nested)
        t.start()
        t.join(timeout=2)
        self.assertTrue(done.is_set())


class TestDeviceWaitBudget(unittest.TestCase):
    """max_wait_ms: answer 503 SIDECAR_BUSY instead of running stale work."""

    def _hold_lock(self, seconds):
        from common import inference_guard

        held = threading.Event()

        def hold():
            with inference_guard():
                held.set()
                time.sleep(seconds)

        t = threading.Thread(target=hold)
        t.start()
        held.wait(2)
        return t

    def test_busy_guard_raises_after_budget(self):
        from common import DeviceBusy, inference_guard

        t = self._hold_lock(0.5)
        t0 = time.monotonic()
        with self.assertRaises(DeviceBusy), inference_guard(50):
            pass
        self.assertLess(time.monotonic() - t0, 0.4)
        t.join()

    def test_guard_without_budget_waits(self):
        from common import inference_guard

        t = self._hold_lock(0.2)
        with inference_guard():  # no budget: waits for the holder
            pass
        t.join()

    def test_embed_route_answers_sidecar_busy(self):
        import json

        model = _OverlapRecorder([[0.1]])
        embed_routes._embedder = model
        t = self._hold_lock(0.5)
        try:
            with patch.object(embed_routes.lifecycle_manager, "get_state", return_value=ModelState.LOADED.value), \
                 patch.object(embed_routes.lifecycle_manager, "acquire") as acquire:
                acquire.return_value.__enter__.return_value = model
                res = embed_batch(EmbedBatchRequest(texts=["x"], max_wait_ms=50))
        finally:
            t.join()
            embed_routes._embedder = None
        self.assertEqual(res.status_code, 503)
        self.assertEqual(json.loads(res.body)["code"], "SIDECAR_BUSY")
        self.assertEqual(model.calls, 0)  # the stale request never ran


class TestIdleTtl(unittest.TestCase):
    def test_env_wins(self):
        from common import idle_ttl_sec

        with patch.dict(os.environ, {"X_IDLE": "42"}):
            self.assertEqual(idle_ttl_sec("X_IDLE", 600, 120), 42)

    def test_small_mac_gets_short_ttl(self):
        import common

        with patch.dict(os.environ, {}, clear=False), \
             patch.object(common.sys, "platform", "darwin"), \
             patch.object(common, "_total_ram_bytes", return_value=8 * 1024**3):
            os.environ.pop("X_IDLE", None)
            self.assertEqual(common.idle_ttl_sec("X_IDLE", 600, 120), 120)

    def test_big_or_non_mac_keeps_default(self):
        import common

        os.environ.pop("X_IDLE", None)
        with patch.object(common.sys, "platform", "darwin"), \
             patch.object(common, "_total_ram_bytes", return_value=64 * 1024**3):
            self.assertEqual(common.idle_ttl_sec("X_IDLE", 600, 120), 600)
        with patch.object(common.sys, "platform", "win32"), \
             patch.object(common, "_total_ram_bytes", return_value=8 * 1024**3):
            self.assertEqual(common.idle_ttl_sec("X_IDLE", 600, 120), 600)

if __name__ == "__main__":
    unittest.main()
