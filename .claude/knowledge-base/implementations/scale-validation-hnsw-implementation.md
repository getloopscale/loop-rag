# Implementation summary — scale-validation-hnsw (M2)

**Date:** 2026-07-10 · **Branch:** develop · **Plan:** SHIPPABLE 96.4 · **Milestone:** ROADMAP-v3 M2

## What shipped

An HNSW scale-benchmark harness that measures real recall/latency against pgvector — the empirical
answer to "does HNSW hold at scale?" (Manzke #1), reusing M0's `recallAtK` (Rule 9), zero new dep.

| Task | Commit | Wiring |
|---|---|---|
| **T1.1** pure `fitLogLinear` + `project` + `percentile` (log-linear curve-fit, r² reported) | `feat(eval): T1.1` | (a) called by bench ✓ (b) 5 mock-free tests ✓ (c) fit/projection observable ✓ |
| **T2.1** `scale-bench.ts` runner: seed → ANN vs exact-KNN recall + p50/p95 latency → curve + verdict | `feat(eval): T2.1` | (a) main() + test ✓ (b) real-pgvector integration 2/2 ✓ (c) recorded `scale-curve.json` ✓ |

## Evidence it is 100% functional

- **Unit tier:** `pnpm --filter @usetheo/rag test` → 92 files, **682 passed**, 0 type errors. New: 5 mock-free `curve-fit` cases (slope recovery, projection, percentile, empty→null).
- **Integration tier (REAL pgvector):** `scale-bench.integration.test.ts` → **2/2 passed** — seeds chunks, measures ANN recall vs exact-KNN over the real HNSW index (recall > 0, measured not stubbed), produces a well-formed curve + verdict in ~13s.
- **Recorded real curve:** `eval/baselines/scale-curve.json` from an actual run (1k/2k/4k): recall 1.0 across scales, latency inconclusive (r² 0.36 < 0.5 → projection null), verdict `ON_TRACK`.
- **Lint + typecheck:** clean. **Zero new deps** (pg pool + M0 metric + stdlib). `/code-quality`: PASS.

## Honest result (Rule 3)

The full 1M/5M/10M run is infeasible in the dev container; M2 delivers the **harness + a real feasible-scale
curve + an honest projection**. Key honesty guards:
- **Low-r² fits are INCONCLUSIVE, not extrapolated** — the harness refuses to project a noisy latency trend
  (which would give a nonsensical negative p95), reporting `null` instead of a misleading number.
- **Recall saturates at 1.0 at small N**, so degradation is not observable in-session — stated explicitly.
- The definitive verdict needs the operator's full-scale run (the runner is parametrized for it).

Full analysis + the M3/M4/M5 evidence-gate signal: `.claude/knowledge-base/audits/scale-validation-hnsw-analysis-2026-07-10.md`.

## Next

`/review scale-validation-hnsw` → `/release`. The analysis verdict feeds the M3/M4/M5 evidence-gate
(no build-triggering signal → they remain gated).
