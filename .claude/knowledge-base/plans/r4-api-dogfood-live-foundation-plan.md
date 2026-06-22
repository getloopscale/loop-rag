---
slug: r4-api-dogfood-live-foundation
created_at: 2026-06-22
goal: Make the dogfood runner exercise the real RAG ingest journey (in-process pg-boss worker → real OpenAI embeddings) and record real OpenAI token/cost + latency p50/p95 metrics, measured by a live dogfood-run whose evidence file has openai_cost_usd > 0 and s002 document-ingest outcome=pass (status reaches ready).
---

# Plan: live-test foundation — real ingest + real metrics (`r4-api-dogfood-live-foundation`)

> **Version 1.0** — A real `dogfood-run` (executed 2026-06-22) proved the runner validates ONLY collections live: document ingest returns 503 `queue_unavailable` (no queue booted), s003/s004/s006 are placeholder folders, and `openai_cost_usd`/tokens are hardcoded `0` — OpenAI was never called. This slice fixes the FOUNDATION so the RAG core can be live-tested: (1) boot a REAL pg-boss queue + IN-PROCESS worker in the runner (reusing `resolveQueue` + `setupWorker` + `buildDefaultStageExecutor`) so `POST /v1/documents/raw` → 202 → real OpenAI-embedded ingest → `status: ready`; (2) record REAL metrics via metering `Embedder`/`LlmProvider` decorators (exact LLM tokens from `LlmResponse.usage`; embedding tokens via tiktoken) + a pricing table → `openai_cost_usd`, plus latency p50/p95 from the rc.31 observability `duration_ms` signal. **No lib changes** (`buildDefaultStageExecutor` is in the API package; pg-boss/tiktoken/providers all present). Grounded in `knowledge-base/discoveries/blueprints/r4-api-dogfood-live-foundation-blueprint.md` + the persisted live-baseline evidence.

## Goal

> Make the dogfood runner exercise the real RAG ingest journey (in-process pg-boss worker → real OpenAI embeddings) and record real OpenAI token/cost + latency p50/p95, measured by a live `dogfood-run` whose evidence file has `openai_cost_usd > 0` AND s002 document-ingest `outcome: pass` (document `status` reaches `ready`).

## Context

