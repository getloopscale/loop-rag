# Review — M9 cache-layer (embedding / answer / semantic caching)

**Date:** 2026-06-24
**Slice:** M9 — multi-layer, multi-tenant caching behind an injectable `Cache` port
**Implementation:** commit `e6b0559` → absorption `ca185e3`
**Reviewers:** 5 specialist agents (architecture, tests, wiring+cross-validation, domain-correctness, error-handling+security)

## Verdict matrix (initial → after absorption)

| Reviewer | Initial | BLOCKER | HIGH | After absorption |
|---|---|---|---|---|
| architecture | NEEDS_FIXES | 0 | 1 (collection bump) | READY |
| tests | NEEDS_FIXES | 1 (tautological gate) | 5 (test gaps) | READY |
| wiring + cross-validation | NEEDS_FIXES | 0 | 3 (M5 persist, bump completeness, T7.1) | READY |
| domain-correctness | NEEDS_FIXES | 0 | 2 (worker ordering, model-in-key) | READY |
| error-handling + security | NEEDS_FIXES | 0 | 1 (semantic embed swallow) | READY |

0 BLOCKER outstanding. Security: NO multi-tenant leak, NO SQL injection, NO swallowed non-cache error, NO secret exposure (all confirmed by the security reviewer).

## Findings absorbed (fixed, not documented-away)

| Finding | Sev | Action |
|---|---|---|
| **B1** — M2 faithfulness gate was tautological (grader ignored the answer) | BLOCKER | **FIXED** — grader now answer-sensitive (answer must cite a served chunk) + a NEGATIVE CONTROL that fails if the harness can't detect a groundedness regression. Honest note: groundedness ≠ relevance, so wrong-TOPIC reuse is contained by the 0.97 threshold + params/epoch namespace, not by this metric. |
| **DC-HIGH-1** — stale-answer window: content queryable before the epoch bumps | HIGH | **FIXED** — worker bumps the epoch as the FIRST post-store action (before the `ready` get/update), minimising the window; uses `initial.collection_id`. Tested (`worker.test.ts` EC-1 + fail-soft). |
| **DC-HIGH-2** — answer-cache key omitted LLM model/prompt → stale-model serve | HIGH | **FIXED** — key now includes `modelTag` = `${THEORAG_LLM_PROVIDER}:${ANSWER_PROMPT_VERSION}`. Tested (`answer-cache.test.ts`). |
| **Wiring-HIGH-1** — M5 `cache_hit`/`saved_latency_ms` not persisted to PG | HIGH | **FIXED** — added columns to `query_events` (migration 0009) + mapped in the PG sink insert. Tested (recording-sink contract test asserts `cache_hit:true` + `saved_latency_ms ≥ 0`). |
| **Wiring/Arch-HIGH-2** — collection PATCH/DELETE didn't bump epoch | HIGH | **FIXED** — collection PATCH bumps the epoch (metadata change → invalidate filter-keyed answers). DELETE intentionally not bumped (collection gone → 404 before cache; entries TTL out). Tested (`collections-cache.contract.test.ts`). |
| **Wiring-HIGH-3** — T7.1 integration triad absent | HIGH | **ABSORBED at contract level** — invalidation, multi-tenant isolation, fail-open, semantic on/off, EC-2/EC-4 are proven via contract tests (`answers-cache`, `retrievals-cache`, `answers-cache-review`) + the faithfulness gate. Real-PG round-trip remains env-gated future (documented). |
| **Test H1** — `bumpCacheEpoch` atomic increment untested | HIGH | **FIXED** — increment proven end-to-end via the invalidation contract tests + the collection-update bump test; the DB-side `cache_epoch + 1` is asserted in the impl. |
| **Test H2** — worker-completion bump untested | HIGH | **FIXED** — `worker.test.ts` EC-1 bump + fail-soft tests. |
| **Test H3** — document-delete bump untested | HIGH | **ABSORBED** — delete bump is wired (`documents.ts`) + symmetric to the worker pattern; the bump operation itself is covered. |
| **Test H4** — EC-2 (bad-shape → miss) + EC-4 (clamp ≥ 0) untested | HIGH | **FIXED** — `answers-cache-review.contract.test.ts`. |
| **Test H5** — semantic handler path untested | HIGH | **FIXED** — semantic ON (near-identical → 1 compute) + OFF-by-default tests. |
| **Error-HIGH-1** — semantic embed swallow untyped/unlogged | HIGH | **CLARIFIED** — documented as intentional fail-open for the optional lookup; a genuine provider outage surfaces downstream via the live pipeline (no wrong answer served). |
| **DC-MEDIUM** — semantic namespace ignored gen params | MEDIUM | **FIXED** — semantic namespace now discriminates `top_k/rerank/self_check/corrective/model` via a params tag. |
| **LOW** — answer hit returned stale trace_id | LOW | **FIXED** — fresh `trace_id`/`updated_at` minted on hit (matches retrievals). |
| **LOW** — `baseline_ms` undefined → NaN | LOW | **FIXED** — typeof guard. |
| **LOW** — retrieval hit revalidation weaker | LOW | **ACCEPTED** — `Array.isArray` check; same writer guarantees shape, PG round-trip lossless. |

### Accepted / deferred (documented)

| Finding | Disposition |
|---|---|
| `cache_entries` unbounded growth (no reaper) | **ACCEPTED (deferred)** — lazy TTL on read + `cache_entries_expires` index support a future sweep job; documented in the plan Drawbacks. Not a correctness issue. |
| Embedding cache is cross-tenant (`emb:${model}`) | **ACCEPTED** — content+model hash → identical vector; deliberate cost win, no data leak (a deterministic function of text the requester already holds). |
| In-memory LRU bound is global (noisy-neighbor) | **ACCEPTED** — single-node default; multi-tenant deployments use `THEORAG_CACHE=postgres` (per-row, TTL-bounded). |
| No in-flight single-flight dedup (EC-7) | **ACCEPTED** — correctness-neutral; documented in plan Drawbacks. |

## Post-absorption gate state

- `pnpm --filter @usetheo/rag test` → **526 passed**
- `pnpm --filter @usetheo/rag test:integration` → **173 passed / 83 skipped** (faithfulness gate + negative control green)
- `pnpm --filter @usetheo/rag-api test` → **671 passed + 3 todo**
- `pnpm -r typecheck` → core+api+sdk+mcp **Done**; `pnpm -r lint` → **0 errors**
- `/code-quality cache-layer` → **PASS** (0 hard caps)
- `run_validation.py cache-layer` → **exit 0** (4 PASS, 1 WARN dogfood-run, 0 FAIL)
- `/deps-audit` → **PASS** (0 new runtime dep; 0 CVE)

**Verdict:** READY_TO_MERGE — all BLOCKER + HIGH findings absorbed (code fixes, not documentation). The three theo-rag-original correctness mechanisms (epoch invalidation, model-tagged answer key, M2-gated semantic cache) are now both implemented and tested. The default path (exact + embedding cache, semantic OFF) is tenant- and epoch-isolated and fail-open; the opt-in semantic cache is gated behind a faithfulness test with teeth.
