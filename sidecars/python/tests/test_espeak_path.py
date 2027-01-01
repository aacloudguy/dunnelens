"""eSpeak NG data path length (tts/espeak_path.py).

libespeak-ng exits the process when its data path does not fit its 160-byte
buffer, which happened with the app bundle at a long install path. The
end-to-end checks run in a subprocess for that reason.
"""
import os
import subprocess
import sys
import tempfile
import textwrap

import pytest

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

from tts import espeak_path as ep


def _fake_data(root):
    for name in ep._EN_FILES:
        with open(os.path.join(root, name), "w") as f:
            f.write(name)
    for name in ep._EN_DIRS:
        os.makedirs(os.path.join(root, name, "sub"))
        with open(os.path.join(root, name, "sub", "x"), "w") as f:
            f.write("x")
    with open(os.path.join(root, "ru_dict"), "w") as f:
        f.write("not needed")


def test_length_limit():
    assert ep.is_short_enough("/Applications/DunneLens.app/Contents/Resources/sidecar/_internal/espeakng_loader/espeak-ng-data")
    assert not ep.is_short_enough("/" + "x" * ep.MAX_DATA_PATH_BYTES)
    # Counted in bytes, as the C buffer is.
    assert not ep.is_short_enough("/" + "é" * (ep.MAX_DATA_PATH_BYTES // 2))


def test_copy_english_subset():
    with tempfile.TemporaryDirectory() as src, tempfile.TemporaryDirectory() as base:
        _fake_data(src)
        dest = ep.copy_english_data(src, base=base)
        assert sorted(os.listdir(dest)) == sorted(ep._EN_FILES + ep._EN_DIRS + (ep._DONE,))
        with open(os.path.join(dest, "lang", "sub", "x")) as f:
            assert f.read() == "x"
        # A later launch reuses the copy and leaves nothing else behind.
        assert ep.copy_english_data(src, base=base) == dest
        assert os.listdir(base) == [os.path.basename(dest)]


def test_incomplete_copy_is_replaced():
    with tempfile.TemporaryDirectory() as src, tempfile.TemporaryDirectory() as base:
        _fake_data(src)
        dest = ep.copy_english_data(src, base=base)
        os.remove(os.path.join(dest, ep._DONE))
        os.remove(os.path.join(dest, "phontab"))
        assert ep.copy_english_data(src, base=base) == dest
        assert os.path.isfile(os.path.join(dest, "phontab"))
        assert os.listdir(base) == [os.path.basename(dest)]


def _espeak_data():
    pytest.importorskip("misaki.espeak")
    import espeakng_loader

    return espeakng_loader.get_data_path()


_PROBE = textwrap.dedent("""
    import sys
    sys.path.insert(0, {root!r})
    from misaki import espeak
    from phonemizer.backend.espeak.wrapper import EspeakWrapper
    EspeakWrapper.set_data_path({data!r})
    if {fix!r}:
        from tts.espeak_path import prepare_espeak
        prepare_espeak()
    try:
        fb = espeak.EspeakFallback(british=False)
    except RuntimeError as e:
        print("NOFALLBACK", e)
        sys.exit(0)
    from dataclasses import dataclass
    @dataclass
    class T:
        text: str
    print("PHONEMES", fb(T("Zyxquor"))[0])
""")


def _probe(data, fix, env=None):
    code = _PROBE.format(root=sys_path_dir, data=data, fix=fix)
    return subprocess.run([sys.executable, "-c", code], check=False, capture_output=True, text=True, timeout=120,
                          env={**os.environ, **(env or {})})


@pytest.fixture
def long_data_dir():
    src = _espeak_data()
    with tempfile.TemporaryDirectory() as d:
        deep = os.path.join(d, *(["a-rather-long-folder-name"] * 8), "espeak-ng-data")
        os.makedirs(os.path.dirname(deep))
        # Only the English subset: enough for en-us, and quick to copy.
        tmp = ep.copy_english_data(src, base=d)
        os.rename(tmp, deep)
        os.remove(os.path.join(deep, ep._DONE))
        assert not ep.is_short_enough(deep)
        yield deep


def test_long_path_kills_espeak_without_the_fix(long_data_dir):
    r = _probe(long_data_dir, fix=False)
    assert r.returncode != 0 and "PHONEMES" not in r.stdout, r.stdout + r.stderr


def test_long_path_works_with_the_fix(long_data_dir):
    with tempfile.TemporaryDirectory() as short_tmp:  # the copy goes here, not in the real temp dir
        r = _probe(long_data_dir, fix=True, env={"TMPDIR": short_tmp})
        assert [n for n in os.listdir(short_tmp) if n.startswith("dl-espeak-")], r.stdout
    assert r.returncode == 0, r.stderr
    assert "PHONEMES" in r.stdout and "eSpeak data path is too long" in r.stdout


def test_fallback_is_disabled_when_no_short_copy_is_possible(long_data_dir):
    # TMPDIR as long as the data path: the copy would be too long as well.
    tmp = os.path.dirname(long_data_dir)
    r = _probe(long_data_dir, fix=True, env={"TMPDIR": tmp})
    assert r.returncode == 0, r.stderr
    assert "NOFALLBACK" in r.stdout and "install path is too long" in r.stdout