The live baseline (`.claude/knowledge-base/dogfood/evidence/{latest}/run.json`, 2026-06-22) showed: s001 collections 9/9 PASS; s002 documents 2/5 (503 `queue_unavailable` on real ingest — the runner's `fakeQueueForDocs` is slice-gated + a NO-OP); s003/s004/s006 are placeholder folders (no `scenario.ts`); `openai_cost_usd = 0` (hardcoded `runner.ts:240-242` AND OpenAI never called). So the RAG core (documents → retrieval → answers → rerank, i.e. all OpenAI usage + all rc.31-34 features) is NOT live-tested and there are NO real metrics. The reusable production pieces (`resolveQueue`, `setupWorker`, `createIngestJobHandler`, `buildDefaultStageExecutor`) run a pg-boss worker IN-PROCESS via `boss.work` (no subprocess — the deferred `r4-api-dogfood-worker-subprocess` backlog assumed subprocess and is unnecessary). This slice is the foundation that unblocks every future journey scenario.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/api/dogfood/metering.ts` (NEW) | 0 | — | (NEW) `meteringEmbedder` + `meteringLlmProvider` decorators + token/cost accumulator | — |
| `packages/api/dogfood/metering.test.ts` (NEW) | 0 | — | (NEW) unit tests for the meters + cost math + percentiles | — |
| `packages/api/dogfood/pricing.ts` (NEW) | 0 | — | (NEW) per-model USD pricing table + `costUsd(tokens, model)` + `percentile(arr, p)` | — |
| `packages/api/dogfood/runner.ts` | 278 | `(current)` | glob-runs scenarios; `fakeQueueForDocs` NO-OP; evidence `openai_*`=0 hardcoded (`:240-242`) | boot real pg-boss + in-process worker when pool+queue available; inject meters into createApp + executor; capture latency via logger sink; populate real `openai_tokens_in/out` + `openai_cost_usd` + new `latency_p50_ms`/`latency_p95_ms`; ALWAYS exit 0 (WARN-only) |
| `packages/api/dogfood/runner.test.ts` | — | `(current)` | runner orchestration tests | extend: evidence carries real metric fields when meters report usage (stub meters) |
| `packages/api/src/worker-stage-executor.ts` | ~190 | `(current)` | `buildDefaultStageExecutor({pool, env})` builds embedder via `selectEmbedder({env})` internally | add optional `embedder?` to deps — when provided, use it (DIP seam for metering); else `selectEmbedder({env})` (back-compat) |
| `packages/api/src/worker-stage-executor.test.ts` | — | `(current)` | executor unit tests | add: injected embedder is used when provided |
| `packages/api/dogfood/_helpers/evidence.ts` | ~100 | `(current)` | `EvidencePayload` + `writeEvidence`; renders `openai_*` | add `latency_p50_ms?`/`latency_p95_ms?` fields + render lines |
| `packages/api/dogfood/scenarios/s002-document-ingest-async/scenario.ts` | 461 | `(current)` | ingest scenario; asserts 202 + DB `pending` (placeholder note: "real worker would transition to ready") | when a real worker is present, poll `GET /v1/documents/:id` until `status: ready` (bounded budget); keep 422/404 validation sub-cases |
| `CHANGELOG.md` | — | `1b710b9` | public contract | `[Unreleased] § Added` entry |
| `.claude/knowledge-base/dogfood/manifest.md` | — | `(current)` | anchor manifest (`status: planned`) | post-merge: flip Status `planned → wired` ONLY after the live run writes evidence with `outcome: pass` + `openai_cost_usd > 0` |

### Current callers / dependents

- **Symbol:** `runMain`/`run` in `runner.ts` — entrypoint via `pnpm --filter @usetheo/rag-api dogfood-run` (`node --env-file=../../.env --import tsx`). The only consumer of the evidence payload is `/dogfood` (judge) + humans.
- **Symbol:** `resolveQueue(deps)` (`server/queue/queue.ts:132`) — returns a `PgBoss` from `THEORAG_PG_URI`. Production caller: `server.ts`. This slice adds the runner as a caller.
- **Symbol:** `setupWorker(deps)` (`worker.ts:312`) + `createIngestJobHandler` (`worker.ts:178`) — production caller: `bootWorker`/`worker.ts`. This slice adds the runner as an in-process caller.
- **Symbol:** `buildDefaultStageExecutor({pool, env})` (`worker-stage-executor.ts:39`) — caller: `bootWorker` (`worker.ts:473`). Gains an optional `embedder?` (back-compat).
- **Symbol:** `EvidencePayload` (`_helpers/evidence.ts:37`) — gains optional latency fields; `openai_*` populated from meters.
- **Symbol:** `createApp({pool, queue, embedder, llmProvider, logger})` — the runner already builds it; now injects metering embedder/llm + a latency-capturing logger.
- **External (other repos):** none.

### Domain glossary

- **in-process worker** — a pg-boss `boss.work(queue, handler)` consumer running in the SAME process as the producer (no subprocess); the runner boots both.
- **metering decorator** — an `Embedder`/`LlmProvider` wrapper that forwards to the real provider and accumulates token usage for the run (DIP, pure observability).
- **pricing table** — per-model USD-per-1K-token constants (`text-embedding-3-small`, `gpt-4o-mini`, ...) with a dated source comment.
- **latency p50/p95** — percentiles over every request's `duration_ms` (from the rc.31 observability log), computed for the run.
- **anchor status** — the dogfood manifest field; `planned → wired` after the first real OpenAI run with passing evidence.

### Architecture boundaries affected

- **dogfood harness only (+ one API-package executor seam):** the runner + metering live under `packages/api/dogfood/` (test/ops harness, not production runtime). The single production-code touch is `buildDefaultStageExecutor` (API package) gaining an optional `embedder?` injection seam (DIP) — backward-compatible, used by the worker boot + now the runner. **No `packages/core` (lib) change.**
- **DIP:** meters depend on the `Embedder`/`LlmProvider` ports; the runner composes real providers behind meters.

## Prior Art & Related Work

- **In-repo live baseline:** `.claude/knowledge-base/dogfood/evidence/{latest}/run.json` (the real run that surfaced the gaps).
- **In-repo blueprint:** `knowledge-base/discoveries/blueprints/r4-api-dogfood-live-foundation-blueprint.md` (Q0 baseline, Q1 in-process worker, Q2 metrics surface, Q3 ADRs).
- **In-repo reusable worker/queue:** `resolveQueue` (`server/queue/queue.ts`), `setupWorker`+`createIngestJobHandler` (`worker.ts`), `buildDefaultStageExecutor` (`worker-stage-executor.ts`), `INGEST_SEND_OPTIONS`/`JOB_NAMES` (`queue.ts`).
- **In-repo metrics surface:** `LlmResponse.usage` (`llm-providers/types.ts:49`), `createTiktokenTokenizer` (`@usetheo/rag/chunkers`), the rc.31 observability `duration_ms` log.
- **In-repo cycle SoT:** `rules/cycle-dogfood-run.md` + `rules/dogfood-run-golden-rule.md` (WARN-only invariant — preserved) + `rules/dogfood-golden-rule.md § 2` (anchor Status transitions).

## Objective

- [ ] Sub-goal 1 — metering `Embedder`/`LlmProvider` decorators + pricing + percentile helpers (pure, unit-tested).
- [ ] Sub-goal 2 — `buildDefaultStageExecutor` accepts an injectable `embedder?` (back-compat).
- [ ] Sub-goal 3 — the runner boots a real in-process pg-boss worker → `POST /v1/documents/raw` ingests for real → `status: ready`.
- [ ] Sub-goal 4 — the runner injects the meters (createApp + worker executor) + a latency-capturing logger → real `openai_tokens_in/out`, `openai_cost_usd`, `latency_p50_ms`, `latency_p95_ms` in the evidence.
- [ ] Sub-goal 5 — s002 polls ingest to `status: ready` when a real worker is present.
- [ ] Sub-goal 6 — a LIVE `dogfood-run` writes evidence with `openai_cost_usd > 0` AND s002 `outcome: pass`; WARN-only invariant preserved (exit 0).

## ADRs

### D1 — Real in-process pg-boss worker in the runner (not subprocess, not NO-OP)

- **Decision:** the runner resolves a real `PgBoss` (`resolveQueue`), `boss.start()` + `boss.createQueue(INGEST_DOCUMENT)`, runs `setupWorker({boss, executeStage: buildDefaultStageExecutor({pool, env, embedder})})` IN-PROCESS, and injects `boss` into `createApp({queue: boss})`. Replaces `fakeQueueForDocs`.
- **Rationale:** validates the actual async ingest journey users hit + produces a real OpenAI-embedded corpus; `boss.work` runs in-process (KISS — no subprocess).
- **Alternatives considered:** NO-OP fake queue (current) — never ingests; subprocess worker (deferred backlog) — unneeded complexity; synchronous `pipeline.ingest` seed — bypasses the real HTTP/queue journey (less honest).
- **Consequences:** the runner now owns a pg-boss lifecycle (start + stop); ingest is async → scenarios poll for completion.

### D2 — Metering via DIP decorators injected into BOTH createApp and the worker executor

- **Decision:** `meteringEmbedder(real)` + `meteringLlmProvider(real)` wrap the real providers and accumulate usage; the runner injects them into `createApp({embedder, llmProvider})` AND `buildDefaultStageExecutor({embedder})`. After the run, read accumulated tokens.
- **Rationale:** the only place that sees real usage; DIP (depends on the ports); zero lib change. One shared meter across ingest + query = exact total.
- **Alternatives considered:** parse OpenAI HTTP responses in the runner (leaky); meter only query-side (misses ingest embeddings); estimate from source-doc tokens (inexact).
- **Consequences:** `buildDefaultStageExecutor` gains an optional `embedder?` seam (API package, back-compat).

### D3 — Cost from a per-model pricing table; latency p50/p95 from the observability log

- **Decision:** `costUsd(tokens, model)` uses a small dated pricing table; `percentile(durations, p)` over every request `duration_ms` captured by an injected logger sink. Evidence gains `openai_cost_usd` (real) + `latency_p50_ms`/`latency_p95_ms`.
- **Rationale:** turns tokens into cost with a stable documented constant; reuses the rc.31 `duration_ms` signal (no new instrumentation).
- **Alternatives considered:** call a pricing API (overkill); leave cost 0 (the defect).
- **Consequences:** pricing constants need periodic refresh (dated comment + a single source-of-truth object).

### D4 — Anchor Status flips `planned → wired` only on a passing live run (honesty gate)

- **Decision:** the manifest Status flips to `wired` ONLY after a live run writes evidence with `outcome: pass` + `openai_cost_usd > 0`. Done as a post-merge manual edit referencing the evidence file (per `dogfood-golden-rule § 2`).
- **Rationale:** `wired` means "executed end-to-end against real OpenAI with persisted passing evidence" — exactly this slice's Goal gate. Flipping earlier would be dishonest (Unbreakable Rule 3).
- **Alternatives considered:** flip on merge regardless — dishonest if the live run wasn't green.
- **Consequences:** the flip is gated on the live run, not the code merge.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Real OpenAI calls cost money每 run | Low | One small doc per run (cents); authorized; cost recorded in evidence (visible, bounded) | API |
| Embedding tokens estimated via tiktoken (embed API returns no usage) | Medium | Use the same `cl100k_base` tokenizer the lib chunks with → count is the actual input token count, not a guess; documented as "input-token count" not provider-reported | API |
| Pricing table drifts from real OpenAI prices | Low | Dated source comment + single pricing object; cost is an estimate labeled as such in the evidence | API |
| pg-boss start/stop adds runner lifecycle complexity (hang on unclosed boss) | Medium | `boss.stop()` in a `finally`; bounded ingest poll budget; runner ALWAYS exits 0 | API |
| In-process worker + API share the pool — connection contention | Low | Single small doc; pool is the dev pool; bounded | API |

## Unresolved Questions

- Q1 — Should latency percentiles be per-journey (per-route) or whole-run? This slice computes WHOLE-RUN p50/p95 (simplest honest aggregate). Per-route breakdown is a follow-up when more journey scenarios exist. Flagged for `/edge-case-plan`.
- Q2 — Should the runner fail (non-zero exit) when `openai_cost_usd == 0` on a slice that should call OpenAI? No — the WARN-only invariant (`dogfood-run-golden-rule § 4`) is LOCKED; the runner always exits 0. A zero-cost run surfaces as a WARN-level evidence signal, not a shell failure.

## Dependencies

**(none — no new runtime dependency.)** `pg-boss` (queue + in-process worker), `@usetheo/rag/chunkers` (`createTiktokenTokenizer`), `@usetheo/rag/embedders` + `/llm-providers` (real providers) are all already workspace dependencies. The pricing table is in-repo constants. No `package.json` change. Per Unbreakable Rule 9, nothing is reinvented (pg-boss in-process worker, tiktoken counting).

## Dependency Graph

```
Phase 1 ──▶ T1.1 (metering + pricing + percentile helpers — pure)
                │
                ▼
            T1.2 (executor injectable embedder + runner in-process worker → real ingest)
                │
                ▼
            T1.3 (metrics ledger: inject meters + latency sink → evidence fields; s002 poll-to-ready)
                │
                ▼
        Final Phase: LIVE dogfood-run (real OpenAI, cost > 0, s002 pass) + manifest flip
```

T1.1 blocks T1.2/T1.3. T1.2 blocks T1.3 (ledger needs the real ingest path). Final live run validates all.

---

## Phase 1: Real ingest + real metrics in the dogfood runner

**Objective:** the runner ingests a real OpenAI-embedded corpus + records real cost/latency.

### T1.1 — Metering decorators + pricing + percentile helpers (pure)

#### Objective
Pure, unit-tested helpers: metering `Embedder`/`LlmProvider`, `costUsd`, `percentile`.

#### Why this step (action + reasoning)

1. **What this step does** — add `dogfood/metering.ts` (`meteringEmbedder(real)`/`meteringLlmProvider(real)` returning `{embedder|llmProvider, usage()}`) + `dogfood/pricing.ts` (`PRICING` table, `costUsd(tokensIn,tokensOut,model)`, `percentile(values,p)`). Unit-test the cost math + percentile edges + that the decorators forward + accumulate.

2. **Why it is necessary now** — these are the pure primitives the runner composes (ADR D2/D3). Building + unit-testing them first (no DB, no OpenAI) is the fast base of the pyramid before the integration-heavy runner wiring.

#### Evidence
- `LlmResponse.usage` (`llm-providers/types.ts:49`); `Embedder.embed/embedBatch` (no usage) (`embedders/types.ts:44`); `createTiktokenTokenizer` (`@usetheo/rag/chunkers`).

#### Files to edit
```
packages/api/dogfood/metering.ts — (NEW) meteringEmbedder + meteringLlmProvider + usage accumulator
packages/api/dogfood/pricing.ts — (NEW) PRICING table + costUsd + percentile
packages/api/dogfood/metering.test.ts — (NEW) RED unit tests
```

#### Deep file dependency analysis
- `metering.ts`: imports `type Embedder`, `type LlmProvider` (+ Message types). `meteringEmbedder` wraps `embed`/`embedBatch`, counts input tokens via a tiktoken encoder (`createTiktokenTokenizer`), accumulates `tokens_in`. `meteringLlmProvider` wraps `generate`/`generateStream`, reads `LlmResponse.usage`/`LlmDelta.usage`, accumulates `prompt`/`completion`. Both expose `usage(): {tokensIn, tokensOut, byModel}`.
- `pricing.ts`: `PRICING: Record<model, {inPer1k, outPer1k}>` + `costUsd` + `percentile`. No external dep.

#### Deep Dives
- Tokenizer lifecycle: create one encoder, dispose after the run (the lib's tokenizer has dispose semantics) — accumulate counts.
- `percentile([], p)` → 0; single element → that element; standard nearest-rank.
- `costUsd` sums embedding (in only) + LLM (in+out) by model.

#### Pseudo-code / Signatures
```pseudocode
function meteringEmbedder(real: Embedder, tok): { embedder: Embedder; usage: () => {tokensIn:number} }
  embed(t)      => { tokensIn += tok.count(t); return real.embed(t) }
  embedBatch(ts)=> { tokensIn += sum(ts.map(tok.count)); return real.embedBatch(ts) }
function meteringLlmProvider(real: LlmProvider): { llmProvider: LlmProvider; usage: () => {prompt,completion} }
  generate(m,o) => r = await real.generate(m,o); add(r.usage); return r
  generateStream(m,o) => for await d of real.generateStream(m,o): if d.usage add(d.usage); yield d
costUsd(tokensIn, tokensOut, model) => tokensIn/1000*PRICING[model].inPer1k + tokensOut/1000*PRICING[model].outPer1k
percentile(values, p) => sorted[ceil(p/100 * len) - 1] ?? 0
```

#### Tasks
1. Write `metering.test.ts` (RED).
2. Implement `metering.ts` + `pricing.ts` (GREEN).

#### TDD
```
RED:     test_metering_embedder_accumulates_input_tokens() — embed/embedBatch add tiktoken counts; forwards to real
RED:     test_metering_llm_accumulates_usage() — generate adds promptTokens/completionTokens from response.usage
RED:     test_metering_llm_stream_accumulates_final_delta_usage() — generateStream sums LlmDelta.usage
RED:     test_costusd_sums_by_model() — known tokens × pricing → expected USD
RED:     test_costusd_unknown_model_returns_zero() — (EC-2) costUsd(1000,500,'stub') → 0, no NaN/throw
RED:     test_percentile_edges() — [], single, p50/p95 over a known array
GREEN:   Implement metering.ts + pricing.ts (costUsd guards unknown model → 0)
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -- dogfood/metering
```

#### Concurrency tests (only when applicable)
(none — single-threaded)

#### Acceptance Criteria
- [ ] All 6 RED tests pass (incl. EC-2 unknown-model→0): `pnpm --filter @usetheo/rag-api test -- dogfood/metering` exits 0.
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0 with zero errors on changed files.
- [ ] Size ≤ 500: `wc -l packages/api/dogfood/metering.ts packages/api/dogfood/pricing.ts` returns each ≤ 500.
- [ ] Types clean: `pnpm -r typecheck` exits 0.

#### DoD
- [ ] Unit tests green: `pnpm --filter @usetheo/rag-api test -- dogfood/metering` exits 0.
- [ ] Types clean: `pnpm -r typecheck` exits 0.
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0.
- [ ] Size respected: `wc -l` on new files returns each ≤ 500.

### T1.2 — Injectable executor embedder + runner in-process worker (real ingest)

#### Objective
The runner boots a real pg-boss in-process worker so `POST /v1/documents/raw` ingests for real; the executor accepts an injected embedder.

#### Why this step (action + reasoning)

1. **What this step does** — (a) add optional `embedder?` to `BuildDefaultStageExecutorDeps`; use it when provided, else `selectEmbedder({env})`. (b) In `runner.ts`, when `pool` + `THEORAG_PG_URI` present: `boss = resolveQueue({env})` → `await boss.start()` → `await boss.createQueue(JOB_NAMES.INGEST_DOCUMENT)` → `await setupWorker({boss, executeStage: buildDefaultStageExecutor({pool, env})})` → `createApp({pool, queue: boss, ...})`; `boss.stop()` in `finally`. Replace `fakeQueueForDocs`.

2. **Why it is necessary now** — without a real worker, no document ingests and OpenAI is never called (the baseline defect). The executor seam (T1.2a) lets T1.3 inject the metering embedder into ingest. Requires T1.1's helpers only in T1.3.

#### Evidence
- `resolveQueue` (`queue.ts:132`), `setupWorker` (`worker.ts:312`), `buildDefaultStageExecutor` (`worker-stage-executor.ts:39`), `JOB_NAMES.INGEST_DOCUMENT` (`queue.ts`); runner boot (`runner.ts:147-161`).

#### Files to edit
```
packages/api/src/worker-stage-executor.ts — add optional embedder? to deps (use when provided)
packages/api/src/worker-stage-executor.test.ts — test injected embedder is used
packages/api/dogfood/runner.ts — boot real pg-boss + in-process worker; inject queue into createApp; boss.stop() in finally
```

#### Deep file dependency analysis
- `worker-stage-executor.ts`: `BuildDefaultStageExecutorDeps` gains `readonly embedder?: Embedder`; `const embedder = deps.embedder ?? selectEmbedder({ env: deps.env })`. Downstream: `bootWorker` (unchanged — passes no embedder → back-compat) + the runner (passes the metering embedder in T1.3).
- `runner.ts`: replaces the `fakeQueueForDocs` block with real queue+worker boot; adds `boss.stop()` to teardown alongside `server.close()`.

#### Deep Dives
- Invariant: when `pool === undefined` (no DB), skip the worker (in-memory mode) — keep current behavior.
- pg-boss lifecycle: `start` before `createApp`, `createQueue` (idempotent), `setupWorker` registers `boss.work`. Teardown: **bounded stop** (EC-1) — `await Promise.race([boss.stop({ graceful: false }), sleep(5000)])` in `finally`, and keep the auto-run `process.exit(0)` so a slow/wedged `boss.stop` can NEVER hang the runner (protects the WARN-only always-exit-0 invariant, `dogfood-run-golden-rule § 4`).
- Edge cases: `boss.start()` throws → `DOGFOOD_BLOCKED` reason `queue_boot_failed`; runner exits 0. `boss.stop()` slow/wedged → bounded race + `process.exit(0)` (EC-1).

#### Tasks
1. Write the executor injected-embedder test (RED).
2. Add `embedder?` to `BuildDefaultStageExecutorDeps` (GREEN).
3. Wire real pg-boss + in-process worker in `runner.ts`; teardown in `finally`.

#### TDD
```
RED:     test_executor_uses_injected_embedder_when_provided() — buildDefaultStageExecutor({pool, env, embedder: stub}) uses the stub (provider tag observed)
RED:     test_executor_falls_back_to_selectEmbedder_when_absent() — no embedder → selectEmbedder path (back-compat)
RED:     test_runner_bounded_boss_stop_does_not_hang() — (EC-1) teardown with a boss whose stop() never resolves completes within the bounded race (no hang)
GREEN:   Add embedder? to deps + runner worker boot + bounded boss.stop teardown
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -- worker-stage-executor
```

#### Concurrency tests (only when applicable)
The runner runs an in-process pg-boss worker concurrently with the HTTP server (the ingest job is processed asynchronously while the scenario polls). The completion invariant is proven at the live layer (Final Phase): the s002 poll asserts the async job reaches `status: ready` — a happens-before observation (enqueue → worker processes → ready) under real concurrency. For the unit task:

(none — single-threaded)

#### Acceptance Criteria
- [ ] Executor tests pass: `pnpm --filter @usetheo/rag-api test -- worker-stage-executor` exits 0.
- [ ] Existing worker/runner tests still green: `pnpm --filter @usetheo/rag-api test -- worker runner` exits 0.
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0 with zero errors on changed files.
- [ ] Size ≤ 500: `wc -l packages/api/dogfood/runner.ts packages/api/src/worker-stage-executor.ts` returns each ≤ 500.
- [ ] Types clean: `pnpm -r typecheck` exits 0.

#### DoD
- [ ] Executor + worker + runner unit tests green.
- [ ] Types clean: `pnpm -r typecheck` exits 0.
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0.
- [ ] Size respected.

### T1.3 — Metrics ledger in the runner + s002 poll-to-ready

#### Objective
Inject the meters + a latency-capturing logger; populate real `openai_*` + latency in the evidence; s002 polls to `ready`.

#### Why this step (action + reasoning)

1. **What this step does** — in `runner.ts`: build `meteringEmbedder(selectEmbedder({env}))` + `meteringLlmProvider(selectLlmProvider({env}))`; inject both into `createApp` AND `buildDefaultStageExecutor`; inject a `createJsonLogger(sink)` whose sink captures each record's `duration_ms`; after scenarios, set `openai_tokens_in/out` + `openai_cost_usd` (from `usage()` + `costUsd`) + `latency_p50_ms`/`latency_p95_ms` (from `percentile`) in the `EvidencePayload`. Add the latency fields to `EvidencePayload` + `writeEvidence` render. Upgrade s002 to poll `GET /v1/documents/:id` until `status: ready` (bounded) when ingest is real.

2. **Why it is necessary now** — closes the placeholder-metrics defect (the core ask "métricas"). Requires T1.1 (helpers) + T1.2 (real ingest produces real usage).

#### Evidence
- `EvidencePayload` (`_helpers/evidence.ts:37-45`); evidence `openai_*` hardcoded (`runner.ts:240-242`); `createJsonLogger` (`server/shared/logger.ts`); observability log `duration_ms` (rc.31).

#### Files to edit
```
packages/api/dogfood/runner.ts — inject meters + latency logger sink; populate evidence metric fields
packages/api/dogfood/_helpers/evidence.ts — add latency_p50_ms?/latency_p95_ms? to EvidencePayload + render
packages/api/dogfood/runner.test.ts — evidence carries real metric fields when meters report usage (stub meters)
packages/api/dogfood/scenarios/s002-document-ingest-async/scenario.ts — poll to status:ready when real worker present
CHANGELOG.md — [Unreleased] § Added entry
```

#### Deep file dependency analysis
- `runner.ts`: the metering instances' `usage()` is read after scenarios; `costUsd` maps to USD; the logger sink array → `percentile`. The `EvidencePayload` build (`:234-244`) replaces the `0` literals.
- `evidence.ts`: optional latency fields (back-compat — older evidence files lack them).
- `s002`: add a poll helper (fetch status, sleep, retry up to N) gated on whether the response was 202 (real worker) vs 503 (no worker — keep the partial outcome).

#### Deep Dives
- Latency sink: `createJsonLogger((line) => { const rec = JSON.parse(line); if (typeof rec.duration_ms === 'number') durations.push(rec.duration_ms); })`.
- Cost: sum embedding (tokensIn × embed pricing) + LLM (prompt+completion × llm pricing). `openai_tokens_in` = embed tokens + LLM prompt tokens; `openai_tokens_out` = LLM completion tokens.
- s002 poll budget: e.g. 20 × 1s; on timeout, sub-case fails (recorded honestly).

#### Tasks
1. Write `runner.test.ts` extension (RED — evidence metric fields).
2. Add latency fields to `EvidencePayload` + render.
3. Wire meters + latency sink + populate evidence in `runner.ts`.
4. Upgrade s002 poll-to-ready.
5. CHANGELOG entry.

#### TDD
```
RED:     test_evidence_render_includes_latency_lines() — buildFrontmatter includes latency_p50_ms/p95_ms + openai_cost_usd (dogfood/runner-foundation.test.ts)
RED:     test_runner_bounded_boss_stop_does_not_hang() — (EC-1) boundedStop on a never-resolving stop returns via the timeout (runner-foundation.test.ts)
GREEN:   Wire meters + latency sink + evidence fields + s002 poll + auth seed/authed-fetch
NOTE:    the end-to-end metrics POPULATION (openai_tokens/cost > 0 from real usage) is proven by the LIVE dogfood-run (Final Phase Goal gate), not a stubbed unit — the runner builds meters internally (no injection seam, by design); the cost/percentile MATH is unit-tested in T1.1.
VERIFY:  pnpm --filter @usetheo/rag-api test:dogfood
```

#### Concurrency tests (only when applicable)
(none — single-threaded)

#### Acceptance Criteria
- [ ] Runner tests pass: `pnpm --filter @usetheo/rag-api test -- dogfood/runner` exits 0.
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0 with zero errors on changed files.
- [ ] Size ≤ 500: `wc -l packages/api/dogfood/runner.ts` returns ≤ 500.
- [ ] Types clean: `pnpm -r typecheck` exits 0.
- [ ] CHANGELOG updated: `grep -q "r4-api-dogfood-live-foundation" CHANGELOG.md` returns exit 0.

#### DoD
- [ ] Runner unit tests green.
- [ ] Types clean: `pnpm -r typecheck` exits 0.
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0.
- [ ] CHANGELOG `[Unreleased] § Added` updated.

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | Metering embedder accumulates input tokens | T1.1 | `test_metering_embedder_accumulates_input_tokens` |
| 2 | Metering LLM accumulates usage (sync + stream) | T1.1 | `test_metering_llm_accumulates_usage` + `_stream_` |
| 3 | Cost math by model | T1.1 | `test_costusd_sums_by_model` |
| 4 | Percentile helper edges | T1.1 | `test_percentile_edges` |
| 5 | Executor accepts injected embedder | T1.2 | `test_executor_uses_injected_embedder_when_provided` |
| 6 | Executor back-compat (no embedder) | T1.2 | `test_executor_falls_back_to_selectEmbedder_when_absent` |
| 7 | Runner boots real in-process worker (real ingest) | T1.2 + Final | live run — s002 ingests for real |
| 8 | Evidence has real token/cost (end-to-end) | T1.3 + Final | LIVE run evidence `openai_cost_usd > 0` + `openai_tokens_in > 0`; cost MATH unit-tested by `test_costusd_sums_by_model` (T1.1) |
| 9 | Evidence has latency p50/p95 | T1.3 + Final | LIVE run evidence `latency_p50_ms`/`latency_p95_ms` non-zero; percentile MATH unit-tested by `test_percentile_edges` (T1.1) |
| 10 | Evidence render includes latency | T1.3 | `test_evidence_render_includes_latency_lines` |
| 11 | s002 polls ingest to ready | T1.3 + Final | live run — s002 outcome=pass |
| 12 | LIVE: openai_cost_usd > 0 + s002 pass | T1.2, T1.3 | the Final-Phase live `dogfood-run` validates the T1.2 real-ingest + T1.3 metrics-ledger paths against real OpenAI (evidence `openai_cost_usd > 0`) |
| 13 | (EC-2) costUsd unknown/stub model → 0 (no NaN) | T1.1 | `test_costusd_unknown_model_returns_zero` |
| 14 | (EC-1) bounded boss.stop never hangs the runner | T1.2 | `test_runner_bounded_boss_stop_does_not_hang` |

**Coverage: 14/14 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed: T1.1/T1.2/T1.3 DoD ticked.
- [ ] All unit/contract tests passing: `pnpm --filter @usetheo/rag-api test` exits 0.
- [ ] Zero type errors: `pnpm -r typecheck` exits 0.
- [ ] Zero lint errors: `pnpm -r lint` exits 0 (pre-existing no-console warnings unaffected).
- [ ] File-size budget respected: `wc -l` on each changed file returns ≤ 500.
- [ ] CHANGELOG updated: `grep -q "r4-api-dogfood-live-foundation" CHANGELOG.md` returns exit 0 (Unbreakable Rule 6).
- [ ] WARN-only invariant preserved: the runner ALWAYS exits 0 (`dogfood-run-golden-rule § 4`).
- [ ] Runtime-metric proof (LIVE): a real `dogfood-run` writes evidence with `openai_cost_usd > 0` AND s002 `outcome: pass` (status reaches ready). This is the Goal gate — observed, not just compiled.
- [ ] Anchor manifest flipped `planned → wired` ONLY after the passing live run (post-merge, referencing the evidence file).
- [ ] Plan archived after `/review` READY_TO_MERGE + PR merged.

## Failure scenarios (when I/O external)

External I/O = OpenAI (embeddings + LLM), Postgres (corpus), pg-boss (queue/worker).

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| OpenAI | `OPENAI_API_KEY` absent | run without the key | `DOGFOOD_BLOCKED` reason `openai_key_missing` (existing pre-flight); exit 0; no false metrics |
| OpenAI | 429 / 5xx mid-ingest | (live, not forced) | worker job retries per `INGEST_SEND_OPTIONS`; sustained → s002 sub-case fails; recorded honestly |
| Postgres | unreachable | run with bad `THEORAG_PG_URI` | `DOGFOOD_BLOCKED` reason `postgres_unreachable`; exit 0 |
| pg-boss | `boss.start()` fails | inject a `buildQueue` that throws (unit) | `DOGFOOD_BLOCKED` reason `queue_boot_failed`; `boss.stop()` not called on unstarted boss; exit 0 |
| ingest | never reaches `ready` (poll timeout) | bounded poll budget | s002 sub-case fails (`outcome: partial`); evidence records the timeout |

## Final Phase: Integration Validation (MANDATORY) — LIVE run

**Objective:** prove the real RAG ingest journey + real metrics end-to-end against real OpenAI + Postgres.

### Execution
```
pnpm --filter @usetheo/rag-api test            # unit/contract
pnpm -r typecheck
pnpm -r lint
# LIVE (real OpenAI — authorized):
THEORAG_PG_URI=postgresql://therag:therag@localhost:5433/therag pnpm --filter @usetheo/rag-api dogfood-run
# then inspect the newest evidence file:
cat "$(ls -t .claude/knowledge-base/dogfood/evidence/*/run.json | head -1)"
```

### Acceptance Criteria
- [ ] Unit/contract suites green; typecheck + lint clean.
- [ ] LIVE evidence: `openai_cost_usd > 0` (real OpenAI was called + priced).
- [ ] LIVE evidence: s002 `outcome: pass` (document `status` reached `ready` via the in-process worker).
- [ ] LIVE evidence: `latency_p50_ms` + `latency_p95_ms` present + non-zero.
- [ ] Runner exited 0 (WARN-only invariant).

### If Validation Fails
1. Separate plan-caused failures from pre-existing.
2. Fix all plan-caused failures before declaring complete.
3. Re-run the chain (including one live run).
4. Pre-existing issues logged in the PR description; they do not block.
