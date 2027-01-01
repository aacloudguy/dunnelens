"""/v1/ready reflects whether OCR can serve, not whether it happens to be loaded.

OCR loads lazily, so an idle sidecar (state UNLOADED) must report ready; before
this fix it answered 503 "warming" until the first OCR request.
"""
import os
import sys
import unittest
from unittest import mock

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

from fastapi.testclient import TestClient

import ocr.routes as ocr_routes
from main import app

client = TestClient(app, base_url="http://127.0.0.1")


class TestOcrReady(unittest.TestCase):
    def _get(self, state: str):
        with mock.patch.object(ocr_routes.lifecycle_manager, "get_state", return_value=state):
            return client.get("/v1/ready")

    def test_unloaded_is_ready(self):
        r = self._get("UNLOADED")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["state"], "UNLOADED")

    def test_loaded_is_ready(self):
        r = self._get("LOADED")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["status"], "ready")

    def test_loading_and_unloading_are_not_ready(self):
        for state in ("LOADING", "UNLOADING"):
            r = self._get(state)
            self.assertEqual(r.status_code, 503, state)
            self.assertEqual(r.json()["state"], state)

    def test_fresh_sidecar_is_ready_without_loading_ocr(self):
        # No mock: a freshly imported sidecar has not loaded OCR.
        self.assertEqual(ocr_routes.lifecycle_manager.get_state("ocr"), "UNLOADED")
        r = client.get("/v1/ready")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(ocr_routes.lifecycle_manager.get_state("ocr"), "UNLOADED")

    def test_health_reports_ready(self):
        r = client.get("/v1/health")
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.json()["ready"])


if __name__ == "__main__":
    unittest.main()
