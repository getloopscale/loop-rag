---
slug: v8-m4-ingest-cost-bound
milestone_id: M4
created_at: 2026-07-14
goal: Make production ingest concurrency-safe under batchSize>1 and emit a measured cost/wall-clock envelope.
---

# Plan: v8 M4 — Corpus-scale ingest throughput + cost bound

> **Version 1.0** — Close the three M4 gaps the Explore baseline found: (a) the production worker shares one
> `extractionLastUsage` sink → a race under batchSize>1; (b) `ExtractResult` exposes raw `generated`/`reused`
> counters but no computed cache hit-rate; (c) no cost/wall-clock envelope exists outside the dogfood harness.
> THIN: make the existing worker SAFE + MEASURED, do not build a distributed tier.

## Goal

> "Enable production corpus-scale ingest to run concurrency-safe under batchSize>1 with a measured cost
> envelope, so that concurrent extraction never cross-contaminates token accounting AND a USD-per-1k-chunks +
> wall-clock figure is emitted, measured by `worker` per-job-sink isolation tests + a `cache_hit_rate` field +
> a committed ingest-cost envelope audit, all green."

## Context

ROADMAP-v8 M3 (ADR 0006) decided CONDITIONAL GO → M4 executes the thin GO-path. The Explore baseline
(`v8-M4` roadmap-run) found the production worker (`packages/api/src/worker.ts:784`) creates ONE
`extractionLastUsage = { total: 0 }` at boot and shares it across every job (line 820) — safe only because the
worker is deliberately sequential (batchSize=1, `worker.ts:428-443`). `extract-stage.ts:88-91` documents the
contract: "A future batchSize>1 MUST switch to a per-call usage sink before sharing an extractor across docs."
The v8 dogfood runner already PROVED the per-job fix (`dogfood/runner.ts:274-323`: a fresh handler + sink per
job under `batchSize:4` + `Promise.all`). Metering (`dogfood/metering.ts`) + pricing (`dogfood/pricing.ts`) +
`costPer1kChunks` (`dogfood/_helpers/gqsr.ts:28-35`) exist but only in the dogfood harness. M4 productionizes
the proven safety pattern, adds the cache hit-rate, and measures the cost/wall-clock envelope.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/api/src/worker.ts` | ~860 | (worker) | The production pg-boss ingest worker; shared `extractionLastUsage` sink at boot (784), sequential work loop (428-443) | The sequential default (batchSize=1) stays the default; token-bucket + status re-fetch assume ≤1 doot per invocation unless per-job isolation is proven |
| `packages/core/src/domain/pipeline/stages/extract-stage.ts` | ~140 | (v6 M1) | LLM extraction stage; per-chunk `lastUsage` reset (92); cache get/put (73-105); `generated`/`reused` counters | The fail-closed token-cap halt + the cache idempotency stay; `lastUsage` reset semantics unchanged |
| `packages/core/src/domain/pipeline/stages/types.ts` | ~80 | (v6 M1) | `ExtractResult` type (63-74) with `generated`/`reused`/`tokensUsed`/`halted` | Existing fields unchanged (additive only) |
| `packages/core/src/domain/pipeline/stages/extract-stage.test.ts` | ~294 | (v6 M1) | Extract-stage unit tests (cache, cap) | Existing tests stay green |
| `packages/api/src/worker.test.ts` | ~720 | (worker) | Worker unit tests (status, fencing) | Existing tests stay green |
| `packages/api/eval/ingest-cost-envelope.ts` (NEW) | 0 | — | (the cost/wall-clock measurement harness) | — |
| `packages/api/tests/integration/eval/ingest-cost-envelope.integration.test.ts` (NEW) | 0 | — | (harness wiring test, injected fakes) | — |

Every file in a task `#### Files to edit` appears here.

### Current callers / dependents

- **Symbol:** `extractionLastUsage` (the shared sink) in `worker.ts:784` — read at `worker.ts:820` (threaded into
  `buildDefaultStageExecutor`), written by the extractor `onUsage` callback (792-793). No external caller.
