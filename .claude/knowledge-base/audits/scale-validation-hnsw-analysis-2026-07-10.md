# Scale analysis verdict — HNSW recall/latency (ROADMAP-v3 M2)

**Date:** 2026-07-10
**Harness:** `packages/core/eval/scale-bench.ts` (`pnpm --filter @usetheo/rag scale-bench`)
**Recorded curve:** `packages/core/eval/baselines/scale-curve.json` (from a REAL run against pgvector)

## Measured (feasible in-session scale, synthetic corpus, k=10)

| N (chunks) | recall@10 (mean) | p95 latency (ms) |
|---|---|---|
| 1,000 | 1.000 | 22.5 |
| 2,000 | 1.000 | 33.8 |
| 4,000 | 1.000 | 4.9 |

- **recall fit:** slope 0, r² 1.0 — recall is saturated at 1.0 across the measured scales.
- **latency fit:** r² 0.36 — **below the 0.5 usability floor** → the p95 projection is reported
  **INCONCLUSIVE (null)**, NOT a fabricated/extrapolated number (a naive fit would project a nonsensical
  negative p95; the harness guards against that).
- **projection (recall):** 10M → 1.0 (from the r²=1 recall fit).
- **Verdict:** `ON_TRACK` (recall holds at every measured scale; latency projection honestly inconclusive
  at feasible scale).

## Honest interpretation (Rule 3)

This is a **directional** result, not a definitive 10M verdict — and the harness says so:

1. **HNSW recall saturates at 1.0 for small N.** At 1k–4k chunks the approximate search matches exact-KNN
   perfectly, so **recall degradation is not observable in-session** — it only appears at much larger N
   (the regime the milestone cares about). The measured curve therefore cannot, by itself, prove or
   disprove recall at 10M; it establishes the harness + a no-degradation baseline at feasible scale.
2. **Latency at this scale is noise-dominated** (22/34/5 ms) → r² 0.36 → the harness refuses to project it
   (INCONCLUSIVE) rather than mislead.
3. **The definitive verdict requires the operator's full-scale run** (`SCALE_BENCH_SCALES=1000000,5000000,10000000`
   on prod hardware, with real embedding distributions). The harness is parametrized for exactly this.

## What M2 delivers (and what it honestly does not)

- ✅ A reproducible, real HNSW recall/latency benchmark harness (ANN vs exact-KNN via forced seq scan;
  reuses M0 `recallAtK`; ≥ 3 repeats mean ± std dev; low-r² guard).
- ✅ A real recorded curve at feasible scale showing **no recall degradation** up to 4k chunks.
- ❌ It does NOT claim a measured 10M number (infeasible in the dev container — stated, not fabricated).

## Gate signal for M3/M4/M5

Per ROADMAP-v3, this verdict gates the downstream milestones. Signal: **no recall regression observed at
feasible scale; large-N behavior is INCONCLUSIVE pending the operator run.** This does NOT surface a
concrete recall/scale problem that would justify building sharding/quantization now (YAGNI holds) — and it
provides no evidence that M3 (chunking) / M4 (docling) / M5 (enrichment) gaps cost recall either. The
evidence-gate for M3/M4/M5 is therefore: **no build-triggering signal from M1/M2 evidence** → they remain
gated (candidate to close as evidence-backed "not needed" pending real-corpus data, per the roadmap).
