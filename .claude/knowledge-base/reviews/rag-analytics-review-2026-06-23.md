# Review — M5 rag-analytics (privacy-first aggregate query analytics)

**Date:** 2026-06-23
**Slice:** M5 privacy-first RAG query analytics
**Implementation:** commit `a3024f9` → absorption `3b5eb60`
**Reviewers:** 5 specialist agents (architecture, tests, cross-validation, domain/privacy, wiring)

## Verdict matrix (initial)

| Reviewer | Verdict | BLOCKER | HIGH | MEDIUM | LOW | INFO |
|---|---|---|---|---|---|---|
| architecture | READY_TO_MERGE | 0 | 0 | 0 | 3 | 6 |
| tests | **NEEDS_FIXES** | 0 | 1 | 1 | 3 | 1 |
| cross-validation | **NEEDS_FIXES** | 0 | 0 | 1 | 2 | 0 |
| domain (privacy) | READY_TO_MERGE | 0 | 0 | 2 | 3 | 5 |
| wiring | READY_TO_MERGE | 0 | 0 | 0 | 2 | 1 |

0 BLOCKER. Domain/privacy confirmed **zero raw-text leaks** — the central claim — traced end-to-end across the `QueryEvent` type, the `query_events` table, and all three call sites, with a sentinel-secret contract test. The two NEEDS_FIXES converged on one real gap (the stream emission path was untested) + a latency trade-off.

## Convergent findings + resolution (absorbed 2026-06-23 — commit `3b5eb60`)

| Finding | Sev | Reviewer(s) | Action |
|---|---|---|---|
| EC-2 stream-analytics-emit path UNTESTED — `pumpAnswerStream` `finally` emit (1 of 3 sites; most abort-prone) had no test; plan T3.1 declared `test_stream_abort_emits_at_most_once_failsoft` | HIGH (tests) + MEDIUM (cross-val F1) | tests + cross-val | **FIXED** — added 3 pump-seam tests: `test_stream_emits_once_without_question_text` (once, no question text, null tokens), `test_stream_abort_emits_at_most_once_failsoft` (abort → ≤1 emit, never throws), `test_stream_throwing_sink_never_breaks_the_pump`. |
| weak fail-soft assertion; `recordAnalyticsSafe` had no direct test; answer-path throwing-sink untested | MEDIUM (tests) + LOW (cross-val F2) | tests + cross-val | **FIXED** — added `recordAnalyticsSafe` direct unit tests (swallows a rejecting sink; no-op when undefined) + `test_throwing_sink_does_not_fail_answer`. |
| analytics INSERT awaited on the response hot path → adds DB round-trip latency to every retrieval/answer | MEDIUM (architecture) + MEDIUM (domain) | architecture + domain | **FIXED** — non-stream emits are now **fire-and-forget** (`void recordAnalyticsSafe(...)`): INSERT off the hot path; `recordAnalyticsSafe` swallows so no unhandled rejection; recording sink pushes synchronously so contract tests stay deterministic. ADR D2 refined. Stream emit stays awaited (post-SSE-flush, off critical path). |
| retention/prune query not surfaced to operators | LOW (cross-val F3 + domain) | cross-val + domain | **FIXED** — README now documents the age-based prune query. |

### Accepted / non-issues

| Finding | Disposition |
|---|---|
| domain LOW — streamed answers record NULL tokens (`generateStream` does not surface usage) | **ACCEPTED + DOCUMENTED** — in-code note + plan T1.2; non-stream answers carry the token ledger; streaming usage is a future when the provider surfaces it. |
| architecture LOW — read-time `percentile_cont` sort over a wide window | **ACCEPTED (YAGNI)** — admin-only, bounded by the documented prune + `(workspace_id, occurred_at)` index; revisit rollup when volume is measured (ADR D3). |
| wiring LOW — built SDK `dist/` stale (`analytics.summary` undefined from dist) | **ACCEPTED** — vitest resolves SDK to source (tests green); `cycle-release` rebuilds before publish. |
| cross-val — retention is documentation-only (no prune job shipped) | **ACCEPTED** — ROADMAP M5 DoD wording is "retention story **documented**"; a scheduled prune job is ops, out of slice scope. |
| domain LOW — `latency_ms` is handler-time (excludes pre-handler middleware) | **ACCEPTED + DOCUMENTED** — consistent across all 3 sites; the boundary OTel span covers edge-time. |

## Post-absorption gate state (re-run 2026-06-23)

- `pnpm --filter @usetheo/rag test` → **455**; `@usetheo/rag-api` → **629** (+3 todo); `@usetheo/rag-sdk` → **56**
- `pnpm -r typecheck` → core + api + sdk **Done**, 0 errors
- `pnpm -r lint` → all packages exit 0
- Integration (real pgvector) → **89 passed**: `query_events` persists with NO text column (verified via `information_schema.columns`), live aggregate + empty-window→zeros proven
- `run_validation.py rag-analytics` → exit 0 (5 pass / 0 fail / 2 skip); `code_quality` **PASS**; `dogfood_run` **PASS**
- Privacy invariant: no raw query/answer text in `query_events` (type + table + call-site, sentinel-secret test); `THEORAG_ANALYTICS=off` gates the DB write; zero new runtime deps

**Verdict:** READY_TO_MERGE — 0 BLOCKER; the 1 HIGH (untested stream emit) + convergent MEDIUMs + LOWs all absorbed; privacy-first claim proven end-to-end (no raw text, by schema shape); fail-soft + fire-and-forget keep analytics off the request's critical path; `GET /v1/analytics` is admin-gated, workspace-scoped, live-aggregated; token ledger surfaced via `Answer.usage`; retention documented; zero new runtime deps. The operational half of the M2 measure→improve loop is wired end-to-end.
