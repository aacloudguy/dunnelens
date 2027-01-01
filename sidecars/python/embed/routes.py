import os
import sys
import threading
import time
from typing import Annotated

from fastapi import APIRouter, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from common import (
    DeviceBusy,
    device_busy_response,
    engine,
    inference_guard,
    materialize_weights,
    model_dir,
    pick_device,
    use_fp16,
)
from lifecycle import ModelState, lifecycle_manager
from security.integrity import verify_model_dir

# Defaults tuned for 4GB laptop GPUs (RTX 3050):
#   - max_seq_length 2048: prevents quadratic attention blowup
#     on un-split inputs while remaining sufficient for typical
#     chunk sizes
#   - batch_size 4: caps peak activation memory below ~1.4GB VRAM
# Override via env vars on systems with more VRAM.
EMBED_MAX_SEQ_LENGTH = int(os.environ.get("EMBED_MAX_SEQ_LENGTH", "2048"))
EMBED_GPU_BATCH_SIZE = int(os.environ.get("EMBED_GPU_BATCH_SIZE", "4"))

router = APIRouter(prefix="", tags=["embed"])

_embedder = None


def get_embed_model_path() -> str:
    return os.path.join(model_dir(), "sentence_transformers", "models--BAAI--bge-m3")


def get_onnx_embed_model_path() -> str:
    """BAAI's own ONNX export of the same pinned bge-m3 commit (its ``onnx/`` folder)."""
    return os.path.join(model_dir(), "onnx", "models--BAAI--bge-m3")


def is_embed_installed() -> bool:
    if engine() == "onnx":
        onnx_dir = os.path.join(get_onnx_embed_model_path(), "onnx")
        return all(os.path.exists(os.path.join(onnx_dir, f)) for f in ("model.onnx", "model.onnx_data", "tokenizer.json"))
    local_path = get_embed_model_path()
    has_weights = os.path.exists(os.path.join(local_path, "model.safetensors")) or os.path.exists(
        os.path.join(local_path, "pytorch_model.bin")
    )
    if (
        os.path.exists(local_path)
        and has_weights
        and os.path.exists(os.path.join(local_path, "config.json"))
    ):
        return True
    hf_hub = os.path.join(model_dir(), "huggingface", "hub", "models--BAAI--bge-m3")
    return os.path.exists(hf_hub)


def _load_embedder():
    global _embedder
    if _embedder is not None:
        return _embedder
    if engine() == "onnx":
        _embedder = _load_onnx_embedder()
        return _embedder
    from common import warm_torch_libraries
    warm_torch_libraries()
    import torch

    from textmodels import DenseEncoder
    device = pick_device()
    fp16 = use_fp16(device, "embed")
    dtype = torch.float16 if fp16 else None
    print(f"[Embed Warmup] Loading BGE-M3 (device={device}, fp16={fp16})...")
    t0 = time.time()
    try:
        local_path = get_embed_model_path()
        # Load only the pinned, hash-verified local copy; never a cache or hub fallback.
        verify_model_dir(local_path)
        # Read the weights on the CPU without the device lock (a cold read from
        # an external disk can take minutes), then move them under the lock.
        model = DenseEncoder(local_path, torch_dtype=dtype, max_seq_length=EMBED_MAX_SEQ_LENGTH)
        if device != "cpu":
            materialize_weights(model.model)
            with inference_guard():
                model.to(device)
        model.max_seq_length = EMBED_MAX_SEQ_LENGTH
        _embedder = model
        print(f"[Embed Warmup] BGE-M3 ready on {device} in {round(time.time() - t0, 2)}s (max_seq_length={EMBED_MAX_SEQ_LENGTH})")
        return model
    except Exception as e:
        print(f"[Embed Error] Model warmup failed: {e}", file=sys.stderr)
        raise


def _load_onnx_embedder():
    """BGE-M3 on ONNX Runtime (CPU, fp32): Intel Macs, or DUNNELENS_ENGINE=onnx."""
    from onnxmodels import OnnxDenseEncoder

    print("[Embed Warmup] Loading BGE-M3 (engine=onnx, device=cpu, fp32)...")
    t0 = time.time()
    try:
        root = get_onnx_embed_model_path()
        # Load only the pinned, hash-verified local copy; never a cache or hub fallback.
        verify_model_dir(root)
        model = OnnxDenseEncoder(os.path.join(root, "onnx"), max_seq_length=EMBED_MAX_SEQ_LENGTH)
        print(f"[Embed Warmup] BGE-M3 ready on onnx/cpu in {round(time.time() - t0, 2)}s (max_seq_length={EMBED_MAX_SEQ_LENGTH})")
        return model
    except Exception as e:
        print(f"[Embed Error] Model warmup failed: {e}", file=sys.stderr)
        raise


