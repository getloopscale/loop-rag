# Edge Case Review — r4-api-retrievals

Date: 2026-06-07
Plan analyzed: `.claude/knowledge-base/plans/r4-api-retrievals-plan.md` v1.0
Tasks analyzed: 7 (T0-T6 + Integration Validation)
Edge cases found: 10 (MUST FIX: 5, SHOULD TEST: 3, DOCUMENT: 2)

## MUST FIX

### EC-1: Empty `$in: []` filter silently returns zero matches instead of erroring

- **Affected task:** T1 (composeFilter extension), T2 (Zod schema)
- **Family:** Input / Format
- **Scenario:** Caller posts `filter: {meta: {$in: []}}` — Drizzle's `inArray(col, [])` is treated as `WHERE col IN ()` which Postgres evaluates as always-false → response `results.length === 0` regardless of corpus. Indistinguishable from "no matches" + no error feedback.
- **Impact:** confusing user-facing behavior; debugging session burns hours. Real R4.1.3 precedent: empty-content rejection at boundary (rc.12 v1.4 absorption F-dom-pipe-NEW-1) — same KISS lesson.
- **Suggested fix:** in `composeFilter`, throw `Error('unsupported_operator: empty $in array')` when `$in` value is `[]`; T2 contract test for 422 response.

### EC-2: `query` whitespace-only bypasses `empty_query` 400 rejection

- **Affected task:** T2 (Zod schema), T3 (handler)
- **Family:** Input / Format
- **Scenario:** POST body `query: "   \n\t  "` — Zod `z.string().min(1)` accepts it (length=4). Handler then embeds whitespace via OpenAI → returns 5 noisy results with low scores. Exact mirror of R4.1.3 rc.12 v1.5 absorption (F-dom-pipe-PASS2-1 whitespace bypass).
- **Impact:** wasted OpenAI cost on noise queries; gate may flake (top-1 score < 0.7 by coincidence).
- **Suggested fix:** Zod schema uses `z.string().trim().min(1)` OR explicit `body.query.trim().length === 0` check returning 400 `empty_query` BEFORE embedder call.

### EC-3: Embedder failure (OpenAI 429 / network error / 5xx) crashes handler with uncaught 500

- **Affected task:** T3 (handler implementation)
- **Family:** I/O / Resource
- **Scenario:** `deps.embedder.embedBatch([query])` throws (OpenAI rate-limit 429, network timeout, 5xx). Handler has no try/catch; pg-boss-style failure escapes as Hono 500 with stack trace leaked to client.
- **Impact:** stack trace leak (security/privacy); no retry hint for client; observability gap.
- **Suggested fix:** wrap embedder call in try/catch returning 503 `embedder_unavailable` with `Retry-After` header on 429 (read `error.headers['retry-after']` if OpenAI SDK exposes it), 502 `embedder_error` otherwise. Test in T3 mocks throw to assert response shape.

### EC-4: `collection_id` empty string passes Zod default validation

- **Affected task:** T2 (Zod schema)
- **Family:** Input
- **Scenario:** POST body `collection_id: ""` — `z.string()` default accepts empty string. Handler then calls `collectionsRepo.get('')` which returns undefined → 404 `collection_not_found, id: ""`. Misleading error (caller may think collection was deleted).
- **Impact:** wrong error envelope; logs polluted with `id: ""` 404 events.
- **Suggested fix:** Zod schema uses `collection_id: z.string().min(1)` (one-line change); 422 response with `error: 'invalid_collection_id'` distinct from 404.

### EC-5: `$and` recursive filter unbounded depth causes stack overflow

- **Affected task:** T1 (composeFilter extension)
- **Family:** Input / Format
- **Scenario:** Hostile caller posts `filter: {$and: [{$and: [{$and: [...100 levels...]}]}]}`. `composeFilter` recurses on nested `$and` clauses; Node default stack overflows around 10k frames; smaller corpora may overflow at shallower depths via Drizzle SQL builder allocation.
- **Impact:** crash, possibly 500. Trivial DoS vector.
- **Suggested fix:** add `depth: number = 0` param to `composeFilter` recursive call; throw `Error('filter_too_deep: max 5 nested levels')` when depth > 5; T1 unit test pins the cap.

