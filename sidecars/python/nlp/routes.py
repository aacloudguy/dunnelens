import sys
import threading
import time
from typing import Annotated, Any

import pysbd
from fastapi import APIRouter, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from .sanitize import sanitize_deep

router = APIRouter(prefix="", tags=["nlp"])

import os

from common import (
    DeviceBusy,
    device_busy_response,
    engine,
    idle_ttl_sec,
    inference_guard,
    materialize_weights,
    model_dir,
    pick_device,
    use_fp16,
)
from lifecycle import ModelState, lifecycle_manager
from security.integrity import verify_model_dir


def get_reranker_model_path() -> str:
    return os.path.join(model_dir(), "sentence_transformers", "models--BAAI--bge-reranker-v2-m3")


def get_onnx_reranker_model_path() -> str:
    """onnx-community's fp32 export of bge-reranker-v2-m3 (tokenizer + ``onnx/model.onnx``)."""
    return os.path.join(model_dir(), "onnx", "models--onnx-community--bge-reranker-v2-m3-ONNX")


def is_reranker_installed() -> bool:
    if engine() == "onnx":
        root = get_onnx_reranker_model_path()
        return all(os.path.exists(os.path.join(root, f)) for f in ("tokenizer.json", "onnx/model.onnx", "onnx/model.onnx_data"))
    local_path = get_reranker_model_path()
    if (
        os.path.exists(local_path)
        and os.path.exists(os.path.join(local_path, "model.safetensors"))
        and os.path.exists(os.path.join(local_path, "config.json"))
    ):
        return True
    hf_hub = os.path.join(model_dir(), "huggingface", "hub", "models--BAAI--bge-reranker-v2-m3")
    return os.path.exists(hf_hub)


def _load_onnx_reranker():
    """Reranker on ONNX Runtime (CPU, fp32: the int8 export failed the precision
    check, see docs/INTEL_MAC.md): Intel Macs, or DUNNELENS_ENGINE=onnx."""
    from onnxmodels import OnnxPairScorer

    print("[Warmup] Reranker using ONNX Runtime (CPU, fp32)")
    root = get_onnx_reranker_model_path()
    # Load only the pinned, hash-verified local copy; never a cache or hub fallback.
    verify_model_dir(root)
    model = OnnxPairScorer(root)
    # First run allocates ONNX Runtime's memory arena; do it here, not in a request.
    with inference_guard():
        _ = model.predict([("warmup query", "warmup passage")])
    print("[Warmup] BGE reranker ready on onnx/cpu (warmup inference complete)")
    return model


def _load_reranker():
    if engine() == "onnx":
        try:
            return _load_onnx_reranker()
        except Exception as e:
            print(f"[NLP Error] Reranker warmup failed: {e}", file=sys.stderr)
            raise
    print("[Warmup] Starting BGE reranker (bge-reranker-v2-m3) background warm-up...")
    try:
        from common import warm_torch_libraries
        warm_torch_libraries()
        import torch

        from textmodels import PairScorer

        # 5.8.0i: prefer GPU when available. Cross-encoder on CPU is 20-50x
        # slower than GPU. Auto-detect so the same sidecar works on both.
        device = pick_device()
        if device == "cuda":
            print(f"[Warmup] Reranker using GPU: {torch.cuda.get_device_name(0)}")
        elif device == "mps":
            print("[Warmup] Reranker using Apple Metal (MPS)")
        else:
            print("[Warmup] Reranker using CPU (no GPU detected — expect slower inference)")

        local_path = get_reranker_model_path()
        # Load only the pinned, hash-verified local copy; never a cache or hub fallback.
        verify_model_dir(local_path)
        # Read the weights on the CPU without the device lock (a cold read from
        # an external disk can take minutes), then move them under the lock.
        fp16 = use_fp16(device, "reranker")
        dtype = torch.float16 if fp16 else None
        print(f"[Warmup] Reranker precision: {'fp16' if fp16 else 'fp32'}")
        model = PairScorer(local_path, torch_dtype=dtype)
        if device != "cpu":
            materialize_weights(model.model)
            with inference_guard():
                model.to(device)

        # 5.8.0i: run a dummy scoring pass to trigger JIT/kernel compilation
        # and lazy memory allocation. Without this, the FIRST real call is
        # slow on both CPU and GPU (cuda kernel JIT, memory arena setup).
        with inference_guard():
            _ = model.predict([("warmup query", "warmup passage")])

        print(f"[Warmup] BGE reranker ready on {device} (warmup inference complete)")
        return model
    except Exception as e:
        print(f"[NLP Error] Reranker warmup failed: {e}", file=sys.stderr)
        raise


