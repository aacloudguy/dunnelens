"""Two models must never load at the same time.

transformers changes torch's default dtype for the whole process while it builds
a model. On 2026-12-24 BGE-M3 and the reranker loaded at once, one of them got
part of its weights in fp32 and part in fp16, and MPS aborted the sidecar on the
first call. The lifecycle manager now runs one load at a time.
"""
import importlib.util
import os
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

import model_memory
from lifecycle import LifecycleManager

HAS_TORCH = all(importlib.util.find_spec(m) is not None for m in ("torch", "transformers"))


def _start_together(*targets):
    """Runs the targets on their own threads, released at the same moment; returns errors."""
    barrier = threading.Barrier(len(targets))
    errors = []

    def run(target):
        barrier.wait()
        try:
            target()
        except Exception as err:  # reported by the test
            errors.append(err)

    threads = [threading.Thread(target=run, args=(t,), daemon=True) for t in targets]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)
    if any(t.is_alive() for t in threads):
        errors.append(TimeoutError("a load never finished"))
    return errors


class TestLoadSerialised(unittest.TestCase):
    def setUp(self):
        # Load times go to a file in the data dir; keep the tests out of it.
        recorder = patch.object(model_memory, "record_load")
        self.record_load = recorder.start()
        self.addCleanup(recorder.stop)

    def test_warm_and_acquire_of_two_models_do_not_overlap(self):
        manager = LifecycleManager()
        lock = threading.Lock()
        active = 0
        most = 0

        def loader():
            nonlocal active, most
            with lock:
                active += 1
                most = max(most, active)
            time.sleep(0.1)
            with lock:
                active -= 1
            return object()

        manager.register("a", load_fn=loader)
        manager.register("b", load_fn=loader)

        def use_b():
            with manager.acquire("b"):
                pass

        self.assertEqual(_start_together(lambda: manager.warm("a"), use_b), [])
        self.assertEqual(most, 1)
        self.assertEqual((manager.get_state("a"), manager.get_state("b")), ("LOADED", "LOADED"))

    def test_waiting_load_shows_elapsed_time_but_records_only_its_own(self):
        manager = LifecycleManager()
        release = threading.Event()
        started = threading.Event()

        def slow():
            started.set()
            release.wait(10)

        manager.register("slow", load_fn=slow)
        manager.register("next", load_fn=lambda: None)
        t1 = threading.Thread(target=lambda: manager.warm("slow"), daemon=True)
        t1.start()
        self.assertTrue(started.wait(5))
        t2 = threading.Thread(target=lambda: manager.warm("next"), daemon=True)
        t2.start()
        time.sleep(0.3)
        self.assertEqual(manager.get_state("next"), "LOADING")
        self.assertIsNotNone(manager.loading_seconds("next"))
        release.set()
        t1.join(5)
        t2.join(5)
        times = {c.args[0]: c.args[1] for c in self.record_load.call_args_list}
        self.assertGreaterEqual(times["slow"], 0.25)
        self.assertLess(times["next"], 0.2)

    def test_failed_load_releases_the_lock(self):
        manager = LifecycleManager()

        def broken():
            raise RuntimeError("no weights")

        manager.register("broken", load_fn=broken)
        manager.register("good", load_fn=lambda: None)
        with self.assertRaises(RuntimeError):
            manager.warm("broken")
        self.assertEqual(_start_together(lambda: manager.warm("good")), [])
        self.assertEqual(manager.get_state("good"), "LOADED")

    def test_parallel_load_does_not_wait(self):
        manager = LifecycleManager()
        release = threading.Event()
        started = threading.Event()

        def slow():
            started.set()
            release.wait(10)

        manager.register("slow", load_fn=slow)
        manager.register("ocr", load_fn=lambda: None, parallel_load=True)
        t = threading.Thread(target=lambda: manager.warm("slow"), daemon=True)
        t.start()
        self.assertTrue(started.wait(5))
        try:
            self.assertTrue(manager.warm("ocr"))
            self.assertEqual(manager.get_state("slow"), "LOADING")
        finally:
            release.set()
            t.join(5)

    @unittest.skipUnless(HAS_TORCH, "needs torch and transformers")
    def test_real_loaders_give_one_dtype(self):
        import torch
        from transformers import (
            AutoModel,
            AutoModelForSequenceClassification,
            XLMRobertaConfig,
            XLMRobertaForSequenceClassification,
            XLMRobertaModel,
        )

        size = {
            "vocab_size": 200, "hidden_size": 32, "num_hidden_layers": 12, "num_attention_heads": 4,
            "intermediate_size": 64, "max_position_embeddings": 64,
        }
        with tempfile.TemporaryDirectory() as tmp:
            embed_dir, rerank_dir = os.path.join(tmp, "embed"), os.path.join(tmp, "rerank")
            XLMRobertaModel(XLMRobertaConfig(**size)).save_pretrained(embed_dir)
            XLMRobertaForSequenceClassification(XLMRobertaConfig(num_labels=1, **size)).save_pretrained(rerank_dir)
            before = torch.get_default_dtype()
            self.addCleanup(torch.set_default_dtype, before)
            # Without the lock about half of these rounds go wrong.
            for _ in range(12):
                manager = LifecycleManager()
                manager.register("embed", load_fn=lambda: AutoModel.from_pretrained(
                    embed_dir, local_files_only=True, torch_dtype=torch.float16))
                manager.register("reranker", load_fn=lambda: AutoModelForSequenceClassification.from_pretrained(
                    rerank_dir, local_files_only=True, torch_dtype=torch.float16))
                self.assertEqual(_start_together(
                    lambda m=manager: m.warm("embed"), lambda m=manager: m.warm("reranker")), [])
                for name in ("embed", "reranker"):
                    dtypes = {p.dtype for p in manager.models[name].instance.parameters()}
                    self.assertEqual(dtypes, {torch.float16}, name)
                self.assertEqual(torch.get_default_dtype(), before)


if __name__ == "__main__":
    unittest.main()
