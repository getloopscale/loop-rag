# Review: v8-m4-ingest-cost-bound

**Date:** 2026-07-14
**Reviewers (spawned agents):** 3 — concurrency+wiring, cross-validation, tests
**Findings:** 1 BLOCKER, 1 HIGH, 1 MEDIUM (all FIXED), several INFO
**Verdict:** READY_TO_MERGE (after fixes)

## Why this review mattered

The concurrency reviewer, briefed to hunt the subtle bug, **traced the installed `pg-boss@10.4.2` source** and
found a real BLOCKER my own tests could not surface (they invoke the callback directly, never routing through
pg-boss's `complete/fail`). This is exactly the class of defect a rigorous review exists to catch.

## Findings + resolutions

| ID | Sev | Finding | Resolution |
|---|---|---|---|
| CONC-M4-01 | BLOCKER | pg-boss v10 completes a batch ALL-OR-NOTHING (`fail(name, jobIds, err)` over the WHOLE batch on any throw); with ingest `retryLimit:0` a failure is terminal. My `allSettled`+`AggregateError` did NOT achieve per-job retry — the comment + test claimed "siblings stay acked / pg-boss retries only failures", which is FALSE. | FIXED — rewrote the callback comment to state the real pg-boss semantics; reframed batchSize>1 as an opt-in THROUGHPUT knob (concurrent EXECUTION + per-job sink), NOT a per-job-retry mechanism; true per-job completion deferred to v9; renamed the test to `test_all_handlers_run_before_the_batch_surfaces_an_aggregate_error` (asserts the execution-isolation half honestly). |
| CONC-M4-02 | HIGH | The token bucket accidentally became per-job (moving `buildDefaultStageExecutor` inside `buildIngestHandler` → `defaultBucket` per call): rate ceiling × N at batchSize>1 AND non-byte-identical at batchSize=1 (backpressure no longer shared). | FIXED — `buildDefaultStageExecutorDeps` gained an optional `tokenBucket`; the worker builds ONE `sharedTokenBucket = defaultBucket(env)` at boot and injects it into every per-job executor. Backpressure is shared again; api contract 1377 green. |
| XV-1 | MEDIUM | `cache_hit_rate` had zero production consumer (compute+test only) — DoD-3 "reported" unmet at runtime; wiring pillar-c overclaimed. | FIXED — emitted as `graph_extraction_llm_cache_hit_rate` in the existing `[graph-extract-llm] extracted` structured log (worker-stage-executor.ts), alongside `_generated`/`_reused`/`_tokens`. |

## INFO / accepted

- CONC-M4-04 (INFO): the core sink isolation IS correct — each factory call creates a fresh `extractionLastUsage`;
  only the pool (correct) + stateless repos are shared. Confirmed by the reviewer's trace.
- XV-2 (INFO): the cost harness `main()` reuses the latest dogfood `run.json` (a real measured ingest) rather
  than freshly ingesting T docs — accepted Rule-9 reuse, honestly disclosed.
- CONC-M4-03 (was MEDIUM): no integration test drives the real pg-boss `onFetch` batch-fail path. Accepted — the
  batch semantics are now documented honestly + batchSize defaults to 1 (the safe path); a real-pg-boss batch
  test is a v9 concern when true per-job completion is built. Logged, not a blocker given default-1 posture.

## Cross-validation summary (verified by re-running)

- core **894** + api contract **1377** + harness **7** green; typecheck 0 errors; lint clean on changed files.
- Real evidence audit numbers reproduce EXACTLY against the source dogfood `run.json` (chunks 9, tokens
  42261/21690, 1.8563 USD/1k, wall-clock 176243) — no Rule-3 fabrication.
- Coverage Matrix 6/6; edge cases EC-1/EC-2/EC-3 absorbed with asserting tests.

## Tests summary

- The isolation test genuinely distinguishes isolated-from-shared sinks (sinks[0]=111 / sinks[1]=222 — a shared
  sink would last-write 222 and fail the assertion). Typed-error oracles throughout. Deterministic (no real
  OpenAI/Postgres/pg-boss). No `.only`/`.skip` leaks.

## Handoff decision

**READY_TO_MERGE** (all BLOCKER/HIGH/MEDIUM fixed) → `/release` rc.80 when the PR chain unblocks (blocked on #114).
The honest posture: M4 ships per-job extraction-sink safety + shared backpressure + a fail-closed cost envelope;
batchSize>1 is opt-in throughput with documented pg-boss all-or-nothing semantics, default 1.
