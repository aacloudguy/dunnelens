"""
sidecars/python/tests/test_integrity_manifest.py

Integrity gate for every pinned model file (security/integrity.py). Runs without
torch and without the real multi-GB models: fixtures are small files pinned in a
temporary manifest passed via DUNNELENS_MODELS_MANIFEST.
"""

import hashlib
import json
import os
import re
import sys

import pytest

_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if _root not in sys.path:
    sys.path.insert(0, _root)

from security import integrity
from security.integrity import ModelIntegrityError

REPO_MANIFEST = os.path.abspath(os.path.join(_root, "..", "..", "backend", "config", "models.json"))
EMBED_SUBDIR = "sentence_transformers/models--test--fixture-embed"
REAL_EMBED_SUBDIR = "sentence_transformers/models--BAAI--bge-m3"


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


@pytest.fixture
def env(tmp_path, monkeypatch):
    """Model dir with a fake bge-m3 install pinned by a temporary manifest."""
    models = tmp_path / "models"
    target = models / EMBED_SUBDIR
    (target / "1_Pooling").mkdir(parents=True)
    files = {
        "config.json": b'{"architectures": ["XLMRobertaModel"]}',
        "1_Pooling/config.json": b'{"pooling_mode_cls_token": true}',
        "pytorch_model.bin": os.urandom(256 * 1024),
    }
    for rel, data in files.items():
        (target / rel).write_bytes(data)
    manifest = {
        "version": "test",
        "models": [
            {
                "id": "bge-m3",
                "format": "hf-files",
                "targetSubdir": EMBED_SUBDIR,
                "files": [{"path": rel, "size": len(d), "sha256": _sha(d)} for rel, d in files.items()],
            },
            {"id": "paddleocr", "deprecated": True, "targetSubdir": "paddleocr/whl", "files": []},
            {
                "id": "unpinned",
                "format": "hf-files",
                "targetSubdir": "unpinned",
                "files": [{"path": "model.safetensors", "size": 3, "sha256": None}],
            },
        ],
    }
    manifest_path = tmp_path / "models.json"
    manifest_path.write_text(json.dumps(manifest))
    monkeypatch.setenv("DUNNELENS_MODELS_MANIFEST", str(manifest_path))
    monkeypatch.setenv("DUNNELENS_MODEL_DIR", str(models))
    monkeypatch.delenv("DUNNELENS_INTEGRITY_CACHE", raising=False)
    integrity.reset_caches()
    yield {"models": models, "target": target, "files": files, "manifest_path": manifest_path, "manifest": manifest}
    integrity.reset_caches()


def _count_hashes(monkeypatch):
    calls = []
    real = integrity._hash_file

    def counting(path):
        calls.append(path)
        return real(path)

    monkeypatch.setattr(integrity, "_hash_file", counting)
    return calls


def test_module_imports_without_torch():
    # security.integrity imports torch lazily (only inside safe_torch_load).
    with open(integrity.__file__, encoding="utf-8") as f:
        src = f.read()
    assert "\nimport torch" not in src
    assert callable(integrity.verify_model_dir)


def test_repo_manifest_pins_every_loader_file(monkeypatch):
    monkeypatch.setenv("DUNNELENS_MODELS_MANIFEST", REPO_MANIFEST)
    integrity.reset_caches()
    try:
        with open(REPO_MANIFEST, encoding="utf-8") as f:
            data = json.load(f)
        by_id = {m["id"]: m for m in data["models"]}
        for mid in ("bge-m3", "bge-reranker", "kokoro"):
            m = by_id[mid]
            assert re.fullmatch(r"[0-9a-f]{40}", m["revision"])
            for f in m["files"]:
                assert re.fullmatch(r"[0-9a-f]{64}", f["sha256"])
                assert f["url"].startswith(f"https://huggingface.co/{m['repo']}/resolve/{m['revision']}/")
        assert by_id["paddleocr"]["deprecated"] is True
        # Every pin is reachable through the path-based lookup the loaders will use.
        spec = integrity.lookup_model_file(f"/x/models/{REAL_EMBED_SUBDIR}/pytorch_model.bin")
        assert spec is not None and spec.sha256 == "b5e0ce3470abf5ef3831aa1bd5553b486803e83251590ab7ff35a117cf6aad38"
        rer = integrity.lookup_model_dir("/x/models/sentence_transformers/models--BAAI--bge-reranker-v2-m3")
        assert {s.rel_path for s in rer} >= {"model.safetensors", "config.json", "tokenizer.json"}
        kok = integrity.lookup_model_dir("/x/models/kokoro")
        assert {s.rel_path for s in kok} >= {"kokoro-v1_0.pth", "config.json", "voices/af_heart.pt"}
        # Legacy checksums.json agrees with models.json (no conflicts).
        assert not any(s.conflict for s in integrity._load_specs().values())
    finally:
        integrity.reset_caches()


