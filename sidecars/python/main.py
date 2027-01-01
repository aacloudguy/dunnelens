import os
import sys

# Ensure module directory is in sys.path (supports both dev and PyInstaller frozen mode)
if getattr(sys, 'frozen', False):
    bundle_dir = getattr(sys, '_MEIPASS', os.path.dirname(sys.executable))
else:
    bundle_dir = os.path.dirname(os.path.abspath(__file__))

if bundle_dir not in sys.path:
    sys.path.insert(0, bundle_dir)

# Model cache directory isolation (S12a): models live under the app data dir
# (passed by the Tauri shell as DUNNELENS_MODEL_DIR), never the install dir.
from common import model_dir as _resolve_model_dir

model_dir = _resolve_model_dir()
os.makedirs(model_dir, exist_ok=True)
os.environ["DUNNELENS_MODEL_DIR"] = model_dir
os.environ.setdefault("HF_HOME", os.path.join(model_dir, "huggingface"))
os.environ.setdefault("SENTENCE_TRANSFORMERS_HOME", os.path.join(model_dir, "sentence_transformers"))
os.environ.setdefault("DUNNELENS_KOKORO_DIR", os.path.join(model_dir, "kokoro"))
# Forced (not setdefault): models must never be fetched from the network at
# runtime, even if the parent environment says otherwise.
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["HF_HUB_OFFLINE"] = "1"
# Apple Metal: let ops MPS lacks (some of Kokoro's) fall back to CPU instead of raising.
if sys.platform == "darwin":
    os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

os.environ.setdefault('PYTORCH_CUDA_ALLOC_CONF', 'expandable_segments:True')

import threading
from contextlib import asynccontextmanager

from common import setup_system_io
from security.auth import TOKEN_ENV, SidecarGuardMiddleware
from security.redact import install_log_redaction

setup_system_io()

import uvicorn
from fastapi import FastAPI, status
from fastapi.responses import JSONResponse

from embed.routes import is_embed_installed
from embed.routes import router as embed_router
from export_pdf.routes import router as export_pdf_router
from lifecycle import lifecycle_manager
from nlp.routes import router as nlp_router
from ocr.routes import is_ocr_ready
from ocr.routes import router as ocr_router

# F32.1: parse_router mounts /v1/parse (docx, rtf, and structure detection)
from parse.routes import router as parse_router

# F31: math_router mounts /v1/math
from pdfmath_sidecar.extract import router as math_router
from tts.routes import router as tts_router

# How long an idle connection from the backend is kept. uvicorn's default (5 s) is about when
# Node drops idle connections too, so a busy backend could send a request down one that had
# just been closed and get ECONNRESET ("Making a PDF needs the DunneLens helper process").
KEEP_ALIVE_S = 75


@asynccontextmanager
async def lifespan(_app):
    # Every model loads on first need, BGE-M3 included. Warming it at boot cost
    # about 2 GB of memory and a multi-second disk read on every launch, even
    # when the user only opens the app to read. Imports already warm it ahead of
    # indexing (bookService), and the embed client waits for a warming model, so
    # a first search is slower, not broken. DUNNELENS_WARM_EMBED_AT_BOOT=1
    # restores the old behaviour.
    if os.environ.get("DUNNELENS_WARM_EMBED_AT_BOOT") == "1" and is_embed_installed():
        threading.Thread(target=lambda: lifecycle_manager.warm('embed'), daemon=True).start()
    # F43 Phase 3: Start background daemon eviction tick
    lifecycle_manager.start_daemon()
    try:
        yield
    finally:
        # F43 Phase 3: Stop background daemon eviction tick
        lifecycle_manager.stop_daemon()


app = FastAPI(title="DunneLens Python Sidecar", version="1.0.0", lifespan=lifespan)

# Host allowlist + per-launch bearer token + body size caps (see security/auth.py).
# The token comes from the Tauri shell; empty/unset disables only the token check.
app.add_middleware(SidecarGuardMiddleware, token=os.environ.get(TOKEN_ENV, ""), read_env=False)

