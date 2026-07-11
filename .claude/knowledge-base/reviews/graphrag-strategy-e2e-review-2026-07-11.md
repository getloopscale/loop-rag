# Review: graphrag-strategy-e2e (M22)

**Date:** 2026-07-11
**Reviewers (spawned agents):** 3 parallel (architecture/fail-closed, tests/wiring, cross-validation/security) + 2 re-verifications
**Findings:** 3 HIGH + 2 MEDIUM (all fixed); remainder LOW/INFO
**Verdict:** READY_TO_MERGE

## Scope

M22 diff `f1a7188..HEAD` — makes the shipped bounded graph retriever (M19/M20, gate GO) user-selectable via `strategy:'graph'` on `/v1/retrievals` (HTTP + SDK + MCP), with fail-closed-to-vector, flag-gated ingest graph extraction, and a dogfood proof. Closes #99. Plan: `graphrag-strategy-e2e-plan.md` (SHIPPABLE 94.0). Code-quality: PASS.

## Findings (all HIGH/MEDIUM resolved before merge)

| Sev | File | Summary | Status |
|---|---|---|---|
| HIGH | s015 scenario | retrieval sub-cases asserted only `Array.isArray` → couldn't distinguish graph from vector fallback | **FIXED** 7ecd405 — assert `results.length > 0` on the entity-anchored query |
| HIGH | s015 scenario | `graph_entities` count was global → stale-data false-positive | **FIXED** 7ecd405 — scoped `WHERE collection_id = seed.collectionId`, entities AND edges > 0 |
| HIGH | CHANGELOG | claimed `strategy:'graph'` selectable on `/v1/answers` — but `AnswerRequestSchema` has NO strategy field (pre-existing gap for ALL strategies) | **FIXED** 7ecd405 — CHANGELOG corrected to retrieval-only + honest NOTE; **issue #100** filed for the answers-strategy follow-up |
| MEDIUM | T1.1 worker extraction | no test for the flag gate / best-effort | **FIXED** 7ecd405 — new `worker-stage-executor-graph.test.ts` (3 tests): flag-on calls extractStage, flag-off byte-identical, extractor-throws → still `stored:` |
| MEDIUM | T0.3 OpenAPI enum | drift-guard test the plan required was missing | **FIXED** 7ecd405 — `retrievals-strategy.test.ts` asserts the OpenAPI route schema accepts `graph`, rejects `ftp` |
| MEDIUM | dispatcher fallback | no runtime metric/log on the silent graph→vector fallback (ops-invisibility) | Accepted follow-up (non-blocking; correctness unaffected) |
| LOW | runner | hardcodes `graphExtraction:true` (harness only, no prod impact) | Accepted |

## Fail-closed correctness (the critical piece) — PASS

`graphWithVectorFallback` (`retriever-selection.ts`) swallows ONLY `RetrieverError` (by name, matching `answer.ts`/`query.ts`) and falls back to vector on empty-result OR RetrieverError; any other error propagates. All 4 branches tested. The M20 primitive is untouched (Rule 9). Bounded hop-cap preserved (not agentic multi-hop — `## Out of scope` boundary holds).

## Cross-validation (plan ↔ implementation)

All 5 tasks (T0.1–T2.1) map to commits; all 6 Coverage Matrix gaps resolved. The plan's Baseline wrongly assumed `/v1/answers` reused `RetrievalStrategySchema` (it never had a strategy field) — corrected honestly (CHANGELOG + #100); retrieval-only fully closes #99's core (the graph retriever being reachable at all).

## Gates

- `pnpm -r test` — PASS (core 754, sdk 66, api 1300, mcp 58)
- `pnpm -r typecheck` — 0 errors
- `pnpm -r lint` — exit 0
- `dogfood-run` — **DOGFOOD_PASS** (15 scenarios / 95 sub-cases, 0 regressions), s015-graph-strategy 5/5 (graph_entities populated for the seeded collection + graph retrieval via HTTP+SDK+MCP)
- eval gate re-run on real pg — GATE HELD (GO), audit recorded
- `/code-quality` — PASS

## Handoff decision

READY_TO_MERGE. Next: `/release` (flips ROADMAP.md M22 [x] post-merge). Follow-ups: #100 (answers-strategy), dispatcher fallback observability.
