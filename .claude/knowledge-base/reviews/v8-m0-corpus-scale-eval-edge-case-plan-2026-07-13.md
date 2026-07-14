# Edge-Case Plan Review — v8-m0-corpus-scale-eval

Date: 2026-07-13
Plan analyzed: .claude/knowledge-base/plans/v8-m0-corpus-scale-eval-plan.md
Tasks analyzed: T1.1, T1.2, T2.1, T3.1
Edge cases found: 3 (MUST FIX: 2, SHOULD TEST: 1)

## MUST FIX

### EC-1: T3.1 metric-routing must be unit-testable WITHOUT real OpenAI ingest (DIP seam)
- **Affected task:** T3.1
- **Family:** Testability / Interpretation
- **Scenario:** The plan's `v8_scale_eval_routes_metric_by_stratum` test asserts stratum→metric routing, but if the orchestrator hard-wires the real ingest + real global retriever, that test needs real OpenAI + Postgres — making a deterministic routing assertion impossible (LLM/community non-determinism) and slow.
- **Impact:** the routing logic (the load-bearing correctness — recall for factoid, hit-rate for global) could only be exercised through a costly non-deterministic path, or not at all.
- **Suggested fix:** the orchestrator MUST take an INJECTED retrieval function (DIP, like `run-live.ts`'s injected configs) so `v8_scale_eval_routes_metric_by_stratum` runs on FAKE retrieved results (deterministic, no I/O); only `v8_scale_eval_emits_per_stratum_report` uses the real tiny fixture. Add this seam to T3.1's signature + Deep Dives.

### EC-2: The "declared cost/time budget" (DoD #3) has no concrete number
- **Affected task:** T3.1 / ADR D3
- **Family:** Coverage / Acceptance
- **Scenario:** M0 DoD #3 requires ingest "within a declared cost/time budget", but the plan declares the PATTERN (profiling) without a concrete ceiling — so "within budget" is unverifiable.
- **Impact:** the AC "within a declared cost/time budget" cannot be checked; the once-run evidence has no pass/fail line.
- **Suggested fix:** declare a concrete M0 ceiling in D3 + T3.1 AC — e.g. "the bounded-corpus ingest completes ≤ 20 min wall-clock and ≤ $5 OpenAI (recorded; a soft ceiling — exceeding it is a WARN surfaced in the report, not a hard fail, since M0 is a skeleton and M4 enforces the production ceiling)."

## SHOULD TEST

### EC-3: T1.1 title-collision — two 2Wiki docs sharing a title
- **Affected task:** T1.1
- **Suggested halt-loop checkpoint:** add a builder unit test `test_builder_mints_one_id_per_unique_title` — if two passages share a title, they must resolve to ONE stable id (or be disambiguated), else a gold supporting-fact title maps ambiguously. Assert no duplicate ids for distinct content OR documented dedup.

## Summary

| Task | Edges | MUST FIX | SHOULD TEST |
|---|---|---|---|
| T1.1 | 1 | — | 1 (EC-3) |
| T1.2 | 0 | — | — |
| T2.1 | 0 | — | — |
| T3.1 | 2 | 2 (EC-1, EC-2) | — |

**Verdict:** PLAN NEEDS ADJUSTMENT (absorb EC-1, EC-2; add EC-3 checkpoint)