## SHOULD TEST

### EC-6: Stub embedder + cosine — "carbon" query vs "carbon footprint" chunk may NOT score > 0.7

- **Affected task:** T5 (integration test — THE Goal gate)
- **Suggested test:** `test_retrievals_top1_score_gate_with_identical_text` — pre-seed chunks where ONE chunk's text equals the query verbatim (`query = "carbon emission ratio Q1"`, chunk text = `"carbon emission ratio Q1"`). With identical input, stub embedder produces identical 1536-dim vector → cosine similarity = 1.0 → score = 1.0 > 0.7 guaranteed. Avoids the fragile assumption that partial-text-match produces high similarity in the stub algorithm.

### EC-7: Concurrent `Promise.all(5)` POST /retrievals on same collection — does retriever block?

- **Affected task:** T5 (integration test)
- **Suggested test:** `test_retrievals_concurrent_5_requests` — `Promise.all(Array(5).fill(0).map(() => fetch('/v1/retrievals', ...)))` asserts all 5 return 200 with identical shape; no shared-state corruption; pg pool not exhausted (default max=10 in R4.1.3 config). Mirror R4.1.3 absorption pattern (rc.10 F-wire-6 + F-dom-db-pass2-1 raced 5 concurrent PATCH).

### EC-8: `pipeline.ingest` for 5 corpus chunks may produce fragment count !== 5 (chunker behavior)

- **Affected task:** T5 (integration test setup)
- **Suggested test:** in `seed-corpus.ts` helper, EXPLICITLY assert `chunks.length === 5` after seeding completes (via raw `SELECT count(*)`); fail with descriptive message if chunker emitted different count. Prevents `results.length === 5` false-positive (gate passes for wrong reason: corpus had 7 chunks, top-5 returned).

## DOCUMENT

### EC-9: `pipeline.ingest` in test is LIB function (synchronous), NOT worker subprocess

- **Accepted risk:** plan T5 says "pre-seed via `pipeline.ingest` (NOT raw INSERT)" — this is the LIB function `createAnswerPipeline().ingest()` (synchronous await), NOT the api worker subprocess. No subprocess complexity, no pg-boss queue, no fake-queue-injection risk. Integration test runs ingest INLINE within the test process — simple and deterministic. Clarify in T5 task description so future readers don't conflate lib `pipeline.ingest` with worker subprocess `r4-api-dogfood-worker-subprocess` slice.

### EC-10: 7-operator MVP subset is intentionally restrictive; future migrations must extend allow-list explicitly

- **Accepted risk:** D3 deliberately rejects `$like`/`$ilike`/`$overlap`/`$or`/`$nin` rather than silently passing through. This is KISS-driven (operator allow-list is auditable; permissive parsing breeds operator-injection bugs). Future R2.1 hybrid strategy adding `$like`/`$ilike` MUST extend `composeFilter`'s allow-list explicitly. Document: every new operator surfaces in 3 places (composeFilter switch / Zod schema / unsupported_operator test) — no implicit support.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T0 | 0 | 0 | 0 | 0 |
| T1 | 3 | 2 (EC-1, EC-5) | 0 | 1 (EC-10) |
| T2 | 2 | 2 (EC-2, EC-4) | 0 | 0 |
| T3 | 1 | 1 (EC-3) | 0 | 0 |
| T4 | 0 | 0 | 0 | 0 |
| T5 | 3 | 0 | 3 (EC-6, EC-7, EC-8) | 1 (EC-9) |
| T6 | 0 | 0 | 0 | 0 |
| **TOTAL** | **10** | **5** | **3** | **2** |

**Verdict:** PLAN NEEDS ADJUSTMENT — absorb the 5 MUST FIX into plan v1.0 → v1.1 + 3 SHOULD TEST into respective TDD sections before `/plan-confidence` re-scores. 2 DOCUMENT items become `## Accepted Risks` entries.