def _unload_reranker(model=None):
    print("[NLP] Unloading BGE reranker...")
    del model


lifecycle_manager.register(
    name="reranker",
    loader=_load_reranker,
    unloader=_unload_reranker,
    idle_ttl_sec=idle_ttl_sec("SIDECAR_RERANKER_IDLE_SEC", 600, 120)
)


def start_reranker_warmup():
    """Starts background warmup of BGE reranker via lifecycle manager."""
    threading.Thread(target=lambda: lifecycle_manager.warm("reranker"), daemon=True).start()


# Rerank input caps. The backend (backend/services/ai/nlpClient.js) sends at most
# 75 candidates per /rerank-batch call and 20 batches x 5 candidates per
# /rerank-batch-multi call; candidate texts are semantic chunks capped at
# MAX_CHUNK_CHARS = 8000 (backend/services/semantic/semanticChunker.js) and
# queries are single synthesized paragraphs. The caps below leave >=3x headroom
# while bounding cross-encoder work (pairs) and memory per request.
RERANK_MAX_CANDIDATES = 256          # candidates per query
RERANK_MAX_BATCHES = 100             # batches per /rerank-batch-multi call
RERANK_MAX_TOTAL_PAIRS = 2000        # sum of candidates over all batches
RERANK_MAX_TEXT_CHARS = 50_000       # per candidate text and per query
RERANK_MAX_ID_CHARS = 512

RerankText = Annotated[str, Field(max_length=RERANK_MAX_TEXT_CHARS)]
RerankId = Annotated[str, Field(max_length=RERANK_MAX_ID_CHARS)]


class RerankCandidate(BaseModel):
    id: RerankId
    text: RerankText

class RerankRequest(BaseModel):
    query: RerankText
    candidates: list[RerankCandidate] = Field(max_length=RERANK_MAX_CANDIDATES)
    # Optional queue budget for the device lock (see common.inference_guard).
    max_wait_ms: int | None = Field(default=None, ge=0, le=3_600_000)

class RerankBatchRequest(BaseModel):
    query: RerankText
    candidates: list[RerankCandidate] = Field(default_factory=list, max_length=RERANK_MAX_CANDIDATES)
    top_k: int | None = None
    # Optional queue budget for the device lock (see common.inference_guard).
    max_wait_ms: int | None = Field(default=None, ge=0, le=3_600_000)

class RerankMultiBatchItem(BaseModel):
    id: RerankId
    query: RerankText
    candidates: list[RerankCandidate] = Field(default_factory=list, max_length=RERANK_MAX_CANDIDATES)

class RerankMultiBatchRequest(BaseModel):
    batches: list[RerankMultiBatchItem] = Field(default_factory=list, max_length=RERANK_MAX_BATCHES)
    # Optional queue budget for the device lock (see common.inference_guard).
    max_wait_ms: int | None = Field(default=None, ge=0, le=3_600_000)


def _remaining_ms(deadline: float | None) -> float | None:
    """Milliseconds left before ``deadline`` (None = wait without limit)."""
    if deadline is None:
        return None
    # At least 1 ms: 0 would mean "no limit" to inference_guard.
    return max(1.0, (deadline - time.monotonic()) * 1000.0)