app.include_router(ocr_router)
app.include_router(nlp_router)
app.include_router(embed_router)
app.include_router(parse_router)
app.include_router(math_router)
app.include_router(tts_router)
app.include_router(export_pdf_router)


@app.get("/v1/health")
def health_check():
    return {
        "status": "ok",
        "service": "python-sidecar",
        "version": "1.0.0",
        "ready": is_ocr_ready()
    }

@app.get("/v1/lifecycle/status")
async def lifecycle_status(model: str | None = None):
    full = lifecycle_manager.status()
    if model:
        model_info = full.get("models", {}).get(model, {})
        return {
            "model": model,
            "state": model_info.get("state"),
            "in_flight": model_info.get("in_flight", 0),
            "idle_seconds": model_info.get("idle_seconds"),
        }
    return full

@app.post("/v1/lifecycle/warm")
def lifecycle_warm(model: str):
    if not lifecycle_manager.is_registered(model):
        return JSONResponse(
            status_code=status.HTTP_404_NOT_FOUND,
            content={"error": "unknown_model", "model": model}
        )
    prev_state = lifecycle_manager.get_state(model)
    ok = lifecycle_manager.warm(model)
    curr_state = lifecycle_manager.get_state(model)
    return {"ok": ok, "previous_state": prev_state, "current_state": curr_state}

@app.post("/v1/lifecycle/unload")
def lifecycle_unload(model: str):
    if not lifecycle_manager.is_registered(model):
        return JSONResponse(
            status_code=status.HTTP_404_NOT_FOUND,
            content={"error": "unknown_model", "model": model}
        )
    if lifecycle_manager.is_busy(model):
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={
                "error": "model_busy",
                "model": model,
                "in_flight": lifecycle_manager.get_in_flight(model)
            }
        )
    prev_state = lifecycle_manager.get_state(model)
    ok = lifecycle_manager.unload(model)
    curr_state = lifecycle_manager.get_state(model)
    if not ok and curr_state != "UNLOADED":
        # Still in memory (a load or a request began meanwhile): not a success, so the
        # caller tries again later instead of counting the memory as free.
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={"error": "model_busy", "model": model, "current_state": curr_state},
        )
    return {"ok": ok, "previous_state": prev_state, "current_state": curr_state}

if __name__ == "__main__":
    import argparse
    import multiprocessing
    import socket

    # Frozen (PyInstaller) builds: helper processes such as multiprocessing's
    # resource tracker (started by torch) re-run this executable with
    # interpreter flags (`-B -S -I -c ...`). freeze_support() must run before
    # argparse so they execute their payload instead of failing on the flags.
    multiprocessing.freeze_support()

    parser = argparse.ArgumentParser(description="DunneLens Python Sidecar")
    parser.add_argument("--port", type=int, default=8765, help="Port to listen on (0 for ephemeral)")
    args = parser.parse_args()
    install_log_redaction()

    from parent_watchdog import start_parent_watchdog

    start_parent_watchdog()

    if args.port == 0:
        # Zero-TOCTOU socket allocation: bind, listen, and hand live socket directly to Uvicorn
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.bind(("127.0.0.1", 0))
        sock.listen(5)
        actual_port = sock.getsockname()[1]

        # Emit deterministic handshake line
        print(f"__DUNNELENS_BOOT__ python-sidecar port={actual_port}", flush=True)

        cfg = uvicorn.Config(
            app, host="127.0.0.1", log_level="info", timeout_keep_alive=KEEP_ALIVE_S
        )
        srv = uvicorn.Server(cfg)
        srv.run(sockets=[sock])
    else:
        print(f"__DUNNELENS_BOOT__ python-sidecar port={args.port}", flush=True)
        uvicorn.run(app, host="127.0.0.1", port=args.port, timeout_keep_alive=KEEP_ALIVE_S)