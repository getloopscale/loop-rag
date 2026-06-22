# Blueprint: live-test foundation — real ingest + real metrics (`r4-api-dogfood-live-foundation`)

**Date:** 2026-06-22
**Method:** in-repo investigation + a REAL live baseline run (the `pnpm --filter @usetheo/rag-api dogfood-run` executed 2026-06-22; evidence persisted). No web research.

## Q0 — The live baseline (why this slice exists)

A real `dogfood-run` was executed against real Postgres + real OpenAI. Findings (evidence: `.claude/knowledge-base/dogfood/evidence/{latest}/run.json`):

- **s001 collections-crud:** 9/9 PASS live — the ONLY journey actually validated end-to-end.
- **s002 document-ingest:** 2/5 — the 3 real ingest sub-cases return **503 `queue_unavailable`**: the runner does NOT boot a pg-boss queue (its `fakeQueueForDocs` is slice-gated + a NO-OP that never ingests).
- **s003 / s004 / s006:** placeholder folders, NO `scenario.ts` → never run (only 2 scenarios discovered).
- **openai_cost_usd / tokens:** `0` — `runner.ts:240-242` hardcodes them; AND OpenAI was never called (ingest failed before any embedding).

⇒ The RAG core (documents → retrieval → answers → rerank, i.e. all OpenAI usage + all rc.31-34 features) is NOT live-tested. This slice fixes the FOUNDATION so it can be.

## Q1 — Real ingest in the runner: in-process pg-boss worker (no subprocess)

Production splits API (`server.ts`, enqueues) + worker (`worker.ts`, a separate process). But pg-boss workers run **in-process** via `boss.work(queue, handler)` — no subprocess required. The reusable exported pieces:

- `resolveQueue(...)` (`server/queue/queue.ts`) — builds + a `PgBoss` from `THEORAG_PG_URI`.
- `JOB_NAMES.INGEST_DOCUMENT` = `'ingest_document'`.
- `setupWorker(deps)` (`worker.ts:312`) — calls `boss.work(JOB_NAMES.INGEST_DOCUMENT, handler)`.
- `createIngestJobHandler(...)` (`worker.ts:178`) + `buildDefaultStageExecutor({env})` (`worker-stage-executor.ts:78`) — the real ingest pipeline; `selectEmbedder({env})` → real OpenAI when `OPENAI_API_KEY` set (same rule as `createApp`, guaranteeing ingest+query use the same embedder).

⇒ The runner can: `boss = resolveQueue(...)` → `boss.start()` → `boss.createQueue(INGEST_DOCUMENT)` → `setupWorker({boss, executeStage: buildDefaultStageExecutor({env})})` → inject `boss` into `createApp({queue: boss})`. Then `POST /v1/documents/raw` → 202 → in-process worker ingests with REAL OpenAI embeddings → poll `GET /v1/documents/:id` until `status: ready`. The backlog `r4-api-dogfood-worker-subprocess` (deferred) assumed a subprocess; the in-process `boss.work` path is simpler + sufficient + honest (it IS the real async ingest path users hit).

## Q2 — Real metrics: what the lib exposes

- **LLM tokens:** `LlmResponse.usage?: {promptTokens, completionTokens, totalTokens}` (`llm-providers/types.ts:49`) — OpenAI reports it. Observable from the response.
- **Embedding tokens:** the `Embedder` interface returns `number[]`/`number[][]` with NO usage field. Must be counted from input text via tiktoken (`@usetheo/rag/chunkers` `createTiktokenTokenizer` already used in-repo) and priced.
- **Latency:** the observability middleware (rc.31) logs `{duration_ms}` per request via the injectable logger. The runner controls the logger → capture every `duration_ms` → compute p50/p95.

## Q3 — Design decisions (→ plan ADRs)