- **Symbol:** `ExtractResult` in `types.ts:63-74` — produced by `extract-stage.ts`, consumed by the pipeline
  orchestrator + the worker's stage-status recording. Adding an optional field is backward-compatible.
- **Symbol:** `meteringEmbedder` / `meteringLlmProvider` / `costUsd` / `costPer1kChunks` — currently in
  `packages/api/dogfood/` (metering.ts, pricing.ts, _helpers/gqsr.ts); consumed by `dogfood/runner.ts`. The M4
  harness reuses them (Rule 9) — no reimplementation.
- **External (public API consumed by other repos):** no — worker + stages are internal.

### Domain glossary

- **usage sink** — a `{ total: number }` mutable ref the extractor's `onUsage` callback writes the last LLM
  call's token count into, so the stage can meter it. Shared-at-boot today; per-job under batchSize>1.
- **cost envelope** — the measured (USD-per-1k-chunks, wall-clock ms) figure for ingesting T docs, plus the
  declared ceiling it must stay under.
- **cache hit-rate** — `reused / (generated + reused)`: the fraction of chunks served from the extraction
  sha-cache (zero LLM) vs freshly extracted.

### Architecture boundaries affected

Per `rules/architecture.md`: the per-job sink change is at the **composition root** (`worker.ts` — where
concretes are wired), not in the domain stage. The `cache_hit_rate` is a pure additive field on a domain type.
The cost harness is an application-layer measurement tool (`packages/api/eval/`), reusing dogfood metering — no
new DIP boundary crossed; the domain `extract-stage.ts` stays infra-free.

## Prior Art & Related Work

- **Internal proof (the pattern to productionize):** `packages/api/dogfood/runner.ts:274-323` — the per-job
  `buildHandler()` with a fresh `extractionLastUsage` per job under `batchSize:4` + `Promise.all`. The v8
  dogfood H1 fix that this milestone lifts into production.
- **Internal contract:** `packages/core/src/domain/pipeline/stages/extract-stage.ts:88-91` — the documented
  "batchSize>1 MUST switch to a per-call usage sink" requirement M4 closes.
- **Internal metering (reused, Rule 9):** `packages/api/dogfood/metering.ts` (meteringEmbedder /
  meteringLlmProvider), `pricing.ts` (costUsd), `_helpers/gqsr.ts:28-35` (costPer1kChunks).
- **Internal fail-fast contract:** `packages/api/src/graph-token-cap.ts:18-27` (`parseTokenCap`) — the
  cost-ceiling env parsing M4's ceiling reuses.
- **Roadmap:** `ROADMAP-v8.md § M4` (DoD + THIN constraint), `§ Hard constraints` (cost posture: opt-in,
  sha-cached, cost-ceilinged fail-closed, metered), ADR `0006` (the GO branch).

## Objective

- [ ] The production worker's extraction usage sink is PER-JOB (created inside the work callback), so concurrent jobs never cross-write token counts — asserted by a race-aware isolation test.
- [ ] The worker batchSize is configurable via env (default 1 — no behavior change unless opted in), so batchSize>1 is SAFE when enabled.
- [ ] `ExtractResult` exposes a computed `cache_hit_rate` — asserted by an extract-stage unit test.
- [ ] A committed ingest-cost envelope (USD-per-1k-chunks + wall-clock) is emitted by a measurement harness, with a declared fail-closed cost ceiling.
- [ ] Wiring triad: the per-job sink is exercised by an integration test; the cost harness writes a committed audit; the hit-rate + cost metrics are observed.

## ADRs

### D1 — Per-job usage sink built inside the work callback (mirror the proven dogfood pattern)

- **Decision:** Move the extraction `onUsage` sink from a boot-time shared ref into the per-job work callback, so
  each concurrent job gets its own `{ total: 0 }` — identical to the dogfood runner's proven per-job
  `buildHandler()`. Make batchSize configurable (env `LOOPKNOWLEDGE_INGEST_BATCH_SIZE`, default 1, parsed fail-fast via
  the existing `parseTokenCap`-style validator).