def test_verify_model_dir_ok(env):
    verified = integrity.verify_model_dir(str(env["target"]))
    assert len(verified) == 3


def test_tampered_file_fails_closed(env):
    p = env["target"] / "pytorch_model.bin"
    data = bytearray(p.read_bytes())
    data[100] ^= 0xFF
    p.write_bytes(bytes(data))
    with pytest.raises(ModelIntegrityError, match="Cryptographic integrity verification failed"):
        integrity.verify_model_file(str(p))
    with pytest.raises(ModelIntegrityError):
        integrity.verify_model_dir(str(env["target"]))


def test_truncated_file_fails_on_size(env):
    p = env["target"] / "config.json"
    p.write_bytes(b"{}")
    with pytest.raises(ModelIntegrityError, match="size mismatch"):
        integrity.verify_model_file(str(p))


def test_missing_file_fails(env):
    (env["target"] / "1_Pooling" / "config.json").unlink()
    with pytest.raises(ModelIntegrityError, match="missing"):
        integrity.verify_model_dir(str(env["target"]))


def test_unregistered_file_and_dir_fail(env, tmp_path):
    stray = tmp_path / "elsewhere" / "model.safetensors"
    stray.parent.mkdir()
    stray.write_bytes(b"x")
    with pytest.raises(ModelIntegrityError, match="unregistered"):
        integrity.verify_model_file(str(stray))
    with pytest.raises(ModelIntegrityError, match="unregistered"):
        integrity.verify_model_dir(str(stray.parent))


def test_unpinned_and_deprecated_entries_authorise_nothing(env):
    d = env["models"] / "unpinned"
    d.mkdir()
    (d / "model.safetensors").write_bytes(b"abc")
    with pytest.raises(ModelIntegrityError, match="unregistered"):
        integrity.verify_model_file(str(d / "model.safetensors"))
    p = env["models"] / "paddleocr" / "whl"
    p.mkdir(parents=True)
    with pytest.raises(ModelIntegrityError, match="unregistered"):
        integrity.verify_model_dir(str(p))


def test_strict_mode_rejects_unexpected_weight(env):
    # transformers would prefer a model.safetensors over the pinned pytorch_model.bin
    (env["target"] / "model.safetensors").write_bytes(b"planted")
    with pytest.raises(ModelIntegrityError, match="Unexpected files"):
        integrity.verify_model_dir(str(env["target"]))
    assert len(integrity.verify_model_dir(str(env["target"]), strict=False)) == 3
    (env["target"] / ".DS_Store").write_bytes(b"")
    (env["target"] / "model.safetensors").unlink()
    assert len(integrity.verify_model_dir(str(env["target"]))) == 3


def test_cache_skips_rehash_and_persists(env, monkeypatch):
    calls = _count_hashes(monkeypatch)
    integrity.verify_model_dir(str(env["target"]))
    assert len(calls) == 3
    integrity.verify_model_dir(str(env["target"]))
    assert len(calls) == 3, "unchanged files must not be re-hashed"
    cache_file = env["models"] / integrity.CACHE_FILENAME
    assert cache_file.is_file()
    # New process (in-memory cache dropped) reuses the on-disk cache.
    integrity.reset_caches()
    calls.clear()
    integrity.verify_model_dir(str(env["target"]))
    assert calls == []