def rerank_total_pairs_error(batches: list[RerankMultiBatchItem]) -> JSONResponse | None:
    """413 response when a multi-batch request exceeds RERANK_MAX_TOTAL_PAIRS, else None."""
    total = sum(len(b.candidates) for b in batches)
    if total <= RERANK_MAX_TOTAL_PAIRS:
        return None
    return JSONResponse(
        status_code=status.HTTP_413_CONTENT_TOO_LARGE,
        content={
            "status": "error",
            "code": "RERANK_BATCH_TOO_LARGE",
            "message": f"Total candidates {total} exceeds server limit {RERANK_MAX_TOTAL_PAIRS}",
        },
    )


class SplitRequest(BaseModel):
    text: str
    language: str = "en"
    clean: bool = False

class ChunkBlock(BaseModel):
    id: str | None = None
    text: str

class ChunkRequest(BaseModel):
    blocks: list[ChunkBlock]
    target_tokens: int = 1500
    overlap_tokens: int = 150

@router.post("/v1/nlp/split")
def nlp_split(req: SplitRequest):
    """
    Splits input text into sentence spans with exact start/end character offsets using pysbd.
    Returns: { "sentences": [{ "text": str, "start": int, "end": int }], "model": "pysbd-0.3.4" }
    """
    try:
        segmenter = pysbd.Segmenter(language=req.language, clean=req.clean, char_span=True)
        spans = segmenter.segment(req.text)
        sentences_out = []
        for s in spans:
            if hasattr(s, "sent") and hasattr(s, "start") and hasattr(s, "end"):
                sentences_out.append({
                    "text": s.sent,
                    "start": s.start,
                    "end": s.end
                })
            elif isinstance(s, dict):
                sentences_out.append({
                    "text": s.get("sent", s.get("text", "")),
                    "start": s.get("start", 0),
                    "end": s.get("end", len(s.get("sent", "")))
                })
            else:
                sent_str = str(s)
                start_idx = req.text.find(sent_str)
                end_idx = start_idx + len(sent_str) if start_idx != -1 else len(sent_str)
                sentences_out.append({
                    "text": sent_str,
                    "start": max(0, start_idx),
                    "end": max(0, end_idx)
                })
        result = {
            "sentences": sentences_out,
            "model": "pysbd-0.3.4"
        }
        return sanitize_deep(result)
    except Exception as err:
        print(f"[NLP Error] Split failed: {err}", file=sys.stderr)
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={
                "status": "error",
                "code": "NLP_PROCESSING_FAILED",
                "message": f"Sentence split failed: {err!s}"
            }
        )

@router.post("/v1/nlp/chunk")
def nlp_chunk(req: ChunkRequest):
    """
    Chunks blocks into token-bounded chunks respecting target_tokens and overlap_tokens.
    Returns: { "chunks": [{ "id": str, "text": str, "tokenCount": int, "startBlockId": str, "endBlockId": str }], "model": "pysbd-0.3.4" }
    """
    try:
        chunks_out = []
        current_chunk_blocks: list[ChunkBlock] = []
        current_tokens = 0
        chunk_idx = 0

        for b in req.blocks:
            b_text = b.text.strip()
            if not b_text:
                continue
            token_count = max(1, len(b_text.split()))

            if current_chunk_blocks and (current_tokens + token_count > req.target_tokens):
                combined_text = " ".join([cb.text.strip() for cb in current_chunk_blocks])
                chunks_out.append({
                    "id": f"chk-v2-{chunk_idx}",
                    "text": combined_text,
                    "tokenCount": current_tokens,
                    "startBlockId": current_chunk_blocks[0].id or "",
                    "endBlockId": current_chunk_blocks[-1].id or ""
                })
                chunk_idx += 1
                current_chunk_blocks = [b]
                current_tokens = token_count
            else:
                current_chunk_blocks.append(b)
                current_tokens += token_count

        if current_chunk_blocks:
            combined_text = " ".join([cb.text.strip() for cb in current_chunk_blocks])
            chunks_out.append({
                "id": f"chk-v2-{chunk_idx}",
                "text": combined_text,
                "tokenCount": current_tokens,
                "startBlockId": current_chunk_blocks[0].id or "",
                "endBlockId": current_chunk_blocks[-1].id or ""
            })

        result = {
            "chunks": chunks_out,
            "model": "pysbd-0.3.4"
        }
        return sanitize_deep(result)
    except Exception as err:
        print(f"[NLP Error] Chunking failed: {err}", file=sys.stderr)
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={
                "status": "error",
                "code": "NLP_PROCESSING_FAILED",
                "message": f"Chunking failed: {err!s}"
            }
        )

