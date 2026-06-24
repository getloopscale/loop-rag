# Edge Case Review — cache-layer (M9)

Date: 2026-06-24
Tasks analyzed: 13 (T1.1–T7.1)
Edge cases found: 7 (MUST FIX: 3, SHOULD TEST: 3, DOCUMENT: 1)

## MUST FIX

### EC-1: Ingest is ASYNC (queued) — caching the answer between enqueue and worker completion serves a stale answer
- **Affected task:** T3.3, T4.2
- **Family:** Timing / State
- **Scenario:** `documents.ts:250` ENQUEUES ingest (the 202 returns before chunks are embedded/persisted). T3.3 bumps the epoch on enqueue. But if the answer cache is populated AFTER the enqueue-bump but BEFORE the worker finishes persisting the new chunks, that cached answer reflects the OLD corpus at the NEW epoch — and the completion-bump then invalidates it, but there is a window where a freshly-cached answer at epoch N+1 does not include the still-processing document. Worse: if the worker does NOT bump on completion, the new content is never reflected until the next mutation.
- **Impact:** A user who ingests a doc then immediately asks can get an answer at the new epoch that misses the new (still-embedding) content, cached until TTL — a stale-ish answer that contradicts the invalidation thesis.
- **Suggested fix:** Make T3.3 explicit that the WORKER bumps the epoch on ingest COMPLETION (after chunks are persisted), and the enqueue-bump is optional/defense-only; the completion-bump is the authoritative one. Add the worker bump site (the pg-boss ingest worker, not just the handler) to T3.3's Files-to-edit + a test `test_ingest_worker_bumps_epoch_on_completion`.

### EC-2: Answer/ScoredChunk values may be non-serializable for the Postgres `jsonb` backend
- **Affected task:** T4.2, T6.1
- **Family:** Format
- **Scenario:** The in-memory cache stores the live JS object by reference; the PG cache (`value jsonb`) must JSON-serialize it. If `Answer`/`ScoredChunk` carries anything non-JSON (undefined fields, Dates already ISO-string so OK, but `retrieved_chunks` vectors could be large), a `set` either silently drops `undefined` keys (JSON.stringify behavior) or bloats the row. A round-trip `set`→`get` through PG must reconstruct an object that still passes `AnswerSchema.parse` shape expectations downstream.
- **Impact:** A cached answer read back from PG could differ from the live one (dropped `undefined` optional fields are fine, but a re-parsed object that fails a downstream `.parse` would throw on a cache HIT — turning a perf win into a 500).
- **Suggested fix:** T6.1 + T4.2: on a PG cache HIT, re-validate the value through the same schema (`AnswerSchema.parse` for answers) inside the fail-open wrapper — a parse failure is treated as a MISS (fall through to live), never a throw. Add `test_pg_cache_hit_revalidates_and_falls_through_on_bad_shape`.

### EC-3: `top_k=0` / empty-query / filter-object key ordering produce inconsistent answer-cache keys
- **Affected task:** T4.1
- **Family:** Input / Format
- **Scenario:** The answer-cache key is `sha256(JSON.stringify(tuple))`. `JSON.stringify` does NOT canonicalize object key order, so the same `filter` (`{a:1,b:2}` vs `{b:2,a:1}`) yields two different keys → cache misses that should hit (correctness-safe but defeats the cache) OR, worse, if a caller-controlled filter object's key order is stable per-request but varies across equivalent requests, the hit rate silently collapses. Also `top_k=0` (valid per R0.1 EC-19) + empty query must key deterministically.
- **Impact:** Silent cache-miss inflation (no correctness bug, but the milestone's cost/latency win evaporates for any request carrying a `filter`).
- **Suggested fix:** T4.1: canonicalize the key by sorting object keys before hashing (a small stable-stringify, e.g. recursively sorted keys). Add `test_answer_cache_key_is_filter_key_order_independent` ({a,b} and {b,a} → same key).

## SHOULD TEST

### EC-4: `saved_latency_ms` baseline is computed from the FIRST miss — a slow cold first request poisons the savings metric
- **Affected task:** T4.2
- **Suggested test:** `test_saved_latency_ms_is_nonnegative_and_bounded` — assert `saved_latency_ms` on a hit equals the stored baseline minus the hit latency and is clamped to `>= 0` (a hit slower than the stored baseline must not record a negative saving). Keeps the M5 metric honest.

### EC-5: Embedding-cache key collision across providers/models with the same model string
- **Affected task:** T2.1
- **Suggested test:** `test_caching_embedder_key_includes_model_not_just_text` — two embedders with different `model` values for the same text produce DIFFERENT cache entries (the key is `sha256(model+content)`, namespace `emb:${model}`), so a Cohere `embed-v4.0` vector is never served for an OpenAI `text-embedding-3-small` query. Prevents a wrong-dimension/wrong-space vector hit after a provider switch.

### EC-6: Semantic cache must respect the SAME epoch namespace as the exact cache
- **Affected task:** T5.1
- **Suggested test:** `test_semantic_lookup_namespace_includes_epoch` — a semantic hit is only searched within `(workspace, collection, epoch)`; after an epoch bump, prior semantic entries are unreachable (same invalidation guarantee as the exact cache). Without this, the semantic layer could serve a pre-mutation answer the exact layer correctly invalidated.

## DOCUMENT

### EC-7: In-flight embed/answer dedup is NOT implemented — concurrent identical cold requests both compute
- **Accepted risk:** T2.1 + T4.2 concurrency tests already accept that two concurrent identical cold requests may both miss + compute (the second does not wait on the first's in-flight result). This is correctness-neutral (same content ⇒ same vector/answer) and only costs a duplicate compute on a cold race. A single-flight/in-flight-dedup map is explicitly OUT of V1 scope (YAGNI — the steady-state hit rate makes cold races rare); documented in Drawbacks. No fix needed.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T2.1 | 1 | 0 | 1 | 0 |
| T3.3 | 1 | 1 | 0 | 0 |
| T4.1 | 1 | 1 | 0 | 0 |
| T4.2 | 2 | 1 (shared EC-1) | 1 | 1 |
| T5.1 | 1 | 0 | 1 | 0 |
| T6.1 | 1 | 1 (shared EC-2) | 0 | 0 |

**Verdict:** PLAN NEEDS ADJUSTMENT — 3 MUST FIX absorb into v1.1: EC-1 (worker-completion epoch bump is authoritative), EC-2 (re-validate PG-cache hits, parse-fail → miss), EC-3 (canonicalize filter key order before hashing). The plan is otherwise strong (13/13 coverage, fail-open + invalidation + multi-tenant + semantic-gate already designed, 4 ADRs with alternatives). SHOULD-TEST EC-4/5/6 fold into existing task TDD; EC-7 documented in Drawbacks.
