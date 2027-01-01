"""common.empty_device_cache(): never imports torch. An idle unload of a model
that never used torch (OCR on Apple Vision) runs it under the device lock; a cold
``import torch`` there froze every route for the length of the import.

Needs no torch: a fake module stands in when one is "already imported".
"""
import builtins
import os
import sys
import unittest
from types import ModuleType, SimpleNamespace
from unittest import mock

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

import common


class EmptyDeviceCacheTest(unittest.TestCase):
    def test_does_not_import_torch(self):
        modules = {k: v for k, v in sys.modules.items() if k != "torch"}
        real_import = builtins.__import__

        def guard(name, *a, **k):
            if name == "torch" or name.startswith("torch."):
                raise AssertionError("empty_device_cache imported torch")
            return real_import(name, *a, **k)

        with mock.patch.dict(sys.modules, modules, clear=True), mock.patch.object(builtins, "__import__", guard):
            common.empty_device_cache()
            self.assertNotIn("torch", sys.modules)

    def test_releases_cache_when_torch_is_loaded(self):
        calls = []
        fake = ModuleType("torch")
        fake.cuda = SimpleNamespace(is_available=lambda: True, empty_cache=lambda: calls.append("cuda"))
        with mock.patch.dict(sys.modules, {"torch": fake}):
            common.empty_device_cache()
        self.assertEqual(calls, ["cuda"])


if __name__ == "__main__":
    unittest.main()
