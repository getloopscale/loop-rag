# Edge Case Review — v8-m4-ingest-cost-bound

Date: 2026-07-14
Tasks analyzed: 3 (T1.1 per-job sink + batchSize, T2.1 cache hit-rate, T3.1 cost envelope)
Cases found: 4 (EDGE: 1, NEGATIVE: 3 | MUST FIX: 1, SHOULD TEST: 2, DOCUMENT: 1)

The load-bearing boundary is T1.1's concurrent work callback (batchSize>1 + `Promise.all`). One real
correctness bug surfaces there; the rest are boundary tests worth pinning.

## MUST FIX

### EC-1: `Promise.all` over jobs fails the ENTIRE batch when a single job throws
- **Affected task:** T1.1
- **Kind:** NEGATIVE (a failure path)
- **Family:** Concurrency / Error-handling
- **Scenario:** Under `batchSize>1`, the plan's pseudo-code is `await Promise.all(jobs.map(async job => { ...
  handler(job) }))`. If ONE job's handler throws (e.g., an OpenAI 429 on that doc's extraction), `Promise.all`
  rejects → the batch work callback throws → **pg-boss marks ALL jobs in the batch failed**, including the ones
  that already succeeded. Those succeeded docs get retried (re-extracted, re-charged) — a correctness AND cost
  bug that only appears at batchSize>1 (the whole point of M4).
- **Impact:** Duplicate work + duplicate OpenAI spend + a healthy doc marked failed. Silent under batchSize=1
  (single job), so unit tests at batchSize=1 never catch it — exactly the trap M4 must not fall into.
- **Suggested fix:** Isolate per-job errors — wrap each job in try/catch inside the `map` (or use
  `Promise.allSettled`) so a job's failure fails ONLY that job (rethrow/mark it) while siblings ack normally.
  Mirror the dogfood runner's per-job handling (`dogfood/runner.ts:274-323` already does per-job try/catch).
  Add a test: `test_one_failed_job_does_not_fail_siblings` — 2 concurrent jobs, job A throws, assert job B still
  completes + is acked.

## SHOULD TEST

### EC-2: cost envelope over a partial ingest (some docs failed mid-run)
- **Affected task:** T3.1
- **Kind:** EDGE (a valid-but-partial extreme)
- **Suggested test:** `test_cost_envelope_reports_partial_ingest_honestly` — when the harness ingests N docs but
  M<N succeed, assert the envelope reports the ACTUAL chunks_ingested + cost (not the intended N), and labels it
  partial. EDGE → the cost-per-1k is computed on the real denominator, no over/under-count.

### EC-3: batchSize env at the boundary (exactly 1, a large value)
- **Affected task:** T1.1
- **Kind:** EDGE (extremes of a valid value)
- **Suggested test:** `test_batch_size_boundary_values` — `parseBatchSize('1')===1` (the default, explicit);
  a large-but-valid value (e.g. '32') parses to 32 (resource concern is documented, not a parse error). EDGE →
  correct result at both the min and a large boundary.

## DOCUMENT

### EC-4: batchSize>1 does NOT make the token-bucket backpressure concurrency-safe
- **Kind:** NEGATIVE (a scoped-out failure mode)
- **Accepted risk:** Already stated in the plan (Drawbacks row 3 + Unresolved Q2): M4's batchSize>1 claim is
  scoped to EXTRACTION usage-sink isolation ONLY. The worker's token-bucket serialization
  (`worker.ts:431-439`) is NOT proven concurrency-safe here; enabling batchSize>1 in production without the v9
  token-bucket work could cause rate-limit bursts. Consciously deferred to v9; the env stays default=1 and is
  documented as "extraction-isolation-safe, not whole-pipeline-concurrent-safe". No fix in M4.

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T1.1 | 1 | 2 | 1 | 1 | 1 |
| T2.1 | 0 | 0 | 0 | 0 | 0 |
| T3.1 | 1 | 1 | 0 | 1 | 0 |

**Coverage check:** T1.1's concurrency boundary now has both the isolation invariant (in-plan) AND the
sibling-failure NEGATIVE case (EC-1, promoted to MUST FIX). T2.1 is a pure division (its 0-chunk NEGATIVE is
already in the plan TDD). T3.1's over-ceiling + zero-chunk NEGATIVEs are in-plan; the partial-ingest EDGE is
added as SHOULD TEST.

**Verdict:** PLAN NEEDS ADJUSTMENT — absorb EC-1 (MUST FIX: per-job error isolation) into T1.1; fold EC-2/EC-3
(SHOULD TEST) into the T3.1/T1.1 TDD.
