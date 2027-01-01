"""
model_memory: the "Unload search models after" setting and load-time history
(performance pass, 2026-11-30). Uses temp files only.
"""

import json
import os
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import model_memory
from lifecycle import LifecycleManager


class _Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.settings = os.path.join(self.tmp.name, "settings.json")
        env = {"SETTINGS_FILE_PATH": self.settings}
        for var in ("DUNNELENS_DATA_DIR", "SIDECAR_EMBED_IDLE_SEC", "SIDECAR_RERANKER_IDLE_SEC", "TTS_KEEP_LOADED"):
            env[var] = ""
        self.env = mock.patch.dict(os.environ, env)
        self.env.start()
        for var in ("DUNNELENS_DATA_DIR", "SIDECAR_EMBED_IDLE_SEC", "SIDECAR_RERANKER_IDLE_SEC", "TTS_KEEP_LOADED"):
            os.environ.pop(var, None)
        model_memory.reset_for_tests()

    def tearDown(self):
        self.env.stop()
        self.tmp.cleanup()
        model_memory.reset_for_tests()

    def write(self, data):
        with open(self.settings, "w", encoding="utf-8") as f:
            json.dump(data, f)
        # A new mtime even within the same clock tick.
        st = os.stat(self.settings)
        os.utime(self.settings, ns=(st.st_atime_ns, st.st_mtime_ns + 1_000_000))


class TestUnloadPolicy(_Base):
    def test_no_settings_file_uses_the_default(self):
        self.assertEqual(model_memory.effective_idle_ttl("reranker", 120), 120)

    def test_auto_uses_the_default(self):
        self.write({"models": {"unloadAfter": "auto"}})
        self.assertEqual(model_memory.effective_idle_ttl("embed", 900), 900)

    def test_minutes(self):
        self.write({"models": {"unloadAfter": "30"}})
        self.assertEqual(model_memory.effective_idle_ttl("reranker", 120), 1800)
        self.assertEqual(model_memory.effective_idle_ttl("embed", 900), 1800)

    def test_never(self):
        self.write({"models": {"unloadAfter": "never"}})
        self.assertIsNone(model_memory.effective_idle_ttl("reranker", 120))

    def test_other_models_keep_their_default(self):
        self.write({"models": {"unloadAfter": "never"}})
        self.assertEqual(model_memory.effective_idle_ttl("ocr", 300), 300)

    def test_unknown_value_falls_back_to_auto(self):
        self.write({"models": {"unloadAfter": "5000"}})
        self.assertEqual(model_memory.effective_idle_ttl("reranker", 120), 120)

    def test_env_override_wins(self):
        self.write({"models": {"unloadAfter": "never"}})
        with mock.patch.dict(os.environ, {"SIDECAR_RERANKER_IDLE_SEC": "45"}):
            self.assertEqual(model_memory.effective_idle_ttl("reranker", 45), 45)

    def test_a_changed_file_is_reread(self):
        self.write({"models": {"unloadAfter": "2"}})
        self.assertEqual(model_memory.effective_idle_ttl("reranker", 120), 120)
        self.write({"models": {"unloadAfter": "10"}})
        self.assertEqual(model_memory.effective_idle_ttl("reranker", 120), 600)

    def test_tts_keep_loaded_reads_settings_file_path(self):
        manager = LifecycleManager()
        self.assertFalse(manager.is_keep_warm("tts"))
        self.write({"tts": {"keepLoaded": True}})
        self.assertTrue(manager.is_keep_warm("tts"))


class TestDaemonUsesTheSetting(_Base):
    def _manager_with_loaded(self, name, ttl):
        manager = LifecycleManager(daemon_interval_sec=0.05)
        manager.register(name=name, loader=lambda: object(), unloader=lambda m=None: None, idle_ttl_sec=ttl)
        manager.warm(name)
        manager._models[name].last_accessed_timestamp = time.time() - 3600
        return manager

    def _run_daemon_briefly(self, manager):
        manager.start_daemon()
        time.sleep(0.3)
        manager.stop_daemon()

    def test_never_keeps_an_idle_model(self):
        self.write({"models": {"unloadAfter": "never"}})
        manager = self._manager_with_loaded("reranker", 1)
        self._run_daemon_briefly(manager)
        self.assertEqual(manager.get_state("reranker"), "LOADED")

    def test_auto_unloads_an_idle_model(self):
        self.write({"models": {"unloadAfter": "auto"}})
        manager = self._manager_with_loaded("reranker", 1)
        self._run_daemon_briefly(manager)
        self.assertEqual(manager.get_state("reranker"), "UNLOADED")

    def test_status_reports_policy_and_load_history(self):
        self.write({"models": {"unloadAfter": "10"}})
        manager = self._manager_with_loaded("reranker", 120)
        status = manager.status()["models"]["reranker"]
        self.assertEqual(status["idle_ttl_sec"], 600)
        self.assertEqual(status["load_count"], 1)
        self.assertIsNotNone(status["typical_load_seconds"])


class TestLoadHistory(_Base):
    def test_median_of_recent_loads(self):
        for s in (10, 30, 12):
            model_memory.record_load("embed", s)
        self.assertEqual(model_memory.typical_load_seconds("embed"), 12)
        self.assertIsNone(model_memory.typical_load_seconds("reranker"))

    def test_keeps_only_the_last_ten(self):
        for s in range(15):
            model_memory.record_load("embed", s)
        self.assertEqual(model_memory.load_count("embed"), 10)

    def test_not_written_without_a_data_dir(self):
        model_memory.record_load("embed", 5)
        self.assertEqual(os.listdir(self.tmp.name), [])

    def test_persisted_with_a_data_dir(self):
        with mock.patch.dict(os.environ, {"DUNNELENS_DATA_DIR": self.tmp.name}):
            model_memory.record_load("reranker", 9.5)
            model_memory.reset_for_tests()  # as after a restart
            self.assertEqual(model_memory.typical_load_seconds("reranker"), 9.5)
            self.assertTrue(os.path.exists(os.path.join(self.tmp.name, model_memory.LOAD_TIMES_FILE)))


if __name__ == "__main__":
    unittest.main()
