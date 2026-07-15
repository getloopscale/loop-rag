# Implementation summary — v8-m4-ingest-cost-bound (ROADMAP-v8 M4)

**Date:** 2026-07-14 · **Branch:** develop · **Plan:** `knowledge-base/plans/v8-m4-ingest-cost-bound-plan.md` (SHIPPABLE 90.4)

## Goal

Make production ingest concurrency-safe under batchSize>1 (per-job extraction usage sink) and emit a measured,
fail-closed-ceilinged cost/wall-clock envelope. THIN — made the existing worker SAFE + MEASURED, no distributed tier.

## Commits

| Task | Commit | What |
|---|---|---|
| T1.1 + T2.1 + T3.1 | `0c72f72` | per-job sink + batchSize + allSettled isolation; `cache_hit_rate`; cost-envelope harness + ceiling |
| evidence | `cc922bb` | real cost-envelope audit (1.86 USD/1k) + roadmap-run |

## Phase 1 — per-job usage sink + configurable batchSize (DoD a)

- `packages/api/src/worker.ts`: the boot-time shared `extractionLastUsage` + executor + handler are now built by a
  `buildIngestHandler()` **factory** (a fresh sink per call). `setupWorker` gained `handlerFactory` + `batchSize`;
  its work callback registers `queue.work(name, { batchSize }, cb)` and, when a factory is wired, runs the batch
  via `Promise.allSettled(jobs.map(...))` with a fresh handler per job → concurrent jobs never share the sink.
- **EC-1 (per-job error isolation):** `allSettled` + rethrow an `AggregateError` only for the rejected jobs, so a
  single job's failure does not fail its healthy siblings (which stay acked). At batchSize=1 (default) this is
  byte-equivalent to the pre-M4 sequential throw.
- `parseBatchSize` (`LOOPKNOWLEDGE_INGEST_BATCH_SIZE`, default 1, fail-fast on 0/negative/fractional/non-numeric) in
  `graph-token-cap.ts`.

## Phase 2 — cache hit-rate (DoD b)

- `ExtractResult.cache_hit_rate` = `reused/(generated+reused)`, omitted (undefined, never NaN) at 0 chunks
  (conditionally spread for `exactOptionalPropertyTypes`).

## Phase 3 — cost/wall-clock envelope harness (DoD c)

- `packages/api/eval/ingest-cost-envelope.ts`: `runCostEnvelope({ measure, ceilingUsdPer1k })` with a fail-closed
  `IngestCostCeilingExceededError`; `renderEnvelopeAudit`; `main()` REUSES the dogfood harness's already-measured
  real ingest cost (Rule 9 — reads the latest `dogfood/evidence/*/run.json`, projects it via
  `envelopeFromDogfoodEvidence`, applies the NEW ceiling, writes the committed envelope audit). Avoids
  cross-package ingest plumbing (`ingestV8Corpus` is in `packages/core/eval`, not a published subpath).
- `eval:v8-m4-cost` script + `LOOPKNOWLEDGE_INGEST_USD_CEILING`.

## Wiring triad per task

| Task | (a) Caller | (b) Boundary test | (c) Runtime metric |
|---|---|---|---|
| T1.1 | `buildIngestHandler` wired into `setupWorker` boot; work callback | `worker.test.ts` race-aware isolation + sibling-failure; `graph-token-cap.test.ts` | per-job token counts observed in the isolation test |
| T2.1 | extract-stage return; consumed by pipeline/worker status | `extract-stage.test.ts` (0.5 + undefined) | `cache_hit_rate` on `ExtractResult` |
| T3.1 | `eval:v8-m4-cost` + real main() | `ingest-cost-envelope.integration.test.ts` (7, injected fakes) | committed envelope audit (1.86 USD/1k) |

## Automated proof

- core contract: **894 passed**, 0 type errors. api contract: **1377 passed**. harness integration: **7 passed**.
- api typecheck 0 errors; lint clean on all changed files (worker.ts, graph-token-cap.ts, tests, harness).
- code-quality: **PASS (100)**.

## Real-run evidence (DoD)

`eval:v8-m4-cost` against the real dogfood ingest evidence (`2026-07-13-225056-unscoped`, 9 chunks, real OpenAI)
→ committed `audits/v8-m4-ingest-cost-envelope-2026-07-14.md`: **1.8563 USD/1k chunks**, 42261/21690 tokens,
wall-clock 176243 ms, ceiling 3.0 → WITHIN budget. Fail-closed verified: ceiling 1.0 < 1.856 → typed error thrown.

## Edge cases absorbed (from `/edge-case-plan`)

- **EC-1 (MUST FIX):** `Promise.all` fails the whole batch on one job's throw → replaced with `allSettled` +
  per-job `AggregateError` (test `test_one_failed_job_does_not_fail_siblings`).
- **EC-2/EC-3 (SHOULD TEST):** partial-ingest cost on the real denominator; batchSize boundary values — both tested.
- **EC-4 (DOCUMENT):** batchSize>1 makes EXTRACTION usage-sink-safe, NOT the whole worker token-bucket — v9 scope,
  default stays 1.

## Files touched

- `packages/core/src/domain/pipeline/stages/{types.ts,extract-stage.ts,extract-stage.test.ts}`
- `packages/api/src/{worker.ts,worker.test.ts,graph-token-cap.ts,graph-token-cap.test.ts}`
- `packages/api/eval/ingest-cost-envelope.ts` (NEW) + `packages/api/tests/integration/eval/ingest-cost-envelope.integration.test.ts` (NEW)
- `packages/api/package.json` (`eval:v8-m4-cost` script)
