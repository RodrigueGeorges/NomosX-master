"""
MiniCheck claim↔document verification (optional heavy path).

MiniCheck (Tang, Laban, Durrett — EMNLP 2024, Apache 2.0) is a small
seq2seq model trained specifically to decide whether a claim is
supported by a grounding document — GPT-4-level agreement at ~400×
lower cost. Used here as a SHADOW verifier: its verdicts are recorded
for calibration against the LLM fact-checker, never gating (yet).

Lazy-loaded like docling/chronos — 503 without the deps. FLAN-T5 variant
is the cheap default; Bespoke-MiniCheck-7B available via MINICHECK_MODEL.

Env:
  MINICHECK_ENABLED=0   — hard off switch
  MINICHECK_MODEL       — HF id (default lytang/MiniCheck-Flan-T5-Large)
  MINICHECK_DEVICE      — 'cpu' (default) | 'cuda'
"""

from __future__ import annotations

import logging
import os
import time
from typing import Any

logger = logging.getLogger("quant.minicheck")

_model = None
_tokenizer = None
_model_failed = False

# The tokenizer truncates at max_length=1024 keeping the BEGINNING — the
# premise. The hypothesis sits at the end, so an oversized document silently
# removes the claim the model is asked to verify. ~3000 chars ≈ 750-900
# tokens leaves room for claim + prompt scaffolding.
MAX_DOC_CHARS = 3000
MAX_CLAIM_CHARS = 600


def available() -> bool:
    if os.environ.get("MINICHECK_ENABLED", "1") == "0":
        return False
    if _model_failed:
        return False
    try:
        import transformers  # noqa: F401
        return True
    except Exception:
        return False


def _get_model() -> tuple[Any, Any]:
    global _model, _tokenizer, _model_failed
    if _model is not None:
        return _model, _tokenizer
    if _model_failed:
        raise RuntimeError("minicheck unavailable")
    try:
        import torch
        from transformers import AutoModelForSeq2SeqLM, AutoTokenizer

        model_id = os.environ.get("MINICHECK_MODEL", "lytang/MiniCheck-Flan-T5-Large")
        device = os.environ.get("MINICHECK_DEVICE", "cpu")
        _tokenizer = AutoTokenizer.from_pretrained(model_id)
        # fp32 cpu load needs ~3.1GB RSS for Flan-T5-Large — fatal on small
        # hosts ( Railway containers, the 7.6GB validation machine where the
        # process died OOM right after "weights loaded 100%"). fp16 halves
        # the footprint; low_cpu_mem_usage avoids the load-time copy spike.
        # Verified live 2026-12-18: fp16 serves correct verdicts on the probe
        # pairs (supported→1.0); fp32 could not even load on this host.
        dtype = torch.bfloat16 if device == "cpu" else None  # bf16, not fp16 (2026-12-20): fp16 T5 attention overflows on CPU — verdicts were numeric garbage; bf16 is the training dtype, same 2-byte footprint
        kwargs: dict[str, Any] = {"low_cpu_mem_usage": True}
        if dtype is not None:
            kwargs["torch_dtype"] = dtype
        _model = AutoModelForSeq2SeqLM.from_pretrained(model_id, **kwargs).to(device)
        _model.eval()
        logger.info("minicheck model initialized: %s on %s", model_id, device)
        return _model, _tokenizer
    except Exception as exc:  # pragma: no cover - environment dependent
        _model_failed = True
        logger.error("minicheck init failed: %s", exc)
        raise


def check_pairs(pairs: list[dict[str, str]]) -> list[dict[str, Any]]:
    """Verify claim↔document pairs. Returns per-pair verdicts.

    Official MiniCheck scoring (Liyan06/MiniCheck inference.py, replicated
    and validated live 2026-12-20): this is NOT a generative read. A single
    forward pass with a one-token decoder input; the verdict lives in the
    FIRST decoder-position logits at vocab ids 3 (no support) and 209
    (support), softmaxed against each other. Generation-based reads measure
    noise — every historical MiniCheck verdict before this fix came from
    that broken path (the model always emitted the pad artifact "0").

    Validated known-answer separation (bf16, cpu): verbatim-true 0.961,
    contradicted 0.018, history-true 0.944, history-false 0.029.
    """
    if not available():
        raise RuntimeError("minicheck not installed or disabled")
    import torch

    model, tokenizer = _get_model()
    device = os.environ.get("MINICHECK_DEVICE", "cpu")

    kept = pairs[:30]  # hard bound — shadow mode, never a bottleneck
    prompts: list[str] = []
    skip: set[int] = set()
    for i, p in enumerate(kept):
        claim = str(p.get("claim", ""))[:MAX_CLAIM_CHARS]
        doc = str(p.get("document", ""))[:MAX_DOC_CHARS]
        if not claim or not doc:
            skip.add(i)
            prompts.append("")
            continue
        # Official input construction: 'predict: ' + eos.join([doc, claim])
        prompts.append(f"predict: {doc}</s>{claim}")

    t0 = time.monotonic()
    results: list[dict[str, Any]] = [{"label": "unclear", "score": 0.0, "raw": ""}] * len(kept)
    active = [(i, pr) for i, pr in enumerate(prompts) if i not in skip]
    if active:
        try:
            texts = [pr for _, pr in active]
            inputs = tokenizer(
                texts, return_tensors="pt", truncation=True,
                max_length=1024, padding=True,
            ).to(device)
            decoder_input_ids = torch.zeros((inputs["input_ids"].size(0), 1), dtype=torch.long).to(device)
            with torch.no_grad():
                outputs = model(
                    input_ids=inputs["input_ids"],
                    attention_mask=inputs["attention_mask"],
                    decoder_input_ids=decoder_input_ids,
                )
            logits = outputs.logits.squeeze(1).float()
            label_logits = logits[:, torch.tensor([3, 209])]
            probs = torch.nn.functional.softmax(label_logits, dim=-1).cpu()
            for row, (idx, _) in enumerate(active):
                p_no, p_yes = float(probs[row][0]), float(probs[row][1])
                label = "supported" if p_yes >= 0.5 else "not_supported"
                results[idx] = {
                    "label": label,
                    "score": round(max(p_yes, p_no), 4),
                    "raw": f"p_yes={p_yes:.4f}",
                }
        except Exception as exc:
            logger.warning("minicheck batch failed: %s", exc)
            for idx, _ in active:
                results[idx] = {"label": "unclear", "score": 0.0, "raw": "error"}

    return {
        "results": results,
        "checked": len(results),
        "durationMs": int((time.monotonic() - t0) * 1000),
    }
