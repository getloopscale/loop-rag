# Edge Case Review — rag-analytics (M5)

Date: 2026-06-23
Tasks analyzed: 5 (T1.1, T1.2, T2.1, T3.1, T4.1)
Edge cases found: 5 (MUST FIX: 1, SHOULD TEST: 2, DOCUMENT: 2)

## MUST FIX

### EC-1: `GET /v1/analytics?since=` with a malformed date silently corrupts the window
- **Affected task:** T4.1
- **Family:** Input
- **Scenario:** A caller sends `?since=garbage` (or `?since=2026-13-99`). `new Date('garbage')` → `Invalid Date`; comparisons against it (`occurred_at >= $since`) become `NULL`/false, so the endpoint returns an empty/garbage window with a 200 — a silent wrong answer at the trust boundary.
- **Impact:** operators see "0 events" / wrong aggregates and mis-diagnose; the failure is invisible (200, not an error).
- **Suggested fix:** validate `since` at the boundary (Zod `z.string().datetime().optional()` or `Number.isNaN(Date.parse(since))` → `422 invalid_request`); default to `now-7d` only when ABSENT, never when invalid. Add to T4.1.

## SHOULD TEST

### EC-2: stream-abort must not double-emit or throw in `answers-stream.ts`
- **Affected task:** T3.1
- **Suggested test:** `test_stream_abort_emits_at_most_once_failsoft()` — when the client aborts mid-stream (AbortError), the stream-end analytics emit fires AT MOST once and never throws (the pump "never throws" contract, `answers-stream.ts:135`). Assert the sink is called ≤1× and the abort still propagates cleanly. Stream `done` carries confidence `high`/`low` only (never `medium`, baseline) — record whatever is present, null otherwise.

### EC-3: `percentile_cont` / aggregates over an empty window return NULL, not 0
- **Affected task:** T4.1
- **Suggested test:** `test_analytics_percentiles_empty_window_are_zero()` — over a workspace with zero events, `percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms)` returns SQL NULL; the endpoint must coerce to `0` (mirrors the eval-harness mean→0 discipline, EC-1 of M2). Assert `latency.p50_ms === 0` not `null`.

## DOCUMENT

### EC-4: latency measured via `Date.now()` is not asserted exactly in tests
- **Affected task:** T3.1
- **Accepted risk:** the handler measures `latency_ms = Date.now() - start`. Tests assert the FIELD is present + a non-negative number, not an exact value (real wall-clock). An injectable clock is YAGNI here (latency is observational, not a behavioral invariant); the fail-soft + no-text properties are what the tests pin. Documented.

### EC-5: integration test requires the `query_events` table to exist in the test DB
- **Affected task:** T1.1, Final Integration Validation
- **Accepted risk:** the real-pgvector integration test needs the migration applied (`db:push`/generated migration) so `query_events` exists, else it fails with "relation does not exist". The integration harness (`setupCleanDb`) applies the schema; the new table is picked up by `db:push`. Documented so the executor runs `db:push` against the test DB before the integration suite (the M4 cycle already established `LOOPKNOWLEDGE_PG_URI` + `db:push` flow).

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T1.1 | 1 | 0 | 0 | 1 (EC-5) |
| T1.2 | 0 | 0 | 0 | 0 |
| T2.1 | 0 | 0 | 0 | 0 |
| T3.1 | 2 | 0 | 1 (EC-2) | 1 (EC-4) |
| T4.1 | 2 | 1 (EC-1) | 1 (EC-3) | 0 |

**Verdict:** PLAN NEEDS ADJUSTMENT — 1 MUST FIX (EC-1 malformed `?since=` → 422 boundary validation). EC-2/EC-3 add tests pinning stream-abort fail-soft + empty-window-zeros; EC-4/EC-5 are documented accepted risks. Absorb EC-1 into T4.1 + add EC-2/EC-3 tests, then re-score.
