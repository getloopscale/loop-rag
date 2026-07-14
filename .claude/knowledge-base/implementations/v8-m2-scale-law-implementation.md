# Implementation summary — v8-m2-scale-law (ROADMAP-v8 M2)

**Date:** 2026-07-14 · **Branch:** develop · **Plan:** `knowledge-base/plans/v8-m2-scale-law-plan.md` (SHIPPABLE_WITH_CAVEATS)

## Goal

Measure whether the router-global-minus-vector `global_sensemaking` advantage grows with corpus size — a
≥3-size sweep (N/2N/4N), curve-fit with R², and the crossover threshold T (or an honest "none") — to give M3's
GO/NO-GO fork a measured, reproducible input instead of a hunch.

## Commits

| Task | Commit | What |
|---|---|---|
| T1.1 | `27ab312` | `computeScaleCurve` — pure log-linear advantage-vs-size fit + crossover solve (reuses `fitLogLinear`, Rule 9) |
| T2.1 | `c962c77` | `run-v8-m2-scale-law.ts` sweep driver + `eval:v8-m2` script (injected `measureAt` seam) |
| audit | `64bece9` | code-quality PASS audit |

> Traceability note: T1.1 + T2.1 accumulated on develop and reached main via rc.77's merge (see the M2
> roadmap-run § Traceability caveat). The M2 milestone completes + releases on the strength of the evidence
> below under its own release rc.78.

## Wiring triad per task

| Task | (a) Caller | (b) Boundary test | (c) Runtime metric |
|---|---|---|---|
| T1.1 `computeScaleCurve` | consumed by the M2 driver; re-exported from `@usetheo/rag/eval` barrel | `scale-curve.test.ts` (degenerate/flat/declining/already-ahead/out-of-range/low-R² + happy fit) | n/a (pure) |
| T2.1 `runV8M2` | `eval:v8-m2` command (real `main()`) | `v8-m2-scale-law.integration.test.ts` (sweep + errored-size exclusion via injected `measureAt`, zero OpenAI/Postgres) | data points + fit + crossover written to the dated audit + committed JSON artifact |

## Automated proof

- Contract suite: **890 passed** (125 files), 0 type errors — re-run 2026-07-14 post-sweep. Integration:
  **210 passed** at implement time; the M2 changes are pure (`scale-curve`) + a driver with an injected
  `measureAt` seam, so no real-service integration path changed — the M2 integration test
  (`v8-m2-scale-law.integration.test.ts`, injected fakes) re-confirmed green post-sweep (3/3).
- The sweep aggregation + curve fit + crossover solve + errored-size exclusion are proven DETERMINISTICALLY
  (injected `measureAt` fakes, no OpenAI/Postgres).
- code-quality: **PASS (100)** — no dead code / symbol fabrication / orphan exports.

## Real-run evidence — the scale-law measurement (M2 DoD)

`eval:v8-m2` (`V8_M2_SIZES=4,8,16`, `V8_RUNS=3`, `V8_MAX_CASES=8`, real Postgres + OpenAI, ≈92 min wall-clock)
→ 9 real ingests + measurements → `.claude/knowledge-base/audits/v8-m2-scale-law-2026-07-14.md` + committed
artifact `packages/core/eval/datasets/v8-scale/v8-m2-scale-curve-2026-07-14.json`.

| corpus size | advantage (router − vector, community-hit, mean±std) |
|---|---|
| 4 | 0.241±0.205 |
| 8 | 0.259±0.094 |
| 16 | 0.407±0.094 |

- **fit:** advantage = 0.1202·ln(size) + 0.0525, **R²=0.832**.
- **crossover T:** none — global already ahead across the whole tested range.
- **Finding:** the advantage is positive at every size AND grows monotonically with corpus size → directional
  GO-leaning input for M3.

## Honest limits (Rule 3 — carried into M3's fork)

1. `community-hit` is a gold-free retrieval-surface proxy, NOT answer quality.
2. 4–16 docs is still a small corpus — the growth trend is proven at the low end, not extrapolated to true scale.
3. 3 points fix "monotonically increasing" but not the exact functional form (ln vs linear vs saturating).
4. N=4 is the noisiest point (±0.205); the trend rests mainly on the tighter 8→16 points.
5. Metric is not directly comparable to v7-M7's recall_at_k (0.7167 vector) — different, honestly-labeled quantity.

## Files touched

- `packages/core/src/domain/eval/scale-curve.ts` (NEW) + `scale-curve.test.ts` (NEW)
- `packages/core/eval/run-v8-m2-scale-law.ts` (NEW) + `v8-m2-scale-law.integration.test.ts` (NEW)
- `packages/core/src/domain/eval/index.ts` (barrel re-export)
- `packages/core/package.json` (`eval:v8-m2` script)
- Evidence: audit + committed curve JSON artifact.
