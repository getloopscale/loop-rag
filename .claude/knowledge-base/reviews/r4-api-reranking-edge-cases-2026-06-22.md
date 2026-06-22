# Edge Case Review — r4-api-reranking

Date: 2026-06-22
Tasks analyzed: 3 (T1.1, T1.2, T1.3)
Edge cases found: 4 (MUST FIX: 0, SHOULD TEST: 2, DOCUMENT: 2)

## MUST FIX

(none — `rerank` defaults false so existing callers are byte-identical; the reranker is always injected (stub default); `RerankerError` is mapped to a typed 503; `rerank_top_n` has `min(1)` schema bounds; the retriever call stays `rerank:false` so the lib's retriever-level rejection never triggers.)

## SHOULD TEST

### EC-1: rerank composes with `strategy: hybrid` / `keyword` on /v1/retrievals
- **Affected task:** T1.3
- **Family:** State / Integration
- **Scenario:** A caller sends `{strategy:'hybrid', rerank:true}`. The reranker must re-score whatever the dispatching retriever returned (vector/keyword/hybrid) — the two features are orthogonal but their composition is untested. A regression that, say, only applied rerank on the `vector` branch would slip through.
- **Suggested test:** `test_retrievals_rerank_composes_with_hybrid()` — seed corpus; `{strategy:'hybrid', rerank:true}` with a reordering stub → assert order changed + `rerank_score` set (rerank ran on hybrid results).

### EC-2: `rerank_top_n` larger than the retrieved set
- **Affected task:** T1.3 / T1.2
- **Family:** Boundary
- **Scenario:** `top_k:5` retrieves 5 chunks but `rerank_top_n:50`. The reranker slices `(0, 50)` → returns all 5. Harmless but should be pinned so a future reranker impl that errors on `top_n > len` is caught.
- **Suggested test:** `test_retrievals_rerank_top_n_larger_than_results_returns_all()` — `rerank_top_n:50` over 5 results → `results.length === 5` (no error, no padding).

## DOCUMENT

### EC-3: result ordering + `score` semantics under rerank
- **Affected task:** T1.2 / T1.3
- **Accepted risk / action:** When `rerank=true`, the results array is ordered by `rerank_score` (descending), but each chunk's `score` field STILL holds the original retrieval score (cosine/ts_rank/RRF). A consumer re-sorting client-side by `score` would undo the reranking. This mirrors the hybrid score-semantics finding (rc.32). **Absorb into the plan:** add a one-line note to the OpenAPI 200 description of the affected routes — "when `rerank=true`, the array order is authoritative (sorted by `rerank_score`); the `score` field remains the pre-rerank retrieval score." No code change.

### EC-4: `rerank=true` with a never-configured reranker (defensive guard)
- **Affected task:** T1.3
- **Accepted risk:** `createApp` always injects a reranker (stub default), so `deps.reranker` is never undefined in production. The retrievals handler still guards `if (req.rerank && deps.reranker)` so a deps object constructed without a reranker (custom test wiring) degrades to un-reranked results rather than crashing. Already covered by the plan's guard + the "reranker absent" failure-scenario row; no change.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T1.1 | 0 | 0 | 0 | 0 |
| T1.2 | 1 | 0 | 0 | 1 (EC-3) |
| T1.3 | 3 | 0 | 2 (EC-1, EC-2) | 1 (EC-4) |

**Verdict:** PLAN OK — absorb EC-1 + EC-2 (cheap composition/boundary tests) into T1.3's TDD, and EC-3 (OpenAPI ordering/score note) into T1.2/T1.3 deep dives. EC-4 already handled. No MUST FIX, no structural change.