- **Rationale:** Closes the `extract-stage.ts:88-91` contract with the LEAST invasive change — the domain stage
  is untouched; only the composition root's wiring moves the sink per-job. Reuses the dogfood-proven shape (Rule
  9 — do not invent a new concurrency mechanism). Default batchSize=1 preserves the current sequential behavior
  (token-bucket + status re-fetch invariant) — batchSize>1 is opt-in and now SAFE.
- **Alternatives considered:** **Keep the shared sink + a mutex around extraction.** REJECTED — a mutex
  serializes concurrent extraction (defeating the point of batchSize>1) and adds a lock the dogfood pattern
  already avoids by isolation. **Flip production to batchSize>1 by default.** REJECTED — the worker comment
  (`worker.ts:431-439`) documents the token-bucket + status-refetch assume one doc; flipping the default is
  out of scope (v9 horizontal scale). M4 makes it SAFE + opt-in, not default.
- **Consequences:** Enables safe batchSize>1 ingest. Constrains the sink to be built per-job (a small wiring
  change in the work callback). No domain-layer change.

### D2 — Cost/wall-clock envelope as a committed measurement harness, not production-worker instrumentation

- **Decision:** Measure the cost envelope with a dedicated harness (`packages/api/eval/ingest-cost-envelope.ts`)
  that ingests T docs through the REAL pipeline with the reused dogfood metering wrappers and writes a committed
  audit (USD-per-1k-chunks, tokens, wall-clock), gated by a declared fail-closed ceiling. Do NOT instrument the
  hot production worker path with always-on metering.
- **Rationale:** The DoD is "measured + committed" — a reproducible harness (mirroring the v8 M0-M2 eval
  drivers) satisfies it without adding always-on cost overhead to every production ingest. Reuses the dogfood
  metering (Rule 9). THIN — a measurement tool, not a production telemetry subsystem.
- **Alternatives considered:** **Always-on production cost telemetry.** REJECTED — adds tokenizer overhead to
  every ingest for a measurement the DoD wants "committed" once; a telemetry subsystem is beyond THIN.
- **Consequences:** The envelope is reproducible + committed. Constrains cost visibility to on-demand harness
  runs (acceptable for the v8 "measure the scale cost" goal); production always-on telemetry is a v9 option.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Moving the sink per-job could regress the sequential path if wired wrong | High | A race-aware isolation test (2 concurrent jobs → isolated token counts) + the existing sequential worker tests stay green | author |
| The cost harness makes real OpenAI calls (cost + time) | Medium | Injected-fake unit test for the harness logic (zero OpenAI); the real run is on-demand, bounded by V8_MAX_DOCS + the fail-closed ceiling | author |
| batchSize>1 opt-in could be enabled without the token-bucket being concurrency-safe | Medium | Default stays 1; the env is documented as "safe for extraction isolation; token-bucket serialization is a separate v9 concern" — the plan does NOT claim the token-bucket is concurrent-safe | author |

## Unresolved Questions

- Q1 — What is the declared cost ceiling (USD per 1k chunks) for the v8 scale corpus? Set from the measured
  envelope's first run + a margin; recorded in the audit. The harness fails closed if a run exceeds it.
- Q2 — Does the token-bucket backpressure (`worker.ts`) need to be made concurrency-safe for batchSize>1 to be
  truly production-safe end-to-end? OUT OF SCOPE for M4 (extraction-isolation only); flagged for v9. M4's
  batchSize>1 claim is scoped to EXTRACTION usage-sink isolation, not the whole worker pipeline.

## Dependency Graph

```
Phase 1 (per-job sink + batchSize env) ──▶ Phase 3 (cost envelope harness)
Phase 2 (cache hit-rate) ──────────────────▶ Phase 3
Phase 1 ∥ Phase 2 (independent) ; both feed Phase 3 ; then Final: Integration Validation
```