import math
import re

# "Chapter 3" / "PART 2" headings. Compiled with re.IGNORECASE: the previous
# pattern put an inline (?i) after "^", which raises re.error on Python 3.11+.
_CHAPTER_BREAK_RE = re.compile(r'^(?:chapter|part)\s+\d+', re.IGNORECASE)


def is_chapter_break_title(title: str) -> bool:
    return bool(_CHAPTER_BREAK_RE.match(title))

class SliceRequest(BaseModel):
    sections: list[dict]

@router.post("/v1/nlp/slice")
def nlp_slice(req: SliceRequest):
    """
    Slices candidate sections into evenly distributed source units of ~1,500-2,500 words.

    Product vision: source processing unit = 1,500-2,500 words. Lens Chapter output
    target = 250-360 words, giving ~7:1 compression.

    History: Phase 5.7.2 Session 2b (2026-10-01) introduced a dynamic chapter budget
    for sources >=5000 words but mis-set the target to 8,500 words with a hard cap of
    8 units, producing 8,500-word source units and thus 4-6:1 effective ratios.
    5.8.0b/c (2026-10-03) corrects this to a unified 2,000-word target.
    """
    try:
        sections = sanitize_deep(req.sections)
        if not sections:
            return {"units": []}

        def get_word_count(sec: dict) -> int:
            wc = sec.get("wordCount")
            if isinstance(wc, (int, float)) and wc > 0:
                return int(wc)
            text = sec.get("content") or sec.get("textContent")
            if text:
                return len([w for w in str(text).strip().split() if w])
            return 250

        # Phase 4.24 Flatten
        flattened_sections = []
        for s_idx, sec in enumerate(sections):
            sec_words = get_word_count(sec)
            if sec_words <= 2500:
                flattened_sections.append(sec)
                continue

            original_section_id = sec.get("sectionId") or sec.get("id") or f"section-{s_idx}"
            text = str(sec.get("content") or sec.get("textContent") or "").strip()

            if not text:
                target_count = math.ceil(sec_words / 2000.0)
                piece_size = math.floor(sec_words / target_count)
                remaining = sec_words
                for p_idx in range(target_count):
                    piece_words = remaining if p_idx == target_count - 1 else piece_size
                    remaining -= piece_words
                    piece = dict(sec)
                    piece["sectionId"] = f"{original_section_id}-p{p_idx}"
                    if "id" in sec:
                        piece["id"] = f"{original_section_id}-p{p_idx}"
                    piece["wordCount"] = piece_words
                    flattened_sections.append(piece)
                continue

            paragraphs = [p.strip() for p in re.split(r'\n\s*\n', text) if p.strip()]
            if not paragraphs:
                paragraphs = [text]

            blocks: list[dict[str, Any]] = []
            for para in paragraphs:
                para_words = len([w for w in para.split() if w])
                if para_words <= 2500:
                    blocks.append({"text": para, "words": para_words})
                else:
                    sentences = [s.strip() for s in re.split(r'(?<=[.!?])\s+', para) if s.strip()]
                    for sentence in sentences:
                        sent_words = len([w for w in sentence.split() if w])
                        if sent_words <= 2500:
                            blocks.append({"text": sentence, "words": sent_words})
                        else:
                            words = [w for w in sentence.split() if w]
                            for w_idx in range(0, len(words), 2000):
                                sub_words = words[w_idx:w_idx+2000]
                                blocks.append({"text": " ".join(sub_words), "words": len(sub_words)})

            current_piece_blocks: list[dict[str, Any]] = []
            current_piece_words = 0
            piece_index = 0

            def emit_piece(blocks_to_emit, words_count, sec=sec, original_section_id=original_section_id):
                nonlocal piece_index
                piece_text = "\n\n".join(b["text"] for b in blocks_to_emit)
                piece = dict(sec)
                piece["sectionId"] = f"{original_section_id}-p{piece_index}"
                if "id" in sec:
                    piece["id"] = f"{original_section_id}-p{piece_index}"
                piece["wordCount"] = words_count
                if "content" in sec:
                    piece["content"] = piece_text
                if "textContent" in sec:
                    piece["textContent"] = piece_text
                if "content" not in sec and "textContent" not in sec:
                    piece["content"] = piece_text
                    piece["textContent"] = piece_text
                flattened_sections.append(piece)
                piece_index += 1

            for block in blocks:
                if current_piece_words > 0 and (current_piece_words + block["words"]) > 2500:
                    emit_piece(current_piece_blocks, current_piece_words)
                    current_piece_blocks = [block]
                    current_piece_words = block["words"]
                else:
                    current_piece_blocks.append(block)
                    current_piece_words += block["words"]

            if current_piece_blocks:
                emit_piece(current_piece_blocks, current_piece_words)

        sections = flattened_sections
        section_words = [get_word_count(s) for s in sections]
        W = sum(section_words)

        if W < 3000 or len(sections) <= 1:
            return {"units": [{"sections": sections, "wordCount": W}]}

        # 5.8.0b/c: product vision targets 1,500-2,500-word source units.
        # Unified target of 2,000 words; upper bound is naturally len(sections).
        target_words_per_unit = 2000
        N = max(1, min(len(sections), round(W / target_words_per_unit)))

        if N <= 1:
            return {"units": [{"sections": sections, "wordCount": W}]}

        S = W / N
        cum_words = [0] * (len(sections) + 1)
        for i in range(len(sections)):
            cum_words[i+1] = cum_words[i] + section_words[i]

        min_unit_words = min(1500, round(S * 0.45))
        splits = [0]

        for i in range(1, N):
            target = i * S
            prev_split = splits[i - 1]

            best_k = prev_split + 1
            best_score = float('inf')

            for k in range(prev_split + 1, len(sections)):
                words_in_unit = cum_words[k] - cum_words[prev_split]
                words_remaining = W - cum_words[k]
                remaining_units = N - i

                if words_in_unit < min_unit_words:
                    continue
                if words_remaining < remaining_units * min_unit_words:
                    break

                word_diff = abs(cum_words[k] - target)
                sec_title = str(sections[k].get("sectionTitle") or sections[k].get("title") or "").strip()
                prev_sec_title = str(sections[k-1].get("sectionTitle") or sections[k-1].get("title") or "").strip()

                priority_bonus = 0.0
                is_chapter_break = is_chapter_break_title(sec_title)
                is_major_section = bool(re.match(r'^\d+\.\d+\b', sec_title)) and not bool(re.match(r'^\d+\.\d+\.\d+', sec_title))
                is_heading_change = sec_title != prev_sec_title

                if is_chapter_break:
                    priority_bonus = S * 0.35
                elif is_major_section:
                    priority_bonus = S * 0.15
                elif is_heading_change:
                    priority_bonus = S * 0.05

                score = word_diff - priority_bonus
                if score < best_score:
                    best_score = score
                    best_k = k

            splits.append(best_k)

        splits.append(len(sections))

        units: list[dict[str, Any]] = []
        for i in range(len(splits) - 1):
            unit_sections = sections[splits[i]:splits[i+1]]
            unit_words = sum(section_words[splits[i]:splits[i+1]])
            units.append({
                "sections": unit_sections,
                "wordCount": unit_words
            })

        if len(units) > 1 and units[-1]["wordCount"] < min_unit_words:
            last = units.pop()
            units[-1]["sections"].extend(last["sections"])
            units[-1]["wordCount"] += last["wordCount"]

        result = {"units": units}
        return sanitize_deep(result)

    except Exception as err:
        print(f"[NLP Error] Slicing failed: {err}", file=sys.stderr)
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={
                "status": "error",
                "code": "NLP_PROCESSING_FAILED",
                "message": f"Slicing failed: {err!s}"
            }
        )

