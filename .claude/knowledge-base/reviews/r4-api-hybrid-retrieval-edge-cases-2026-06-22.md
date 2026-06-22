# Edge Case Review — r4-api-hybrid-retrieval

Date: 2026-06-22
Tasks analyzed: 2 (T1.1, T1.2)
Edge cases found: 3 (MUST FIX: 0, SHOULD TEST: 2, DOCUMENT: 1)

## MUST FIX

(none — the plan is well-scoped; the lib retrievers are already implemented + tested, and the handler's input boundary — empty_query 400, unsupported_operator 422, collection_not_found 404, strategy-enum at parse — is unchanged.)

## SHOULD TEST

### EC-1: keyword + hybrid must respect collection scoping (no cross-collection / cross-tenant leak)
- **Affected task:** T1.2
- **Family:** Permission / State
- **Scenario:** A workspace owns collection A and collection B. A `strategy:'keyword'` (or `'hybrid'`) query scoped to collection A must NOT return chunks from collection B. Verified in code: `keyword-retriever.ts:63` applies `c.collection_id = ${collPh}` when `params.collection` is set, and the handler passes `collection: req.collection_id` after the workspace-scoped 404 (`retrievals.ts:199`). The dispatch change keeps that single retrieve call, so scoping is uniform across strategies. This is correct TODAY but is a security-relevant invariant worth a regression guard (a future edit that forgets to thread `collection` for a non-vector path would silently leak).
- **Suggested test:** `test_keyword_and_hybrid_respect_collection_scoping()` in `retrievals-strategies.integration.test.ts` — seed 2 collections with distinct distinctive terms; query the term-of-A with `strategy:'keyword'` and `'hybrid'` scoped to collection A; assert every returned chunk belongs to collection A (zero B chunks).

### EC-2: hybrid filter operators parity with vector
- **Affected task:** T1.2
- **Family:** Format / Input
- **Scenario:** The handler's 422 `unsupported_operator` gate (`retrievals.ts:191-196`) runs BEFORE `retrieve` and is strategy-independent, so the 7-op allow-list applies equally to keyword/hybrid. `keyword-retriever.ts:47` uses the same `composeFilter` as vector, so an allowed filter operator should behave identically. Low risk (shared code path) but untested for non-vector strategies.
- **Suggested test:** `test_hybrid_with_metadata_filter_returns_filtered_chunks()` — seed chunks with metadata; `strategy:'hybrid'` + an allowed `eq` filter; assert only matching chunks returned. (Optional — add only if cheap; the gate + composeFilter are already proven for vector.)

## DOCUMENT

### EC-3: sub-retrievers may not implement `dispose()`
- **Accepted risk:** `vector-retriever.ts` exposes NO `dispose` method (verified: grep empty), and `hybrid-retriever.ts:55-57` only calls `vectorRetriever.dispose?.()`. The dispatcher's `dispose()` therefore calls `?.()`-guarded no-ops; it never closes the caller-owned pool (pool lifecycle is owned by the operator per the existing createApp ADR, not by retrievers). The T1.1 unit test `test_dispose_calls_each_subretriever_dispose` uses STUB sub-retrievers with dispose spies, which is the correct unit-level contract regardless of whether the real lib retrievers implement it. No code change needed; documented so a reviewer doesn't mistake the optional `dispose?.()` for a pool-close bug.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T1.1 | 1 | 0 | 0 | 1 (EC-3) |
| T1.2 | 2 | 0 | 2 (EC-1, EC-2) | 0 |

**Verdict:** PLAN OK — absorb EC-1 (security-relevant collection-scoping regression guard) into T1.2's TDD as a required test; EC-2 optional; EC-3 documentation note only. No MUST FIX, no structural change.