| # | Decision | Rationale | Rejected |
|---|---|---|---|
| D1 | Boot a REAL pg-boss queue + IN-PROCESS worker in the runner (reuse `resolveQueue`+`setupWorker`+`buildDefaultStageExecutor`) | Validates the actual async ingest journey users hit + produces a real OpenAI-embedded corpus; in-process `boss.work` needs no subprocess (KISS) | NO-OP fake queue (current) → never ingests; subprocess worker (deferred backlog) → unneeded complexity |
| D2 | Metering decorators: a `MeteringEmbedder` (tiktoken-counts inputs) + `MeteringLlmProvider` (reads `LlmResponse.usage`) wrap the real providers; injected via `createApp` + the worker executor; accumulate token counts read after the run | DIP — the meters depend on the `Embedder`/`LlmProvider` ports; the only place that sees real usage. Pure decorators, no lib change | parse OpenAI HTTP responses in the runner (leaky); estimate-only (inaccurate) |
| D3 | Cost = tokens × per-model pricing from a small pricing table (`text-embedding-3-small`, `gpt-*`); pricing constants in the runner with a dated source comment | Turns token counts into `openai_cost_usd`; pricing is a stable, documented constant | call a pricing API (overkill); leave cost 0 (the defect we're fixing) |
| D4 | Latency p50/p95 via an injected logger sink capturing every request `duration_ms`; percentiles computed in the runner; added to the evidence payload | Reuses the rc.31 observability signal; no new instrumentation | parse stdout logs (fragile); per-fetch wall-clock only (misses server-internal timing) |
| D5 | Evidence payload `openai_tokens_in/out` + `openai_cost_usd` populated from the meters (replacing hardcoded 0) + new `latency_p50_ms`/`latency_p95_ms` fields | Closes the placeholder-metrics defect; honest ledger | keep placeholders |
| D6 | Upgrade s002 to poll ingest to `status: ready` (real completion) when a real queue+worker is present | Proves the FULL documents journey live (not just 202-accepted) | leave s002 at 202-only (doesn't prove ingest completes) |

## Q4 — Failure scenarios (external I/O: OpenAI, Postgres, pg-boss)

| Failure | Behavior |
|---|---|
| `OPENAI_API_KEY` absent | runner emits `DOGFOOD_BLOCKED` reason `openai_key_missing` (existing pre-flight) — no false metrics |
| pg-boss start fails | `DOGFOOD_BLOCKED` reason `queue_boot_failed`; runner exits 0 (WARN-only) |
| ingest never reaches `ready` (timeout) | poll with a bounded budget (e.g. 30s); on timeout the s002 sub-case fails (`outcome: partial`), evidence records it |
| OpenAI 429 / 5xx mid-ingest | worker job retries per `INGEST_SEND_OPTIONS`; sustained → sub-case fails, recorded honestly |

## Q5 — Testability

- **Unit:** `MeteringEmbedder`/`MeteringLlmProvider` decorators (wrap a stub, assert accumulated tokens + cost math); percentile helper (`p50`/`p95` over a known array); pricing table lookup.
- **Runner orchestration:** `runner.test.ts` extends — assert the evidence payload now carries non-placeholder token/cost/latency fields when meters report usage (inject stub meters reporting fixed usage).
- **LIVE proof (the Goal gate):** a real `dogfood-run` that boots the in-process worker, ingests a doc with real OpenAI embeddings, and writes an evidence file with `openai_cost_usd > 0` + s002 `outcome: pass` (status reaches ready). This is the measurable that flips the anchor `planned → wired` honestly.

## Verdict

SHIPPABLE_WITH_CAVEATS — grounded in the live baseline + reusable in-repo worker/queue exports + the rc.31 observability signal. Net-new: in-process worker boot in the runner, 2 metering decorators, a pricing table, percentile helper, evidence-field additions, s002 poll-to-ready. No new dependency (pg-boss, tiktoken, providers all present). The only money-touching part (real OpenAI) is authorized + bounded (one small doc per run).