@router.post("/v1/nlp/rerank")
def nlp_rerank(req: RerankRequest):
    candidates = req.candidates
    n = len(candidates) if candidates else 0
    warmed = lifecycle_manager.get_state("reranker") == ModelState.LOADED.value
    print(f"[Routing: NLP] Endpoint: /v1/nlp/rerank | Candidates: {n} | Warmed: {warmed}")

    if not candidates or n == 0:
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content={
                "status": "error",
                "code": "EMPTY_CANDIDATES",
                "message": "No candidates provided"
            }
        )

    if not is_reranker_installed():
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={
                "status": "error",
                "code": "MODELS_NOT_INSTALLED",
                "message": "Model 'bge-reranker-v2-m3' is not installed. Please download required models via the Resource Manager.",
                "model": "reranker"
            }
        )

    if lifecycle_manager.get_state("reranker") == ModelState.LOADING.value:
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={
                "status": "error",
                "code": "RERANKER_WARMING",
                "message": "Reranker is loading"
            }
        )

    try:
        with lifecycle_manager.acquire("reranker") as model:
            if model is None:
                raise RuntimeError("Reranker model instance is not available")
            query = req.query
            pairs = [(query, c.text) for c in candidates]
            with inference_guard(req.max_wait_ms):
                raw_scores = model.predict(pairs)
            if hasattr(raw_scores, "tolist"):
                scores_list = raw_scores.tolist()
            elif isinstance(raw_scores, (list, tuple)):
                scores_list = [float(s) for s in raw_scores]
            else:
                scores_list = [float(raw_scores)]

            scores_out: list[dict[str, Any]] = []
            for i, c in enumerate(candidates):
                score_val = float(scores_list[i]) if i < len(scores_list) else 0.0
                scores_out.append({
                    "id": c.id,
                    "score": score_val
                })

            return {
                "status": "success",
                "scores": scores_out,
                "model": "bge-reranker-v2-m3"
            }
    except DeviceBusy as err:
        return device_busy_response(err)
    except Exception as err:
        print(f"[NLP Error] Reranking failed: {err}", file=sys.stderr)
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={
                "status": "error",
                "code": "RERANKER_FAILED",
                "message": str(err)
            }
        )