def _unload_embedder(model=None):
    global _embedder
    print("[Embed] Unloading BGE-M3...")
    _embedder = None
    del model


lifecycle_manager.register(
    name="embed",
    loader=_load_embedder,
    unloader=_unload_embedder,
    idle_ttl_sec=int(os.environ.get("SIDECAR_EMBED_IDLE_SEC", "900"))
)


def start_embed_warmup():
    """Starts background warmup of BGE-M3 via lifecycle manager."""
    threading.Thread(target=lambda: lifecycle_manager.warm("embed"), daemon=True).start()


# Input caps. The backend (backend/services/ai/embedClient.js) sends batches of
# EMBED_BATCH_SIZE (default 16) semantic chunks, each capped at
# MAX_CHUNK_CHARS = 8000 (backend/services/semantic/semanticChunker.js).
# EMBED_MAX_TEXTS keeps the existing explicit 413 at 32 texts; the per-text cap
# leaves ~6x headroom (the model truncates at EMBED_MAX_SEQ_LENGTH tokens anyway).
EMBED_MAX_TEXTS = 32
EMBED_MAX_TEXT_CHARS = 50_000


class EmbedBatchRequest(BaseModel):
    texts: list[Annotated[str, Field(max_length=EMBED_MAX_TEXT_CHARS)]]
    # Optional queue budget for the device lock (see common.inference_guard).
    max_wait_ms: int | None = Field(default=None, ge=0, le=3_600_000)


@router.post("/v1/embed/batch")
def embed_batch(req: EmbedBatchRequest):
    if req.texts is None or len(req.texts) == 0:
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content={
                "status": "error",
                "code": "EMPTY_TEXTS",
                "message": "No texts provided"
            }
        )

    if len(req.texts) > EMBED_MAX_TEXTS:
        return JSONResponse(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            content={
                "status": "error",
                "code": "EMBED_BATCH_TOO_LARGE",
                "message": f"Batch size {len(req.texts)} exceeds server limit {EMBED_MAX_TEXTS}",
            }
        )

    is_loaded = (_embedder is not None) or (lifecycle_manager.get_state("embed") == ModelState.LOADED.value)
    if not is_loaded and not is_embed_installed():
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={
                "status": "error",
                "code": "MODELS_NOT_INSTALLED",
                "message": "Model 'bge-m3' is not installed. Please download required models via the Resource Manager.",
                "model": "embed"
            }
        )

    if _embedder is None and lifecycle_manager.get_state("embed") == ModelState.LOADING.value:
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={
                "status": "error",
                "code": "EMBED_MODEL_WARMING",
                "message": "BGE-M3 is loading"
            }
        )

    try:
        with lifecycle_manager.acquire("embed") as embedder:
            active_embedder = embedder or _embedder
            if active_embedder is None:
                raise RuntimeError("BGE-M3 model instance is not available")
            t0 = time.time()
            with inference_guard(req.max_wait_ms):
                vectors = active_embedder.encode(req.texts, batch_size=EMBED_GPU_BATCH_SIZE, normalize_embeddings=True)
            if hasattr(vectors, "tolist"):
                embeddings = vectors.tolist()
            elif isinstance(vectors, list):
                embeddings = [v.tolist() if hasattr(v, "tolist") else v for v in vectors]
            else:
                embeddings = list(vectors)
            dur_ms = round((time.time() - t0) * 1000, 1)
            print(f"[Routing: Embed] Encoded {len(req.texts)} texts in {dur_ms}ms")

            return {
                "status": "success",
                "embeddings": embeddings,
                "model": "bge-m3-python-fp32",
                "dims": 1024
            }
    except DeviceBusy as err:
        return device_busy_response(err)
    except Exception as err:
        print(f"[Embed Error] Processing failed: {err}", file=sys.stderr)
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={
                "status": "error",
                "code": "EMBED_PROCESSING_FAILED",
                "message": f"Embedding computation failed: {err!s}"
            }
        )

