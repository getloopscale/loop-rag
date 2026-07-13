# Review: dogfood-coverage-fallback-fix

**Date:** 2026-07-13
**Scope:** the post-ROADMAP-v7 work on `develop` ahead of `main` (rc.74): commits `46894da` (dogfood s019/s020 + runner router-on + targeted-run), `4825a3e` (retriever fallback 422 fix), `0fd1ae7` (concurrent dogfood worker + seed windows), plus the review-fix commit `8732f9e`.
**Method:** 2 independent fresh-eyes review agents (no dedicated plan — this was ad-hoc dogfood coverage + a discovered bug, so a diff-scoped review, not the plan-driven `spawn_reviewers` flow). Production surface is a single 7-line file (`retriever-selection.ts`); everything else is dogfood/test.
**Verdict:** READY_TO_MERGE

## Findings (consolidated)

| ID | Sev | File | Finding | Disposition |
|---|---|---|---|---|
| A1-INFO | INFO | `retriever-selection.ts` | Fallback fix (`{ ...params, strategy: 'vector' }`) is correct AND complete — applies to both `graph` and `global` paths (same wrapper), preserves all other params, matches the codebase's own `hybrid-retriever.ts` convention. Regression test provably non-vacuous (reverting the fix fails exactly the 2 new assertions). 15/15 unit tests green. | No action — fix verified. |
| H1 | HIGH | `runner.ts` | Concurrent worker (`batchSize:4`, `Promise.all`) shared ONE LLM extractor + ONE last-write `extractionLastUsage` sink across ≤4 concurrent docs; `extract-stage.ts` mandates `batchSize>1` MUST NOT share the `onUsage` sink (per-chunk token attribution races). Latent (dogfood sets no token cap) but a real contract violation. | **FIXED** (`8732f9e`): build a fresh handler per job → isolated extractor + sink. Proven on s015–s020 (`DOGFOOD_PASS`, 0 fail). |
| M2 | MEDIUM | `runner.ts` | Comment overstated that `src/worker.ts` endorses the `Promise.all` pattern; the prod worker keeps intra-batch SEQUENTIAL on purpose and only flags it as a future option pending a token-bucket audit. | **FIXED** (`8732f9e`): comment corrected to state the prod stance honestly. |
| M3 | MEDIUM | `s019/scenario.ts` | Stale/contradictory comment in sub-case 4 (described "drop community reports + strategy:global"; code uses strategy:graph with a no-anchor query). | **FIXED** (`8732f9e`): stale comment replaced. |
| L4 | LOW | `s020/scenario.ts` | `doc_url_put_422` used `seed.docId` — a failed seed would route to 404 and misdiagnose as a broken 422 contract. | **FIXED** (`8732f9e`): guards on empty docId, surfaces the seed cause. |

## Quality gates

- Default contract suite (`npm test`, `vitest.contract.config.ts`): **1372 passed, 0 failed** (incl. the fallback regression test).
- `tsc --noEmit`: clean (exit 0).
- Ingest-heavy dogfood scenarios s015–s020 (the surface the concurrency change affects): **`DOGFOOD_PASS`, 6 scenarios, 0 fail** (real HTTP + Postgres + OpenAI).

## Honest caveat (out of scope — filed, not blocking)

The full 20-scenario dogfood catalog emits `DOGFOOD_REGRESSION` on this machine because the shared dev DB has accumulated 206 collections and `GET /v1/collections` returns the first 100 rows `asc(created_at)` with no pagination param — so s000/s001/s012's "list contains the created collection" assertions fail once >100 collections exist. **Proven unrelated to the reviewed changes** (the ingest-only scenarios pass; only collection-list-contains assertions fail, purely as a function of collection count). Filed as **theo-rag #110** (pre-existing list-pagination + scenario-fragility issue). The dogfood `DOGFOOD_REGRESSION` verdict is WARN-only per the golden rule and does not gate release.

## Handoff

READY_TO_MERGE — all findings on the reviewed work addressed; production surface (fallback fix) verified correct + complete; quality gates green. Proceed to release (rc.75).