@router.post("/v1/nlp/rerank-batch")
def nlp_rerank_batch(req: RerankBatchRequest):
    candidates = req.candidates
    n = len(candidates) if candidates else 0
    warmed = lifecycle_manager.get_state("reranker") == ModelState.LOADED.value
    print(f"[Routing: NLP] Endpoint: /v1/nlp/rerank-batch | Candidates: {n} | Warmed: {warmed}")

    if not candidates or n == 0:
        return {
            "scores": [],
            "warning": None
        }

    if not is_reranker_installed():
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={
                "status": "error",
                "code": "MODELS_NOT_INSTALLED",
                "message": "Model 'bge-reranker-v2-m3' is not installed. Please download required models via the Resource Manager.",
                "model": "reranker"
            }
        )

    if lifecycle_manager.get_state("reranker") == ModelState.LOADING.value:
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={
                "status": "error",
                "code": "RERANKER_WARMING",
                "message": "Reranker is loading"
            }
        )

    try:
        with lifecycle_manager.acquire("reranker") as model:
            if model is None:
                raise RuntimeError("Reranker model instance is not available")
            query = req.query
            pairs = [(query, c.text) for c in candidates]
            # CrossEncoder.predict evaluates all candidate pairs in a batched forward pass
            with inference_guard(req.max_wait_ms):
                raw_scores = model.predict(pairs)
            if hasattr(raw_scores, "tolist"):
                scores_list = raw_scores.tolist()
            elif isinstance(raw_scores, (list, tuple)):
                scores_list = [float(s) for s in raw_scores]
            else:
                scores_list = [float(raw_scores)]

            scores_out: list[dict[str, Any]] = []
            for i, c in enumerate(candidates):
                score_val = float(scores_list[i]) if i < len(scores_list) else 0.0
                scores_out.append({
                    "id": c.id,
                    "score": score_val
                })

            if req.top_k is not None and req.top_k > 0 and req.top_k < len(scores_out):
                scores_out = sorted(scores_out, key=lambda x: x["score"], reverse=True)[:req.top_k]

            return {
                "scores": scores_out,
                "warning": None
            }
    except DeviceBusy as err:
        return device_busy_response(err)
    except Exception as err:
        print(f"[NLP Error] Batch reranking failed: {err}", file=sys.stderr)
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={
                "status": "error",
                "code": "RERANKER_FAILED",
                "message": str(err)
            }
        )

