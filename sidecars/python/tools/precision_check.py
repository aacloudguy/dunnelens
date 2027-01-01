"""
Compare the sidecar's text models against a torch fp32 reference on real text.

Two questions, one method:

- ``--candidate fp16 --device cuda|mps``: is half precision safe on this
  device? (``common.MPS_FP16_VERIFIED`` came from this check on MPS; CUDA uses
  fp16 by default and is checked the same way.)
- ``--candidate onnx --onnx-embed DIR --onnx-reranker DIR``: do the ONNX
  models (Intel Macs, docs/INTEL_MAC.md) match torch?

Text: paragraphs of the tracked sample books (frontend/public/samples/md), so
the check runs on any machine. Queries are the opening words of every fifth
passage. Measured:

- embed: cosine of each passage vector against the reference; top-1 and top-5
  retrieval over all passages, with candidate queries against reference
  passages (an upgraded library) and fully candidate.
- reranker: for each query, its reference top-10 passages scored both ways:
  identical top-1, identical full order, largest score difference.

Usage (from sidecars/python):
  .venv/bin/python tools/precision_check.py --embed-dir <bge-m3 snapshot> \\
      --reranker-dir <reranker snapshot> --candidate fp16 --device mps
Prints a summary and writes it as JSON with --json. ``--strict`` exits 1 when
a threshold is missed (cosine < 0.999, top-1 retrieval or reranker top-1 below
95 %, score difference > 0.02).
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

SAMPLES = HERE.parent.parent.parent / "frontend" / "public" / "samples" / "md"
THRESHOLDS = {"cos_min": 0.999, "top1_retrieval": 0.95, "rerank_top1": 0.95, "rerank_max_diff": 0.02}


def load_passages(limit: int) -> list[str]:
    """Paragraphs of 40+ words from the sample books, in file order, spread over all books."""
    per_book: list[list[str]] = []
    for md in sorted(SAMPLES.glob("*.md")):
        paras = []
        for block in re.split(r"\n\s*\n", md.read_text(encoding="utf-8")):
            text = " ".join(line.strip() for line in block.splitlines() if not line.lstrip().startswith(("#", "|", "```", "!")))
            text = re.sub(r"[*_`>]", "", text).strip()
            if len(text.split()) >= 40:
                paras.append(text)
        per_book.append(paras)
    out: list[str] = []
    while len(out) < limit and any(per_book):
        for paras in per_book:
            if paras and len(out) < limit:
                out.append(paras.pop(0))
    return out


def make_queries(passages: list[str]) -> list[tuple[str, int]]:
    """(query, index of the passage it came from): the first 12 words of every fifth passage."""
    return [(" ".join(p.split()[:12]), i) for i, p in enumerate(passages) if i % 5 == 0]


def ranking(q: Any, p: Any) -> Any:
    import numpy as np

    return np.argsort(-(q @ p.T), axis=1, kind="stable")


def torch_models(args: argparse.Namespace, half: bool, device: str):
    import torch

    from textmodels import DenseEncoder, PairScorer

    dtype = torch.float16 if half else None
    return (
        DenseEncoder(args.embed_dir, torch_dtype=dtype, max_seq_length=2048).to(device),
        PairScorer(args.reranker_dir, torch_dtype=dtype).to(device),
    )


def onnx_models(args: argparse.Namespace):
    from onnxmodels import OnnxDenseEncoder, OnnxPairScorer

    return (
        OnnxDenseEncoder(args.onnx_embed, max_seq_length=2048),
        OnnxPairScorer(args.onnx_reranker, model_file=args.onnx_reranker_file),
    )


def run(embed: Any, rerank: Any, passages: list[str], queries: list[tuple[str, int]], pairs: list[tuple[str, str]]) -> dict[str, Any]:
    t0 = time.time()
    pv = embed.encode(passages, batch_size=8)
    qv = embed.encode([q for q, _ in queries], batch_size=16)
    t1 = time.time()
    scores = rerank.predict(pairs, batch_size=16)
    t2 = time.time()
    return {"p": pv, "q": qv, "scores": scores, "embed_s": t1 - t0, "rerank_s": t2 - t1}


def compare(ref: dict[str, Any], cand: dict[str, Any], n_queries: int, top: int) -> dict[str, Any]:
    import numpy as np

    cos = np.sum(ref["p"] * cand["p"], axis=1)
    r_ref = ranking(ref["q"], ref["p"])
    r_mixed = ranking(cand["q"], ref["p"])
    r_cand = ranking(cand["q"], cand["p"])
    s_ref = ref["scores"].reshape(n_queries, top)
    s_cand = cand["scores"].reshape(n_queries, top)
    o_ref = np.argsort(-s_ref, axis=1, kind="stable")
    o_cand = np.argsort(-s_cand, axis=1, kind="stable")
    return {
        "cos_min": float(cos.min()),
        "cos_mean": float(cos.mean()),
        "top1_retrieval_mixed": float(np.mean(r_ref[:, 0] == r_mixed[:, 0])),
        "top1_retrieval": float(np.mean(r_ref[:, 0] == r_cand[:, 0])),
        "top5_order_mixed": float(np.mean(np.all(r_ref[:, :5] == r_mixed[:, :5], axis=1))),
        "top5_order": float(np.mean(np.all(r_ref[:, :5] == r_cand[:, :5], axis=1))),
        "rerank_top1": float(np.mean(o_ref[:, 0] == o_cand[:, 0])),
        "rerank_full_order": float(np.mean(np.all(o_ref == o_cand, axis=1))),
        "rerank_max_diff": float(np.abs(s_ref - s_cand).max()),
        "embed_speedup": ref["embed_s"] / max(cand["embed_s"], 1e-9),
        "rerank_speedup": ref["rerank_s"] / max(cand["rerank_s"], 1e-9),
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--embed-dir", required=True, help="BGE-M3 torch snapshot (the reference)")
    ap.add_argument("--reranker-dir", required=True, help="bge-reranker-v2-m3 torch snapshot (the reference)")
    ap.add_argument("--candidate", choices=["fp16", "onnx"], required=True)
    ap.add_argument("--device", default="cpu", help="fp16: the device to check (cuda, mps); onnx: where the torch reference runs")
    ap.add_argument("--onnx-embed", help="BGE-M3 ONNX folder (model.onnx, tokenizer)")
    ap.add_argument("--onnx-reranker", help="reranker ONNX repo folder (tokenizer, onnx/)")
    ap.add_argument("--onnx-reranker-file", default="model.onnx")
    ap.add_argument("--passages", type=int, default=200)
    ap.add_argument("--json", help="write the summary here")
    ap.add_argument("--strict", action="store_true")
    args = ap.parse_args()
    if args.candidate == "onnx" and not (args.onnx_embed and args.onnx_reranker):
        ap.error("--candidate onnx needs --onnx-embed and --onnx-reranker")

    passages = load_passages(args.passages)
    queries = make_queries(passages)
    top = 10
    print(f"{len(passages)} passages, {len(queries)} queries from {SAMPLES}")

    ref_embed, ref_rerank = torch_models(args, half=False, device=args.device)
    pv = ref_embed.encode(passages, batch_size=8)
    qv = ref_embed.encode([q for q, _ in queries], batch_size=16)
    order = ranking(qv, pv)[:, :top]
    pairs = [(q, passages[j]) for (q, _), row in zip(queries, order) for j in row]
    ref = run(ref_embed, ref_rerank, passages, queries, pairs)
    del ref_embed, ref_rerank

    cand_embed, cand_rerank = torch_models(args, half=True, device=args.device) if args.candidate == "fp16" else onnx_models(args)
    cand = run(cand_embed, cand_rerank, passages, queries, pairs)

    summary = {
        "candidate": args.candidate,
        "device": args.device,
        "onnx_reranker_file": args.onnx_reranker_file if args.candidate == "onnx" else None,
        "passages": len(passages),
        "queries": len(queries),
        **compare(ref, cand, len(queries), top),
    }
    for k, v in summary.items():
        print(f"  {k}: {round(v, 5) if isinstance(v, float) else v}")
    if args.json:
        Path(args.json).write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")

    failed = [
        k for k, limit in THRESHOLDS.items()
        if (summary[k] > limit if k == "rerank_max_diff" else summary[k] < limit)
    ]
    if failed:
        print(f"below threshold: {', '.join(failed)}")
    return 1 if (failed and args.strict) else 0


if __name__ == "__main__":
    sys.exit(main())