def test_cache_detects_same_size_rewrite_with_restored_mtime(env, monkeypatch):
    p = env["target"] / "pytorch_model.bin"
    integrity.verify_model_file(str(p))
    st = os.stat(p)
    data = bytearray(p.read_bytes())
    data[0] ^= 0x01
    p.write_bytes(bytes(data))
    os.utime(p, ns=(st.st_atime_ns, st.st_mtime_ns))  # attacker restores mtime
    with pytest.raises(ModelIntegrityError, match="Cryptographic integrity verification failed"):
        integrity.verify_model_file(str(p))


def test_cache_entry_bound_to_expected_hash(env, monkeypatch):
    p = env["target"] / "config.json"
    integrity.verify_model_file(str(p))
    # Pin changes (e.g. app update) -> cached "ok" must not be reused.
    manifest = env["manifest"]
    for f in manifest["models"][0]["files"]:
        if f["path"] == "config.json":
            f["sha256"] = "0" * 64
    env["manifest_path"].write_text(json.dumps(manifest))
    integrity._CACHED_SPECS = None
    with pytest.raises(ModelIntegrityError, match="Cryptographic integrity verification failed"):
        integrity.verify_model_file(str(p))


def test_cache_can_be_disabled(env, monkeypatch):
    monkeypatch.setenv("DUNNELENS_INTEGRITY_CACHE", "0")
    calls = _count_hashes(monkeypatch)
    integrity.verify_model_dir(str(env["target"]))
    integrity.verify_model_dir(str(env["target"]))
    assert len(calls) == 6
    assert not (env["models"] / integrity.CACHE_FILENAME).exists()


def test_conflicting_pins_fail_closed(env, monkeypatch, tmp_path):
    legacy = {
        "repositories": {
            "test/fixture": {"files": {"pytorch_model.bin": {"sha256": "1" * 64, "size": 256 * 1024}}},
        }
    }
    legacy_path = tmp_path / "checksums.json"
    legacy_path.write_text(json.dumps(legacy))
    monkeypatch.setattr(integrity, "get_manifest_path", lambda: str(legacy_path))
    monkeypatch.setitem(integrity._LEGACY_REPO_TARGETS, "test/fixture", EMBED_SUBDIR)
    integrity.reset_caches()
    with pytest.raises(ModelIntegrityError, match="Conflicting pinned hashes"):
        integrity.verify_model_file(str(env["target"] / "pytorch_model.bin"))
    with pytest.raises(ModelIntegrityError, match="Conflicting"):
        integrity.load_verified_checkpoint_stream(str(env["target"] / "pytorch_model.bin"))


def test_missing_explicit_manifest_fails(monkeypatch, tmp_path):
    monkeypatch.setenv("DUNNELENS_MODELS_MANIFEST", str(tmp_path / "nope.json"))
    integrity.reset_caches()
    try:
        with pytest.raises(ModelIntegrityError, match="missing file"):
            integrity.lookup_model_file(str(tmp_path / "x"))
    finally:
        integrity.reset_caches()


def test_in_memory_stream_uses_path_pins(env):
    p = env["target"] / "pytorch_model.bin"
    buf = integrity.load_verified_checkpoint_stream(str(p))
    assert buf.getvalue() == env["files"]["pytorch_model.bin"]


def test_legacy_basename_lookup_still_works(monkeypatch):
    monkeypatch.delenv("DUNNELENS_MODELS_MANIFEST", raising=False)
    integrity.reset_caches()
    try:
        m = integrity.lookup_checkpoint_metadata("kokoro-v1_0.pth")
        assert m is not None
        assert m["sha256"] == "496dba118d1a58f5f3db2efc88dbdc216e0483fc89fe6e47ee1f2c53f18ad1e4"
    finally:
        integrity.reset_caches()