@router.post("/v1/nlp/rerank-batch-multi")
def nlp_rerank_batch_multi(req: RerankMultiBatchRequest):
    batches = req.batches
    n_batches = len(batches) if batches else 0
    total_candidates = sum(len(b.candidates) for b in batches) if batches else 0
    # One wait budget for the whole request, shared across its batches.
    deadline = time.monotonic() + req.max_wait_ms / 1000.0 if req.max_wait_ms else None
    warmed = lifecycle_manager.get_state("reranker") == ModelState.LOADED.value
    print(f"[Routing: NLP] Endpoint: /v1/nlp/rerank-batch-multi | Batches: {n_batches} | Total Candidates: {total_candidates} | Warmed: {warmed}")

    if not batches or n_batches == 0:
        return {
            "results": [],
            "warning": None
        }

    too_large = rerank_total_pairs_error(batches)
    if too_large is not None:
        return too_large

    if not is_reranker_installed():
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={
                "status": "error",
                "code": "MODELS_NOT_INSTALLED",
                "message": "Model 'bge-reranker-v2-m3' is not installed. Please download required models via the Resource Manager.",
                "model": "reranker"
            }
        )

    if lifecycle_manager.get_state("reranker") == ModelState.LOADING.value:
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={
                "status": "error",
                "code": "RERANKER_WARMING",
                "message": "Reranker is loading"
            }
        )

    try:
        with lifecycle_manager.acquire("reranker") as model:
            if model is None:
                raise RuntimeError("Reranker model instance is not available")
            results_out: list[dict[str, Any]] = []
            for b in batches:
                candidates = b.candidates
                if not candidates or len(candidates) == 0:
                    results_out.append({
                        "id": b.id,
                        "scores": []
                    })
                    continue

                query = b.query
                pairs = [(query, c.text) for c in candidates]
                with inference_guard(_remaining_ms(deadline)):
                    raw_scores = model.predict(pairs)
                if hasattr(raw_scores, "tolist"):
                    scores_list = raw_scores.tolist()
                elif isinstance(raw_scores, (list, tuple)):
                    scores_list = [float(s) for s in raw_scores]
                else:
                    scores_list = [float(raw_scores)]

                scores_out: list[dict[str, Any]] = []
                for i, c in enumerate(candidates):
                    score_val = float(scores_list[i]) if i < len(scores_list) else 0.0
                    scores_out.append({
                        "id": c.id,
                        "score": score_val
                    })

                results_out.append({
                    "id": b.id,
                    "scores": scores_out
                })

            return sanitize_deep({
                "results": results_out,
                "warning": None
            })
    except DeviceBusy as err:
        return device_busy_response(err)
    except Exception as err:
        print(f"[NLP Error] Multi-batch reranking failed: {err}", file=sys.stderr)
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={
                "status": "error",
                "code": "RERANKER_FAILED",
                "message": str(err)
            }
        )