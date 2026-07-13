# Review: v7-m5-fallback-observability

**Date:** 2026-07-12
**Reviewer:** independent fresh-eyes agent (adversarial)
**Verdict:** READY_TO_MERGE
**Findings:** 0 BLOCKER, 0 HIGH, 0 MEDIUM, 1 INFO + 1 LOW (non-blocking)

## Outcome

ROADMAP-v7 M5 (fallback observability + router-decision trace) is a **complete, honest, wired real build**.
The dispatcher's previously-silent `graph`/`global` → `vector` retriever fallback is now observable across ALL
three surfaces (`/v1/retrievals`, `/v1/answers`, `/v1/answers/stream`), the router-decision trace is on the
response, and three dashboard counters aggregate on `/v1/analytics`. Implemented over commits b335c3c (P1a
dispatcher hook), 08bc4e5 (P1b/2/3 metering + trace + counters), 7670753 (P1c answer-path via the core port).

## DoD verification (all 4 met)

| DoD | Status | Evidence |
|---|---|---|
| Every global→vector fallback emits a structured log/metric with a reason + every answer carries a router-decision trace | ✅ | retriever fallback metered with `retriever_empty`/`retriever_error` (distinct from M0 `classifier_error`) on `query_router_fallback` + `query_router_fallback_reason` + `retriever_fallback` log; `router` trace on the response; answer + stream covered via the core `Retriever.retrieve(params, onFallback?)` port + `QueryOptions.onRetrieverFallback` |
| Dashboard counter set (per-class volume, fallback rate, auto-global success rate) | ✅ | `aggregate()` `count(*) filter` with SAFE ratios (no divide-by-zero); real-PG integration test derives the counts (no stale-literal collusion) |
| Fail-closed holds + VISIBLE (ADR-M5-3) | ✅ | `graphWithVectorFallback` still returns vector on empty/`RetrieverError`; generic error still propagates (the #100 contract); observability purely additive |
| Wiring triad: caller + integration test asserting metric + trace on a forced fallback | ✅ | `app.ts` injects logger + classifier; 16 contract tests force empty/erroring stubs through the real dispatcher + handlers, assert metric + reason + trace + byte-identity-off + privacy |

## Honest constraint (verified sound, not a hidden gap)

On `/v1/answers/stream` the retriever fallback is **metered on the analytics event** (asserted by
`test_stream_retriever_fallback_records_metric_and_reason`) but CANNOT appear in the `X-Router-Trace` header —
SSE headers commit before the streaming body (before retrieval runs inside `pipeline.answerStream`), an HTTP
ordering law, not a metering gap. The DoD requires "emits a log/metric" — the metric fires for the stream, so
the DoD is genuinely satisfied. The reviewer independently confirmed the header-precedes-body reasoning is
physically true.

## Quality gates

- `pnpm --filter looprag typecheck` = 0; `pnpm --filter looprag-api typecheck` = 0.
- Both packages lint clean (no new warnings).
- Core suite: 850 → 853 (+3); API suite: 1369 → 1372 (+3); 0 failures, 0 regressions.
- Privacy-clean: raw query never reaches the trace/log/metric (asserted `.not.toContain` on event/log/trace).
- Byte-identical when `LOOPKNOWLEDGE_QUERY_ROUTER`/`LOOPKNOWLEDGE_ANALYTICS` off (asserted).
- No test weakened/skipped; no `main` commits; no Co-Authored-By.

## Findings (non-blocking)

- **INFO** — the intermediate commit 08bc4e5's CHANGELOG said "wired on /v1/retrievals only"; the as-merged CHANGELOG (after P1c) correctly reads "all three surfaces" with the SSE caveat documented. The final artifact is accurate.
- **LOW** — `DispatchingRetriever = Retriever` is a documentation-only alias (no extra compile-time guarantee). Acceptable — the observer arg is optional-by-design.

## Spawned agents (audit trail)
- Implementation subagent (P1b/2/3 + P1c gap-closure after the coordinator flagged the answer-path DoD gap).
- Independent fresh-eyes reviewer (adversarial; re-ran typechecks + the M5 test file; verified the SSE constraint + privacy + byte-identity).

## Handoff decision
READY_TO_MERGE — close M5 (checkbox flip + roadmap-run) and advance to M6.
