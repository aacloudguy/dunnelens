"""common.warm_torch_libraries(): reads torch's .dylib files once, before the
first ``import torch``, so that import does not hold the GIL through cold disk
reads (a cold Kokoro load froze /v1/tts/status for 9 s).

Uses a fake torch package in a temp dir; needs no torch.
"""
import os
import sys
import tempfile
import unittest
from types import ModuleType, SimpleNamespace
from unittest import mock

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

import common


class WarmTorchLibrariesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        pkg = os.path.join(self.tmp.name, "torch")
        os.makedirs(os.path.join(pkg, "lib"))
        open(os.path.join(pkg, "__init__.py"), "w").close()
        for name, size in (("libtorch_cpu.dylib", 5 << 20), ("libc10.dylib", 10), ("notes.txt", 10)):
            with open(os.path.join(pkg, "lib", name), "wb") as f:
                f.write(b"\0" * size)
        self.spec = SimpleNamespace(origin=os.path.join(pkg, "__init__.py"))
        self.opened = []
        real_open = open

        def spy_open(path, *a, **k):
            self.opened.append(os.path.basename(path))
            return real_open(path, *a, **k)

        modules = {k: v for k, v in sys.modules.items() if k != "torch"}
        self.patches = [
            mock.patch.object(common, "_torch_libs_warmed", False),
            mock.patch.object(common.importlib.util, "find_spec", return_value=self.spec),
            mock.patch("builtins.open", spy_open),
            mock.patch.dict(sys.modules, modules, clear=True),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()
        self.tmp.cleanup()

    def test_reads_every_dylib_once_on_macos(self):
        with mock.patch.object(common.sys, "platform", "darwin"):
            common.warm_torch_libraries()
            common.warm_torch_libraries()
        self.assertEqual(sorted(self.opened), ["libc10.dylib", "libtorch_cpu.dylib"])

    def test_does_nothing_off_macos(self):
        for platform in ("linux", "win32"):
            with mock.patch.object(common.sys, "platform", platform):
                common.warm_torch_libraries()
        self.assertEqual(self.opened, [])

    def test_does_nothing_once_torch_is_imported(self):
        sys.modules["torch"] = ModuleType("torch")
        with mock.patch.object(common.sys, "platform", "darwin"):
            common.warm_torch_libraries()
        self.assertEqual(self.opened, [])

    def test_missing_torch_or_lib_folder_is_harmless(self):
        with mock.patch.object(common.sys, "platform", "darwin"), \
             mock.patch.object(common.importlib.util, "find_spec", return_value=None):
            common.warm_torch_libraries()
        common._torch_libs_warmed = False
        self.spec.origin = os.path.join(self.tmp.name, "nowhere", "__init__.py")
        with mock.patch.object(common.sys, "platform", "darwin"):
            common.warm_torch_libraries()
        self.assertEqual(self.opened, [])


if __name__ == "__main__":
    unittest.main()