Phase 1 and Phase 2 are independent (different files). Phase 3 reports the hit-rate (P2) alongside cost (needs P1's safe worker for the scale run).

---

## Phase 1: Per-job usage sink + configurable batchSize (DoD a)

**Objective:** Make the production worker's extraction usage sink per-job and batchSize configurable, proven by a race-aware isolation test.

### T1.1 — Per-job sink in the work callback + `LOOPKNOWLEDGE_INGEST_BATCH_SIZE` env

#### Objective
Move `extractionLastUsage` from the boot-time shared ref into the per-job work callback; parse an optional
batchSize env (default 1) fail-fast; keep the sequential default behavior byte-identical.

#### Why this step (action + reasoning)

1. **What this step does** — builds a fresh `{ total: 0 }` extraction usage sink (and the per-job executor that
   reads it) inside the `queue.work` callback per job, and reads `LOOPKNOWLEDGE_INGEST_BATCH_SIZE` (default 1) to set
   the pg-boss `batchSize` WorkOption.
2. **Why it is necessary now** — the shared sink (`worker.ts:784`) races under batchSize>1; the extract-stage
   contract (`:88-91`) mandates a per-call sink before concurrency; the dogfood runner already proved the shape
   (D1). This is the load-bearing DoD (a).

#### Evidence
- Shared sink today: `worker.ts:784` (`const extractionLastUsage = { total: 0 }`), read `:820`, written `:792-793`.
- Sequential work loop: `worker.ts:428-443` (default batchSize=1, for-of).
- Proven per-job pattern: `dogfood/runner.ts:274-323`.
- Env fail-fast precedent: `graph-token-cap.ts:18-27` (`parseTokenCap`).

#### Files to edit
```
packages/api/src/worker.ts — build the extraction usage sink + executor per job in the work callback; read LOOPKNOWLEDGE_INGEST_BATCH_SIZE (default 1); reuse parseTokenCap-style validation
packages/api/src/worker.test.ts — RED: race-aware isolation test (two concurrent jobs → isolated token counts)
```

#### Deep file dependency analysis
- `worker.ts` today wires `extractionLastUsage` once at boot (784) and threads it into the shared executor (820).
  The change: create the sink + executor per job invocation (mirroring dogfood). Downstream: the extract-stage
  reads `deps.lastUsage` — unchanged (it still gets a sink, just a per-job one).
- `worker.test.ts` gains a concurrency test; existing status/fencing tests stay green.

#### Deep Dives
- **Invariant preserved:** default batchSize=1 → jobs.length===1 → behavior byte-identical to today (the per-job
  sink for a single job is equivalent to the shared sink). Only batchSize>1 changes behavior — and then safely.
- **Isolation mechanism:** each job's closure owns its `{ total: 0 }`; the extractor's `onUsage` writes into the
  job-local ref; two concurrent jobs never touch the same ref. This is the dogfood-proven isolation.

#### Pseudo-code / Signatures
```pseudocode
batchSize = parseBatchSize(process.env.LOOPKNOWLEDGE_INGEST_BATCH_SIZE)  -- default 1, fail-fast (reuse parseTokenCap shape)
queue.work(JOB, { batchSize }, async (jobs) => {
  -- EC-1: per-job error isolation — one job's failure MUST NOT fail its siblings.
  const settled = await Promise.allSettled(jobs.map(async (job) => {
    const usageSink = { total: 0 }               -- PER JOB (was shared at boot)
    const executor = buildDefaultStageExecutor({ ..., extractionLastUsage: usageSink })
    const handler = createIngestJobHandler({ ..., executeStage: executor })
    await handler({ id: job.id, data: job.data })
  }))
  -- rethrow ONLY if a job failed, and only that job's error (pg-boss fails just the rejected ones);
  -- succeeded siblings are already acked by the handler. Preserve the batchSize=1 behavior exactly.
  const failed = settled.filter(s => s.status === 'rejected')
  if (failed.length > 0) throw new AggregateError(failed.map(f => f.reason), `${failed.length}/${jobs.length} ingest jobs failed`)
})
```
> EC-1 note: under `batchSize=1` (default), `jobs.length===1` so `allSettled` + the single-failure rethrow is
> byte-equivalent to the current sequential throw — no behavior change on the default path. The isolation only
> matters at `batchSize>1`, which is exactly where the naive `Promise.all` would have failed healthy siblings.

#### Tasks
1. Add `parseBatchSize` (reuse/extend `parseTokenCap` validation) + read the env.
2. Move the sink + executor + handler build into the per-job map in the work callback.
3. Keep default batchSize=1; verify existing worker tests green.

#### TDD
```
RED:  test_concurrent_jobs_have_isolated_usage_sinks — two jobs extract concurrently; each job's recorded extraction tokens equal ITS OWN chunk's tokens, never the other's (no cross-write) (FAILS: shared sink races)
RED:  test_one_failed_job_does_not_fail_siblings — (EC-1) 2 concurrent jobs, job A's handler throws; assert job B still completes + is acked, and the batch surfaces an AggregateError naming only the failed job (FAILS: Promise.all fails the whole batch)
RED:  test_batch_size_env_defaults_to_one_and_fails_fast_on_garbage — parseBatchSize(undefined)===1; parseBatchSize('0'|'-1'|'x') throws typed
RED:  test_batch_size_boundary_values — (EC-3) parseBatchSize('1')===1; parseBatchSize('32')===32 (large-but-valid parses, resource concern documented not rejected)
GREEN: implement per-job sink + per-job error isolation (allSettled) + parseBatchSize
REFACTOR: extract the per-job build into a small named factory if it clarifies
VERIFY: cd packages/api && pnpm test worker
```

#### Concurrency tests

- **race / atomic-counter invariant:** `test_concurrent_jobs_have_isolated_usage_sinks` — N=2 concurrent jobs
  run via `Promise.all` over injected fake extractors whose `onUsage` emits job-distinct token counts; assert
  each job's metered `tokensUsed` equals its OWN value (no lost-update / cross-write). This is a race-aware
  test (parallel Promise.all, per-job atomic-counter isolation); single-thread TDD cannot catch the shared-ref
  race. Deterministic (injected fakes, no real OpenAI/pg-boss).

#### Acceptance Criteria
- [ ] `test_concurrent_jobs_have_isolated_usage_sinks` green — 2 concurrent jobs, isolated token counts.
- [ ] `test_batch_size_env_defaults_to_one_and_fails_fast_on_garbage` green.
- [ ] `cd packages/api && pnpm test worker` exits 0 (existing worker tests still green).
- [ ] `pnpm lint` exits 0 on the changed files.
- [ ] `wc -l packages/api/src/worker.ts` returns ≤ 900 (kept under budget).

#### DoD
- [ ] `cd packages/api && pnpm test` green; `pnpm typecheck` 0 errors; `pnpm lint` 0 warnings.
- [ ] CHANGELOG `[Unreleased]` updated.

---

## Phase 2: Cache hit-rate field (DoD b)

**Objective:** Expose `cache_hit_rate` on `ExtractResult`, proven by a unit test.

### T2.1 — Add computed `cache_hit_rate` to `ExtractResult`

#### Objective
Add an optional `cache_hit_rate` field = `reused / (generated + reused)` (undefined when 0 chunks processed),
computed in `extract-stage.ts`.

#### Why this step (action + reasoning)

1. **What this step does** — computes the cache hit-rate from the existing `generated`/`reused` counters and
   returns it on `ExtractResult`.
2. **Why it is necessary now** — DoD (b) wants the hit-rate REPORTED; the raw counters exist (`types.ts:67-68`)
   but callers must hand-compute the ratio. A computed field is the observable.

#### Evidence
- Counters: `extract-stage.ts:62-65` (`generated`, `reused`), returned via `ExtractResult` (`types.ts:63-74`).

#### Files to edit
```
packages/core/src/domain/pipeline/stages/types.ts — add `cache_hit_rate?: number` to ExtractResult
packages/core/src/domain/pipeline/stages/extract-stage.ts — compute reused/(generated+reused); undefined when 0
packages/core/src/domain/pipeline/stages/extract-stage.test.ts — RED: hit-rate cases
```

#### Deep file dependency analysis
- `ExtractResult` is consumed by the pipeline orchestrator + worker status recording; an OPTIONAL additive field
  is backward-compatible (no caller breaks).
- `extract-stage.ts` already computes `generated`/`reused`; the new field is a pure division at the return site.

#### Deep Dives
- **Edge case (division):** 0 chunks (generated+reused===0) → `cache_hit_rate` undefined (never NaN / div-by-0).
- **Invariant:** existing `generated`/`reused`/`tokensUsed`/`halted` fields unchanged.

#### Pseudo-code / Signatures
```pseudocode
const total = generated + reused
return { ..., generated, reused, cache_hit_rate: total > 0 ? reused / total : undefined }
```

#### Concurrency tests

(none — single-threaded)

#### Tasks
1. Add the field to the type.
2. Compute it at the extract-stage return.
3. Tests.

#### TDD
```
RED:  test_cache_hit_rate_is_reused_over_total — 1 miss + 1 hit → cache_hit_rate === 0.5
RED:  test_cache_hit_rate_undefined_when_no_chunks — 0 chunks → cache_hit_rate === undefined (no NaN)
GREEN: compute the field
REFACTOR: None expected
VERIFY: cd packages/core && pnpm exec vitest run --config vitest.contract.config.ts extract-stage
```

#### Acceptance Criteria
- [ ] `test_cache_hit_rate_is_reused_over_total` green (0.5 for 1 hit + 1 miss).
- [ ] `test_cache_hit_rate_undefined_when_no_chunks` green (undefined, not NaN).
- [ ] `cd packages/core && pnpm test` exits 0; existing extract-stage tests green.
- [ ] `pnpm lint` exits 0 on the changed files.

#### DoD
- [ ] `pnpm test` green; 0 type errors; 0 lint warnings.
- [ ] CHANGELOG `[Unreleased]` updated.

---

## Phase 3: Cost/wall-clock envelope harness (DoD c)

**Objective:** A measurement harness that ingests T docs through the real pipeline with reused metering, emits a committed cost/wall-clock audit, and fails closed above a declared ceiling.

### T3.1 — `ingest-cost-envelope.ts` harness + injected-fake test

#### Objective
Build `packages/api/eval/ingest-cost-envelope.ts` that ingests the committed v8 corpus with the reused dogfood
metering wrappers, computes USD-per-1k-chunks + wall-clock, writes a dated audit + committed JSON, and throws
(fail-closed) when the cost exceeds `LOOPKNOWLEDGE_INGEST_USD_CEILING`.

#### Why this step (action + reasoning)

1. **What this step does** — a measurement harness (like the v8 M0-M2 eval drivers) with an INJECTED `measure`
   seam so the aggregation + ceiling logic is unit-testable with zero OpenAI/Postgres; the real `main()` wires
   the dogfood metering + the real pipeline over the committed corpus.
2. **Why it is necessary now** — DoD (c)/(a-cost) requires a "declared cost ceiling + wall-clock, measured +
   committed"; a reproducible harness satisfies it without always-on production overhead (D2).

#### Evidence
- Reused metering: `dogfood/metering.ts` (meteringEmbedder/meteringLlmProvider), `pricing.ts` (costUsd),
  `_helpers/gqsr.ts:28-35` (costPer1kChunks).
- Ceiling fail-fast precedent: `graph-token-cap.ts:18-27`.
- Corpus: `packages/core/eval/datasets/v8-scale/` (committed 2Wiki slice + Operation Dulce).

#### Files to edit
```
packages/api/eval/ingest-cost-envelope.ts (NEW) — the harness (injected `measure` seam) + main()
packages/api/tests/integration/eval/ingest-cost-envelope.integration.test.ts (NEW) — RED: aggregation + fail-closed ceiling via injected fakes
packages/api/package.json — add `eval:v8-m4-cost` script
```

#### Deep file dependency analysis
- New harness in `packages/api/eval/` (application layer); reuses dogfood metering (no reimplementation, Rule 9).
- The injected `measure(size)` seam mirrors the v8 M2 driver's `measureAt` — the pure aggregation + ceiling
  logic is unit-testable; `main()` is the impure composition root.

#### Deep Dives
- **Fail-closed ceiling:** if `costPer1kChunks > LOOPKNOWLEDGE_INGEST_USD_CEILING`, `runCostEnvelope` throws a typed
  error (never silently exceeds) — mirrors the extract-stage fail-closed cap.
- **Envelope fields:** `{ chunks_ingested, tokens_in, tokens_out, cost_usd, cost_per_1k_chunks, wall_clock_ms,
  ceiling_usd_per_1k, within_ceiling }`.
- **Edge case:** 0 chunks → `cost_per_1k_chunks` null (reuse `costPer1kChunks` which returns null).

#### Pseudo-code / Signatures
```pseudocode
runCostEnvelope(deps: { measure: () => Promise<Envelope>, ceilingUsdPer1k: number }): Promise<EnvelopeResult>
  env = await deps.measure()
  within = env.cost_per_1k_chunks === null || env.cost_per_1k_chunks <= deps.ceilingUsdPer1k
  if (!within) throw new IngestCostCeilingExceededError(env.cost_per_1k_chunks, deps.ceilingUsdPer1k)
  return { ...env, within_ceiling: within }
```

#### Concurrency tests

(none — single-threaded)

The harness aggregation is pure/single-threaded; the concurrent ingest it drives is covered by Phase 1's race-aware isolation test.

#### Failure scenarios (external I/O)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| OpenAI (LLM/embed, via harness) | cost exceeds ceiling | injected `measure` returns cost_per_1k > ceiling | `runCostEnvelope` throws `IngestCostCeilingExceededError` (fail-closed), no committed "within budget" claim |
| OpenAI (LLM/embed) | zero chunks (empty corpus) | injected `measure` returns chunks_ingested=0 | `cost_per_1k_chunks` null; within_ceiling true (vacuous); no div-by-zero |

#### Tasks
1. RED: harness aggregation + fail-closed ceiling test via injected `measure`.
2. GREEN: `runCostEnvelope` + `renderEnvelopeAudit` + `main()` (reuse dogfood metering, real pipeline).
3. Add the `eval:v8-m4-cost` script.

#### TDD
```
RED:  test_cost_envelope_within_ceiling_returns_result — injected measure under ceiling → within_ceiling true, fields present
RED:  test_cost_envelope_over_ceiling_fails_closed — injected measure over ceiling → throws IngestCostCeilingExceededError with the two figures
RED:  test_zero_chunks_null_cost_per_1k — chunks=0 → cost_per_1k null, no NaN, within true (vacuous)
RED:  test_cost_envelope_reports_partial_ingest_honestly — (EC-2) injected measure reports M<N chunks succeeded; cost_per_1k computed on the REAL denominator (actual chunks_ingested), labeled partial
GREEN: implement runCostEnvelope + renderEnvelopeAudit
REFACTOR: None expected
VERIFY: cd packages/api && pnpm exec vitest run --config vitest.integration.config.ts ingest-cost-envelope
```

#### Acceptance Criteria
- [ ] `test_cost_envelope_within_ceiling_returns_result` green.
- [ ] `test_cost_envelope_over_ceiling_fails_closed` green (typed error with both figures).
- [ ] `test_zero_chunks_null_cost_per_1k` green (null, no NaN).
- [ ] `cd packages/api && pnpm exec vitest run --config vitest.integration.config.ts ingest-cost-envelope` exits 0.
- [ ] `pnpm lint` exits 0 on the changed files.

#### DoD
- [ ] `pnpm test` green; 0 type errors; 0 lint warnings.
- [ ] CHANGELOG `[Unreleased]` updated.

---

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v8 M4 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | Concurrency-safe extraction under batchSize>1 (per-job sink) | T1.1 | Per-job sink in the work callback + isolation race test |
| 2 | batchSize configurable (parallelize the existing worker, THIN) | T1.1 | `LOOPKNOWLEDGE_INGEST_BATCH_SIZE` env, default 1, fail-fast |
| 3 | Extraction sha-cache hit-rate reported | T2.1 | `cache_hit_rate` field on `ExtractResult` + tests |
| 4 | Cost ceiling (USD/1k chunks) + wall-clock, measured + committed | T3.1 | `ingest-cost-envelope.ts` harness + committed audit + fail-closed ceiling |
| 5 | On NO-GO: reports scale cost/time | T3.1 | The envelope audit IS the scale cost/time report (GO or NO-GO) |
| 6 | Wiring triad | T1.1, T3.1 | isolation integration test + committed cost audit + hit-rate/cost observables |

**Coverage: 6/6 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed.
- [ ] All tests passing — `cd packages/api && pnpm test` + `cd packages/core && pnpm test` green.
- [ ] Zero type errors — `pnpm typecheck` (both packages).
- [ ] Zero lint warnings — `pnpm lint`.
- [ ] File-size budget respected (worker.ts ≤ 900; new files ≤ 500).
- [ ] CHANGELOG.md updated under `[Unreleased]`.
- [ ] Backward compatibility — default batchSize=1 keeps the sequential worker byte-identical; `ExtractResult`
  field is additive/optional.
- [ ] Plan-specific: a real cost-envelope run on the committed corpus produces a committed audit with the
  measured USD-per-1k-chunks + wall-clock + the declared ceiling.
- [ ] Runtime-metric proof — the isolation test observes per-job token counts; the cost harness observes
  cost_per_1k_chunks + wall_clock_ms non-zero in a real run.
- [ ] Plan archived after merge.

## Failure scenarios (when I/O external)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| OpenAI (extraction, via worker) | concurrent jobs cross-write token usage | Phase 1 `test_concurrent_jobs_have_isolated_usage_sinks` (2 concurrent injected extractors) | each job meters its OWN tokens; no lost-update |
| OpenAI (harness) | cost exceeds ceiling | Phase 3 `test_cost_envelope_over_ceiling_fails_closed` | typed `IngestCostCeilingExceededError`, fail-closed |
| Postgres (extraction cache) | cache miss on every chunk (cold cache) | extract-stage `generated` counter high, `reused`=0 → hit_rate 0 | hit-rate 0 reported honestly (not a crash) |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** Validate the safe worker + hit-rate + cost harness in the real suites + a real cost-envelope run.

### Execution
```
cd packages/api && pnpm test                                                              # worker + harness suites
cd packages/core && pnpm test                                                             # extract-stage + contract
cd packages/api && pnpm typecheck && pnpm lint                                            # 0 errors, 0 warnings
cd packages/api && LOOPKNOWLEDGE_INGEST_USD_CEILING=<declared> node --env-file=../../.env --import tsx eval/ingest-cost-envelope.ts   # real envelope
```

### Acceptance Criteria
- [ ] All suites green (worker isolation, extract-stage hit-rate, harness).
- [ ] Zero type errors, zero lint warnings.
- [ ] Runtime-metric proof — the real cost-envelope run emits a committed audit with non-zero
  cost_per_1k_chunks + wall_clock_ms; the isolation test observes per-job token counts.
- [ ] Failure scenarios green — the over-ceiling fail-closed + the isolation race + cold-cache hit-rate cases exercised.

### If Validation Fails
1. Identify plan-caused vs pre-existing failures.
2. Fix plan-caused failures before declaring complete.
3. Re-run the chain.
