# Review: scale-validation-hnsw (ROADMAP-v3 M2)

**Date:** 2026-07-10
**Reviewers (spawned agents):** 2 lenses — (architecture + wiring + SQL + domain-math) and (cross-validation + tests + DoD-honesty)
**Findings:** 0 BLOCKER, 0 HIGH, 0 MEDIUM — all INFO
**Verdict:** READY_TO_MERGE

## Summary

Both lenses returned CLEAN. Architecture/wiring/SQL/math: `curve-fit.ts` pure (no I/O), pg I/O only at the
composition-root `scale-bench.ts` (guarded main), all new symbols with a complete wiring triad + zero dead
exports, exact-KNN ground truth correctly forced via `enable_indexscan=off` (bound params, no injection),
least-squares fit + r² correct, `< 2 points → null`, low-r² (< 0.5) INCONCLUSIVE guard prevents a
misleading projection. Cross-validation: 10/10 Coverage Matrix rows implemented, no divergence; curve-fit
unit tests mock-free + edge/negative; integration test gated + asserts recall MEASURED (> 0, not stubbed);
fail-fast on missing `LOOPKNOWLEDGE_PG_URI` (no curve written).

## Honesty (Rule 3) — verified

`scale-curve.json` is a REAL recorded run (recall 1.0 saturated at feasible N; latency r² 0.36 → p95
projection honestly `null`, not extrapolated). The analysis audit
(`scale-validation-hnsw-analysis-2026-07-10.md`) honestly states: recall degradation is not observable at
small N; the definitive verdict needs the operator's full-scale run; verdict `ON_TRACK` (no regression at
measured scale) — no over-claiming.

## Quality gates

- `pnpm --filter looprag test`: 92 files, 682 passed, 0 type errors. Integration (real pgvector): 2/2.
- Lint + typecheck clean. `/code-quality`: PASS. Wiring triad 5/5, 0 dead exports. Zero new deps.

## Handoff

**READY_TO_MERGE.** The analysis verdict feeds the M3/M4/M5 evidence-gate (no build-triggering signal from
M1/M2 → they remain gated). Proceed to `/release`.
