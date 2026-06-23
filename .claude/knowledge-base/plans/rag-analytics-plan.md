---
slug: rag-analytics
milestone_id: M5
created_at: 2026-06-23
goal: Ship a privacy-first aggregate RAG query-analytics layer (query_events table + fail-soft AnalyticsSink + GET /v1/analytics) that records NO raw query text, proven by a real-pgvector test asserting events persist with no text column and a fail-soft test asserting a throwing sink never fails a retrieval/answer.
---

# Plan: Privacy-first RAG query analytics (M5)

> **Version 1.1** (edge-cases absorbed 2026-06-23: EC-1 malformed `?since=`→422 MUST-FIX into T4.1; EC-2 stream-abort fail-soft test; EC-3 empty-window percentiles→0 test; EC-4/EC-5 documented) — Add an aggregate, **privacy-first** analytics layer: a typed workspace-scoped `query_events` table (NO raw query text), an injectable fail-soft `AnalyticsSink` port (`record()` never throws; `THEORAG_ANALYTICS=off` → no-op gating the DB write), event emission after every retrieval/answer (latency measured in-handler), and an admin-gated `GET /v1/analytics` computing live aggregates (volume, p50/p95 latency, empty-retrieval rate, confidence distribution). Plumbs `LlmResponse.usage` → `Answer.usage` so answer events carry a token ledger. Extends the M2 measure→improve loop from offline batch to live observability. Grounded in blueprint `rag-analytics` (SHIPPABLE 99.0).

## Goal

> Enable operators to see live RAG query health (volume, latency, empty-retrieval rate, confidence distribution) **without storing any raw query text**, measured by `pnpm --filter @usetheo/rag-api test -- analytics` (the GET /v1/analytics aggregate + fail-soft contract tests green) AND `pnpm --filter @usetheo/rag test:integration -- analytics` (events persist to real pgvector with no text column) both passing.

## Context

ROADMAP M5 (added 2026-06-23). The live system emits only HTTP-level OTel spans (`packages/api/src/server/middleware/observability.ts:48-71`) — no query-level retrieval-quality or faithfulness telemetry, so a regression in grounded-answer rate or a spike in empty retrievals is invisible until a user complains. M5 is the operational half of M2's measure→improve loop. The discovery blueprint `knowledge-base/discoveries/blueprints/rag-analytics-blueprint.md` (SHIPPABLE 99.0) established, against r2r + anythingllm: a privacy-clean event store keys on identity + typed fields with **no text column** (r2r `request_log`, `references/r2r/py/core/providers/database/limits.py:34-43`); the write must be **fail-soft** (anythingllm `references/anythingllm/server/models/eventLogs.js:4-23` — `try/catch`→null, never throws); the opt-out must gate the **DB write** too (anythingllm's `DISABLE_TELEMETRY` gates only the client — a gap to avoid); and retention/rollup is greenfield (neither reference has it) → live aggregation + documented prune, no rollup table.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/infrastructure/db/schema.ts` | 388 | `bbc387c` (2026-06-21) | Drizzle schema for all tables (workspace-scoped tenancy) | existing tables unchanged; workspace_id FK cascade pattern; `$inferSelect` type exports |
| `packages/core/src/contract/answer/answer.ts` | 36 | `5eedc4e` (2026-06-10) | Zod `Answer` contract | existing fields unchanged; `usage` added as OPTIONAL (backward compat) |
| `packages/core/src/domain/pipeline/answer.ts` | 127 | `e9c7a08` (2026-06-23) | non-stream answer pipeline | self_check/corrective behavior preserved; only threads `usage` through |
| `packages/core/src/domain/pipeline/answer-stream.ts` | 78 | `fe110cf` (2026-06-23) | streaming answer pipeline | delta contract preserved; `usage` on `done` optional |
| `packages/core/src/domain/llm-providers/types.ts` | 94 | `5eedc4e` (2026-06-10) | `LlmResponse.usage` already defined (`:42-49`) | unchanged — consumed, not modified |
| `packages/api/src/server/store/analytics-sink.ts` (NEW) | 0 | — | (NEW) `AnalyticsSink` port + no-op impl | `record()` never throws |
| `packages/api/src/server/store/analytics-sink-pg.ts` (NEW) | 0 | — | (NEW) Postgres `AnalyticsSink` (Drizzle insert + aggregate queries) | parameterized; never throws on write |
| `packages/api/src/server/providers/analytics-selection.ts` (NEW) | 0 | — | (NEW) `resolveAnalyticsSink` (THEORAG_ANALYTICS=off → no-op) | mirror `reranker-selection.ts:1-33` |
| `packages/api/src/server/handlers/retrievals.ts` | 187 | `ec264c6` (2026-06-23) | retrieval handler | response contract unchanged; analytics emit is fail-soft, post-response |
| `packages/api/src/server/handlers/answers.ts` | 148 | `e9c7a08` (2026-06-23) | answer handler | response contract unchanged; fail-soft emit |
| `packages/api/src/server/handlers/answers-stream.ts` | 217 | `e9c7a08` (2026-06-23) | streaming answer handler | SSE contract unchanged; fail-soft emit at stream end |
| `packages/api/src/server/handlers/analytics.ts` (NEW) | 0 | — | (NEW) `GET /v1/analytics` admin-gated live aggregates | `requireRole('admin')`; workspace-scoped |
| `packages/api/src/server/app.ts` | 468 | `e9c7a08` (2026-06-23) | composition root | `resolveAnalyticsSink` wired; handler deps threaded; default behavior preserved |
| `CHANGELOG.md` | `(current)` | `(current)` | public contract | `[Unreleased]` entry |

### Current callers / dependents

- **Symbol:** `Answer` contract (`contract/answer/answer.ts:25-35`) — **Callers:** `pipeline/answer.ts` (produces), `handlers/answers.ts` (returns), SDK `Answer` type. Adding OPTIONAL `usage` is backward-compatible (no caller breaks).
- **Symbol:** `LlmResponse.usage` (`llm-providers/types.ts:42-49`) — produced by `openai-llm-provider.ts`, currently DISCARDED by `pipeline/answer.ts:55-57`. M5 threads it onto `Answer`.
- **Symbol:** `createApp` / `buildPipelineDeps` (`app.ts:319,266`) — composition root; M5 adds `resolveAnalyticsSink` + threads the sink into `RetrievalsRoutesDeps`/`AnswersRoutesDeps` (mirrors the existing `reranker?` optional dep seam).
- **Symbol:** `requireRole('admin')` (`middleware/auth.ts:51-62`) + `getPrincipal(c).workspaceId` (`auth.ts:29-32`) — the RBAC + tenancy pattern `GET /v1/analytics` reuses (like `members.ts`/`api-keys.ts`).
- **Symbol:** store-triad (`store/collections-store.ts` interface + in-mem; `collections-store-pg.ts` pg; `resolveCollectionsRepository` in `app.ts:244-249`) — the DIP pattern the `AnalyticsSink` mirrors.
- **External (other repos):** the `query_events` table is internal; SDK gains an optional `analytics` read method only if in scope (it is NOT in this slice — endpoint is dashboard/ops facing).

### Domain glossary

- **query_event** — one aggregate, PII-free record of a retrieval or answer request (typed fields, no query text).
- **AnalyticsSink** — the injectable DIP port whose `record(event)` persists a query_event and NEVER throws (fail-soft).
- **fail-soft** — an analytics write failure is swallowed (logged) so it never fails the retrieval/answer response.
- **empty_retrieval** — a retrieval/answer where `result_count === 0` (a key quality signal).
- **live aggregation** — `GET /v1/analytics` computes counts/percentiles on read over a time window (no precomputed rollup table).

### Architecture boundaries affected

Per `rules/architecture.md`: the `query_events` table lives in `packages/core` infrastructure (Drizzle schema), consumed by `packages/api` via `@usetheo/rag/vectorstore` (same as other stores). The `AnalyticsSink` is an `packages/api` port (DIP) injected at the composition root — handlers depend on the port interface, not the pg impl. The `usage` plumbing stays within `packages/core` domain (pipeline → contract). No inner→outer import added.

## Prior Art & Related Work

- **Internal blueprint** — `knowledge-base/discoveries/blueprints/rag-analytics-blueprint.md` (SHIPPABLE 99.0): ADR D1 (typed workspace-scoped schema, no text column), D2 (fail-soft sink + opt-out gates DB write), D3 (live aggregation + documented retention, no rollup).
- **Reference (r2r)** — `references/r2r/py/core/providers/database/limits.py:34-43` (`request_log` privacy-clean 3-col shape) + `:212-219` (param INSERT) + `references/r2r/py/core/main/api/v3/base_router.py:140-148` (`finally` emit). Live COUNT aggregation, no rollup.
- **Reference (anythingllm)** — `references/anythingllm/server/models/eventLogs.js:4-23` (fail-soft `try/catch`→null write) + `server/prisma/schema.prisma:270-278` (`event_logs` shape) + `server/utils/telemetry/index.js:9-14` (`DISABLE_TELEMETRY` opt-out — gates client only, the gap M5 closes).
- **Internal patterns** — store-triad DIP (`store/collections-store.ts` + `-pg.ts` + `resolveCollectionsRepository` `app.ts:244-249`); selection-helper (`providers/reranker-selection.ts:1-33`); RBAC guard (`middleware/auth.ts:51-62`).

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `drizzle-orm` | (workspace) | npm | `query_events` table + insert/aggregate queries; same layer as every other store |
| `zod` | (workspace) | npm | `Answer.usage` optional field + analytics response schema |
| `@hono/zod-openapi` | (workspace) | npm | `GET /v1/analytics` route def |

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale | Why this one |
|---|---|---|---|---|
| (none) | — | — | — | M5 reuses Drizzle + the store-triad + selection-helper; zero new runtime dependencies (blueprint Recommendation #7) |

### Removed

| Package | Last version | Why removed |
|---|---|---|
| (none) | | |

## Objective

- [ ] `query_events` table (typed, workspace-scoped, NO raw-text column) + migration (T1.1)
- [ ] `LlmResponse.usage` plumbed onto `Answer.usage` (optional) for the token ledger (T1.2)
- [ ] `AnalyticsSink` port + no-op + pg impl; `record()` never throws; `THEORAG_ANALYTICS=off` → no-op (T2.1)
- [ ] retrieval + answer (+ stream) handlers emit fail-soft after response; latency in-handler (T3.1)
- [ ] `GET /v1/analytics` admin-gated, workspace-scoped, live aggregates (T4.1)
- [ ] real-pgvector test: events persist with no text column; fail-soft test: throwing sink never fails the response (T2.1, T3.1)

## ADRs

### D1 — Typed workspace-scoped `query_events` table, no raw-text column

- **Decision:** A Drizzle `query_events` table with typed columns: `id, occurred_at, workspace_id (FK cascade), collection_id, operation ('retrieval'|'answer'), strategy, top_k, rerank, self_check, corrective, result_count, empty_retrieval, latency_ms, confidence, prompt_tokens, completion_tokens, total_tokens`. **No column holds raw query text** (privacy by shape, per blueprint D1).
- **Rationale:** typed columns are query-able for aggregates (`GROUP BY strategy`, `avg(latency_ms)`, confidence distribution); r2r's 3-col is too thin, anythingllm's opaque JSON needs app-side parsing. The no-text invariant is structural.
- **Alternatives considered:** (a) anythingllm `metadata JSON` blob — rejected: not query-able for percentiles. (b) r2r 3-col — rejected: cannot express result_count/confidence/latency. (c) store query text hashed — rejected: still a re-identification surface; YAGNI.
- **Consequences:** new migration; token columns nullable (only answer ops with usage populate them).

### D2 — Fail-soft `AnalyticsSink` port; opt-out gates the DB write

- **Decision:** Injectable `AnalyticsSink` (DIP) with `record(event): Promise<void>` that NEVER throws (catch + log), a no-op impl, and a pg impl. `resolveAnalyticsSink({explicit, pool, env})` returns no-op when `env.THEORAG_ANALYTICS === 'off'` OR no pool — mirroring `reranker-selection.ts`.
- **Rationale:** analytics is observability, never a request-breaker (same discipline as the dogfood-run WARN-only invariant); the opt-out MUST gate persistence (closing anythingllm's gap where `DISABLE_TELEMETRY` skips only the client).
- **Alternatives considered:** (a) throw-on-error — rejected: breaks the request. (b) env gates client only — rejected: anythingllm's documented gap. (c) awaited-fail-soft on the hot path — rejected during /review (architecture + domain MEDIUM): awaiting the INSERT adds DB round-trip latency to every retrieval/answer response. **Refined decision: fire-and-forget (`void recordAnalyticsSafe(...)`) for the non-stream emits** — `recordAnalyticsSafe` swallows all errors so there is NO unhandled rejection, and the recording sink pushes synchronously so contract tests stay deterministic. The stream emit stays awaited (it runs in `finally` AFTER the SSE flush, so it is off the user's critical path anyway).
- **Consequences:** non-stream handlers do NOT block the response on the analytics INSERT (latency off the hot path); a failure is swallowed; no-op sink in tests + when disabled.

### D3 — Live aggregation + documented retention, no rollup table

- **Decision:** `GET /v1/analytics` computes aggregates LIVE over a time window (`?since=`); retention is a documented age-based prune query; NO rollup table.
- **Rationale:** neither reference has a rollup tier; r2r's live COUNT is proven; a rollup table is premature until volume is measured (YAGNI).
- **Alternatives considered:** raw→daily rollup tier — rejected: YAGNI, no prior art, adds a scheduler.
- **Consequences:** read endpoint is a few aggregate SQL queries; document the prune; revisit rollup if volume grows.

### D4 — Plumb `LlmResponse.usage` → `Answer.usage` for the token ledger

- **Decision:** Add OPTIONAL `usage?: {prompt_tokens, completion_tokens, total_tokens}` to the `Answer` contract; thread `llmResult.usage` through `pipeline/answer.ts` (and the stream `done`). The answer handler records these into `query_events`.
- **Rationale:** the pipeline ALREADY computes `LlmResponse.usage` (`llm-providers/types.ts:42-49`) and discards it — recording it is the honest way to meet the ROADMAP DoD "token ledger"; it is additive + backward-compatible.
- **Alternatives considered:** (a) record null / defer — rejected: leaves a DoD item unmet. (b) compute cost_usd — DEFERRED: USD needs a per-model price table (config); tokens are the measurable ledger, cost is derived. Documented.
- **Consequences:** `Answer` gains an optional field (no break); retrieval ops have null tokens (no LLM).

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| `query_events` grows unbounded without a scheduled prune | Medium | Document the age-based prune query (D3); table is bounded by retention; revisit rollup if volume grows | ops |
| Analytics write adds latency to the hot retrieval/answer path | Medium | Awaited-but-fail-soft; the insert is a single param INSERT; `THEORAG_ANALYTICS=off` fully disables it | api |
| `usage` plumbing touches the answer pipeline (regression risk on self_check/corrective) | Low | Additive optional field; existing pipeline tests stay green; `usage` only read, never gates behavior | core |
| PII leak if a future change adds a text column | Medium | The no-text invariant is enforced by a test asserting `query_events` has no text/query column + a review check | api |

## Unresolved Questions

- Q1 — Should `GET /v1/analytics` paginate raw events too, or only aggregates? **Resolved at plan time:** aggregates only (privacy + KISS); raw-event browsing is a future dashboard concern.
- Q2 — Does retrieval (no LLM) ever need token columns? **Resolved:** no — retrieval ops write null token columns; only answer ops populate them.

## Dependency Graph

```
Phase 1 (core: schema + usage plumbing) ──▶ Phase 2 (api: AnalyticsSink port + resolve) ──▶ Phase 3 (emit fail-soft in handlers) ──▶ Phase 4 (GET /v1/analytics)
                                                                                                                                              │
                                                                                                                                              ▼
                                                                                                                                  Final: Integration Validation
```

Sequential: schema must exist before the sink; the sink before emission; emission before the read endpoint has data to aggregate.

---

## Phase 1: Core — `query_events` schema + `usage` plumbing

**Objective:** Add the privacy-clean table + migration, and surface `LlmResponse.usage` on `Answer`.

### T1.1 — `query_events` Drizzle table + migration

#### Objective
Add the typed, workspace-scoped `query_events` table (no raw-text column) + generate the migration.

#### Why this step (action + reasoning)
1. **What this step does** — adds a `pgTable('query_events', {...})` block to `schema.ts` with the D1 columns + `$inferSelect` type; runs `db:generate` to emit the numbered migration.
2. **Why it is necessary now** — the table is the foundation every later phase writes to/reads from; the no-text shape is the privacy invariant (blueprint D1).

#### Evidence
`schema.ts:260-269` (`collection_quotas` — closest workspace-scoped aggregate-table shape); blueprint D1; `references/r2r/py/core/providers/database/limits.py:34-43` (privacy-clean shape).

#### Files to edit
```
packages/core/src/infrastructure/db/schema.ts — add query_events pgTable + QueryEvent $inferSelect type
packages/core/src/infrastructure/db/migrations/00NN_query_events.sql — generated by db:generate
```

#### Deep file dependency analysis
- `schema.ts` (Baseline row 1): new table referenced by `analytics-sink-pg.ts` via `@usetheo/rag/vectorstore`. workspace_id FK → workspaces (cascade), mirroring the tenancy pattern (`schema.ts:119-122`).

#### Deep Dives
- Columns: `id text pk`, `occurred_at timestamptz notNull defaultNow`, `workspace_id text notNull FK cascade`, `collection_id text`, `operation text notNull`, `strategy text`, `top_k integer`, `rerank boolean`, `self_check boolean`, `corrective boolean`, `result_count integer notNull`, `empty_retrieval boolean notNull`, `latency_ms integer notNull`, `confidence text`, `prompt_tokens integer`, `completion_tokens integer`, `total_tokens integer`.
- Invariant: NO `query`/`text`/`question` column. Index on `(workspace_id, occurred_at)` for windowed aggregates.

#### Tasks
1. Add the `pgTable` block + index + `$inferSelect` export.
2. Run `pnpm --filter @usetheo/rag db:generate`; commit the migration SQL.

#### TDD
```
RED:     test_query_events_table_shape() — schema introspection / type test: QueryEvent type has the typed fields AND no `query`/`text`/`question` key
GREEN:   add the table + type
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag typecheck
```

#### Concurrency tests (only when applicable)

(none — single-threaded)

#### Acceptance Criteria
- [ ] `query_events` table defined with no raw-text column — verified by `pnpm --filter @usetheo/rag typecheck` + the shape test green
- [ ] migration SQL generated + committed — `ls packages/core/src/infrastructure/db/migrations | tail -1`
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings
- [ ] Pass: size — `schema.ts` ≤ 500 lines (`wc -l`)

#### DoD
- [ ] Tests passing — `pnpm --filter @usetheo/rag test` green
- [ ] Zero type errors — `pnpm --filter @usetheo/rag typecheck`
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag lint`

### T1.2 — Plumb `LlmResponse.usage` → `Answer.usage`

#### Objective
Surface token usage on the `Answer` so answer events carry a token ledger (D4).

#### Why this step (action + reasoning)
1. **What this step does** — adds optional `usage` to the `Answer` contract + threads `llmResult.usage` through `pipeline/answer.ts` and the stream `done` delta.
2. **Why it is necessary now** — the pipeline already computes usage and discards it (`pipeline/answer.ts:55-57`); recording it meets the DoD token ledger (D4). Doing it in Phase 1 means Phase 3 can record tokens.

#### Evidence
`llm-providers/types.ts:42-49` (`LlmResponse.usage` exists); `pipeline/answer.ts:55-57` (usage discarded); `contract/answer/answer.ts:25-35` (Answer schema).

#### Files to edit
```
packages/core/src/contract/answer/answer.ts — add optional usage {prompt_tokens, completion_tokens, total_tokens}
packages/core/src/domain/pipeline/answer.ts — thread llmResult.usage onto the returned Answer
packages/core/src/domain/pipeline/answer-stream.ts — (no change: `generateStream` does not surface usage; streamed answers record null tokens — documented)
packages/core/src/domain/pipeline/answer.test.ts — RED: answer carries usage when the provider returns it
```

#### Deep file dependency analysis
- `answer.ts` contract (Baseline row 2): optional field → backward-compatible; SDK `Answer` type picks it up.
- `pipeline/answer.ts` (Baseline row 3): map `llmResult.usage` (snake/camel per provider type) onto `Answer.usage`; behavior unchanged otherwise.

#### Deep Dives
- `LlmResponse.usage` is `{promptTokens, completionTokens, totalTokens}` (camel); `Answer.usage` uses snake (`prompt_tokens`...) for API consistency — map field names.
- Edge case: stub provider returns no usage → `Answer.usage` is `undefined` (optional); analytics records null tokens.

#### Tasks
1. Add optional `usage` to the `Answer` Zod schema.
2. Map + thread usage in `answer.ts` (+ regen path).
3. Include usage on the stream `done` delta.
4. Unit test: usage present when provider returns it; absent with stub.

#### TDD
```
RED:     test_answer_carries_usage_when_provider_returns_it() — Answer.usage = {prompt_tokens, completion_tokens, total_tokens}
RED:     test_answer_usage_absent_with_stub_provider() — Answer.usage undefined
GREEN:   add field + thread usage
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test -- answer
```

#### Concurrency tests (only when applicable)

(none — single-threaded)

#### Acceptance Criteria
- [ ] `Answer.usage` populated from `LlmResponse.usage` — verified by `pnpm --filter @usetheo/rag test -- answer` green
- [ ] existing pipeline tests stay green (self_check/corrective unaffected) — same suite
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings
- [ ] Pass: size — touched files ≤ 500 lines (`wc -l`)

#### DoD
- [ ] Tests passing — `pnpm --filter @usetheo/rag test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag lint`

---

## Phase 2: API — `AnalyticsSink` port (DIP) + resolver

**Objective:** A fail-soft injectable sink with no-op + pg impls, wired at the composition root, opt-out-aware.

### T2.1 — `AnalyticsSink` port + no-op + pg impl + resolver

#### Objective
Define the port, implementations, and `resolveAnalyticsSink` (THEORAG_ANALYTICS=off → no-op).

#### Why this step (action + reasoning)
1. **What this step does** — creates `analytics-sink.ts` (interface + no-op), `analytics-sink-pg.ts` (Drizzle insert + aggregate queries), `analytics-selection.ts` (resolver), wired in `app.ts`.
2. **Why it is necessary now** — the handlers (Phase 3) and endpoint (Phase 4) depend on the port; the fail-soft + opt-out contract (blueprint D2) is the core safety property.

#### Evidence
`store/collections-store.ts` (triad pattern) + `collections-store-pg.ts` + `app.ts:244-249` (resolver); `providers/reranker-selection.ts:1-33` (selection helper); blueprint D2; `references/anythingllm/server/models/eventLogs.js:4-23` (fail-soft).

#### Files to edit
```
packages/api/src/server/store/analytics-sink.ts (NEW) — AnalyticsSink interface + createNoopAnalyticsSink + QueryEvent input type
packages/api/src/server/store/analytics-sink.test.ts (NEW) — no-op records nothing; pg-impl record() never throws (injected throwing pool)
packages/api/src/server/store/analytics-sink-pg.ts (NEW) — createPostgresAnalyticsSink(pool): record() + aggregate()
packages/api/src/server/providers/analytics-selection.ts (NEW) — resolveAnalyticsSink({explicit, pool, env})
packages/api/src/server/providers/analytics-selection.test.ts (NEW) — THEORAG_ANALYTICS=off → no-op; explicit wins; pool→pg
packages/api/src/server/app.ts — wire resolveAnalyticsSink + thread into handler deps
```

#### Deep file dependency analysis
- `analytics-sink.ts` interface consumed by handlers (Phase 3) + endpoint (Phase 4). `record(event)` returns `Promise<void>`, swallows errors.
- `app.ts` (Baseline): add `resolveAnalyticsSink(options)` mirroring `resolveCollectionsRepository` (`:244-249`); pass `analyticsSink` into `RetrievalsRoutesDeps`/`AnswersRoutesDeps`.

#### Deep Dives
- `record()` body: `try { await db.insert(query_events).values(...) } catch (e) { logger.warn('analytics_write_failed', e) }` — never throws (anythingllm pattern).
- `resolveAnalyticsSink`: `env.THEORAG_ANALYTICS === 'off'` → no-op; else pool ? pg : no-op.
- Edge case: no pool (in-memory dev) → no-op sink (analytics needs persistence).

#### Pseudo-code / Signatures
```pseudocode
interface AnalyticsSink {
  record(event: QueryEvent): Promise<void>   // NEVER throws
  aggregate(workspaceId: string, since: Date): Promise<AnalyticsSummary>
}
resolveAnalyticsSink({explicit, pool, env=process.env}):
  if explicit: return explicit
  if env.THEORAG_ANALYTICS === 'off' or !pool: return noop
  return createPostgresAnalyticsSink(pool)
```

#### Tasks
1. Define `AnalyticsSink` + `QueryEvent` + no-op.
2. pg impl: fail-soft `record` + `aggregate`.
3. `resolveAnalyticsSink` selection helper.
4. Wire in `app.ts`; thread into handler deps.
5. Unit tests (no-op, fail-soft never-throws, resolver opt-out).

#### TDD
```
RED:     test_noop_sink_records_nothing()
RED:     test_pg_sink_record_never_throws() — inject a throwing query fn; record() resolves (no throw)
RED:     test_resolve_off_returns_noop() — THEORAG_ANALYTICS=off → no-op
RED:     test_resolve_explicit_wins() / test_resolve_pool_returns_pg()
GREEN:   implement port + impls + resolver + wiring
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -- analytics-sink analytics-selection
```

#### Concurrency tests (only when applicable)

(none — single-threaded)

#### Acceptance Criteria
- [ ] `record()` never throws (fail-soft) — verified by `pnpm --filter @usetheo/rag-api test -- analytics-sink` green
- [ ] `THEORAG_ANALYTICS=off` → no-op (DB write gated) — `pnpm --filter @usetheo/rag-api test -- analytics-selection` green
- [ ] Pass: complexity — each new fn cyclomatic ≤ 10 (manual audit)
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag-api test -- analytics` ≥ 90% on new files
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-api lint` zero warnings
- [ ] Pass: size — each new file ≤ 500 lines (`wc -l`)

#### DoD
- [ ] Tests passing — `pnpm --filter @usetheo/rag-api test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag-api lint`

---

## Phase 3: API — emit fail-soft from handlers

**Objective:** Record a `query_event` after every retrieval/answer, fail-soft, latency measured in-handler.

### T3.1 — Fail-soft emission in retrievals + answers (+ stream)

#### Objective
Emit a privacy-clean event post-response in `retrievals.ts`, `answers.ts`, `answers-stream.ts`.

#### Why this step (action + reasoning)
1. **What this step does** — after the response is computed, builds a `QueryEvent` (no query text) and `await sink.record(...)` (fail-soft); measures latency with a `now()` captured at handler entry.
2. **Why it is necessary now** — without emission the table stays empty; this is where the privacy invariant is enforced at the call site (only typed fields passed).

#### Evidence
`retrievals.ts:161-180` (post-retrieve emit point); `answers.ts:132-141` (post-answer); `answers-stream.ts:153-156` (stream-end); blueprint "Where the event is emitted"; `references/r2r/py/core/main/api/v3/base_router.py:140-148` (finally emit).

#### Files to edit
```
packages/api/src/server/handlers/retrievals.ts — build QueryEvent (operation:'retrieval') + fail-soft record after response
packages/api/src/server/handlers/answers.ts — QueryEvent (operation:'answer', confidence, tokens) + fail-soft record
packages/api/src/server/handlers/answers-stream.ts — QueryEvent at stream end + fail-soft record
packages/api/tests/contract/analytics-emit.contract.test.ts (NEW) — a throwing sink does NOT fail the retrieval/answer response; event built with NO query text
```

#### Deep file dependency analysis
- handlers (Baseline rows): each gains an optional `analyticsSink?` dep (mirrors `reranker?`); emit only when present; never pass `req.query` into the event.

#### Deep Dives
- `QueryEvent` built from: `workspaceId` (getPrincipal), `collection_id`, `operation`, `strategy`/`top_k`/`rerank`/`self_check`/`corrective` (request knobs), `result_count` (= results length), `empty_retrieval` (result_count===0), `latency_ms` (now()-start), `confidence` (answer only), token fields (answer only, from `answer.usage`).
- Invariant: the event NEVER includes `req.query`/`req.question` — enforced by the typed `QueryEvent` having no text field + a test grepping the recorded event.
- Edge case: sink throws → response still 200 (fail-soft).

#### Tasks
1. Capture `start` at handler entry; build `QueryEvent` post-response.
2. `await analyticsSink?.record(event)` (fail-soft inside the sink).
3. Repeat for answers + stream-end.
4. Contract test: throwing sink → response unaffected; no query text in event.

#### TDD
```
RED:     test_retrieval_emits_event_without_query_text() — recorded event has no `query` field; has result_count/latency/strategy
RED:     test_answer_emits_event_with_confidence_and_tokens()
RED:     test_throwing_sink_does_not_fail_response() — sink.record rejects → response still 200
RED:     test_stream_abort_emits_at_most_once_failsoft() — client abort → sink called ≤1×, never throws, abort propagates (EC-2)
GREEN:   add fail-soft emission
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -- analytics-emit
```

#### Concurrency tests (only when applicable)

(none — single-threaded)

#### Acceptance Criteria
- [ ] events emitted with NO query text — verified by `pnpm --filter @usetheo/rag-api test -- analytics-emit` green
- [ ] throwing sink never fails the response (fail-soft) — same suite
- [ ] Pass: complexity — emit helper cyclomatic ≤ 10 (manual audit)
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag-api test -- analytics-emit` ≥ 90% on changed lines
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-api lint` zero warnings
- [ ] Pass: size — each handler ≤ 500 lines (`wc -l`)

#### DoD
- [ ] Tests passing — `pnpm --filter @usetheo/rag-api test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag-api lint`

---

## Phase 4: API — `GET /v1/analytics` (live aggregates)

**Objective:** Admin-gated, workspace-scoped endpoint returning live aggregates.

### T4.1 — `GET /v1/analytics` endpoint

#### Objective
Expose windowed aggregates (volume, p50/p95 latency, empty-retrieval rate, confidence distribution) via `requireRole('admin')`.

#### Why this step (action + reasoning)
1. **What this step does** — adds `analytics.ts` handler computing aggregates live (`AnalyticsSink.aggregate(workspaceId, since)`), mounted admin-gated, OpenAPI route def.
2. **Why it is necessary now** — the read surface closes the measure→improve loop; live aggregation (blueprint D3) avoids a rollup table.

#### Evidence
`members.ts:63` / `api-keys.ts:56` (`requireRole('admin')` mount pattern); `auth.ts:29-32` (getPrincipal); blueprint D3; `references/r2r/py/core/providers/database/limits.py` (live COUNT model).

#### Files to edit
```
packages/api/src/server/handlers/analytics.ts (NEW) — GET /v1/analytics, requireRole('admin'), workspace-scoped, ?since=
packages/api/src/server/app.ts — register the analytics route with the sink dep
packages/api/tests/contract/analytics.contract.test.ts (NEW) — admin-gated (member→403); returns aggregates; workspace-scoped
```

#### Deep file dependency analysis
- `analytics.ts` depends on `AnalyticsSink.aggregate` (Phase 2). `app.ts` registers it like `members`/`api-keys` (admin-gated).

#### Deep Dives
- Response: `{ window: {since}, totals: {retrievals, answers, empty_retrieval_rate}, latency: {p50_ms, p95_ms}, confidence: {high, medium, low} }`.
- Aggregates computed via SQL (`count`, `percentile_cont`, `count filter`) scoped by `workspace_id` + `occurred_at >= since`.
- **(EC-1 MUST-FIX) Validate `?since`** at the boundary: `z.string().datetime().optional()` (or `Number.isNaN(Date.parse(since))` → `422 invalid_request`); default to `now-7d` only when ABSENT, never when invalid.
- **(EC-3) Empty-window**: `percentile_cont`/aggregates over zero rows return SQL NULL → coerce to `0` (mirror the eval-harness mean→0 discipline). No events → zeros, not nulls.

#### Pseudo-code / Signatures
```pseudocode
GET /v1/analytics?since=ISO  (requireRole admin)
  ws = getPrincipal(c).workspaceId
  summary = await sink.aggregate(ws, since ?? now-7d)
  return c.json(summary)
# no events → { totals:{retrievals:0,answers:0,empty_retrieval_rate:0}, latency:{p50_ms:0,p95_ms:0}, confidence:{high:0,medium:0,low:0} }
```

#### Tasks
1. `aggregate()` SQL in the pg sink (counts, percentiles, distribution).
2. `analytics.ts` handler, admin-gated, `?since=` parse (default 7d).
3. Register in `app.ts`; OpenAPI route def.
4. Contract tests (member→403; aggregates shape; empty→zeros; workspace isolation).

#### TDD
```
RED:     test_analytics_requires_admin() — member → 403
RED:     test_analytics_returns_aggregates() — totals/latency/confidence shape
RED:     test_analytics_empty_returns_zeros() — no events → zeros not nulls
RED:     test_analytics_percentiles_empty_window_are_zero() — percentile_cont NULL → 0 (EC-3)
RED:     test_analytics_malformed_since_returns_422() — ?since=garbage → 422 invalid_request (EC-1 MUST-FIX)
RED:     test_analytics_workspace_scoped() — only the caller's workspace events
GREEN:   implement aggregate + endpoint + since validation
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -- analytics.contract
```

#### Concurrency tests (only when applicable)

(none — single-threaded)

#### Acceptance Criteria
- [ ] `GET /v1/analytics` admin-gated (member→403) — verified by `pnpm --filter @usetheo/rag-api test -- analytics.contract` green
- [ ] returns windowed aggregates; empty→zeros; workspace-scoped — same suite
- [ ] Pass: complexity — handler + aggregate cyclomatic ≤ 10 (manual audit)
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag-api test -- analytics.contract` ≥ 90% on new files
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-api lint` zero warnings
- [ ] Pass: size — `analytics.ts` ≤ 500 lines (`wc -l`)

#### DoD
- [ ] Tests passing — `pnpm --filter @usetheo/rag-api test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag-api lint`

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | Privacy-clean `query_events` table (no raw text) | T1.1 | typed workspace-scoped table, no text column |
| 2 | Token ledger (ROADMAP DoD) | T1.2 | plumb `LlmResponse.usage` → `Answer.usage` → event |
| 3 | Fail-soft injectable sink (DIP) | T2.1 | `AnalyticsSink` port, `record()` never throws |
| 4 | Opt-out gates the DB write | T2.1 | `THEORAG_ANALYTICS=off` → no-op sink |
| 5 | Event emission per retrieval/answer | T3.1 | fail-soft emit post-response, latency in-handler |
| 6 | No raw query text persisted | T1.1, T3.1 | no text column + call-site test |
| 7 | `GET /v1/analytics` live aggregates, admin-gated | T4.1 | requireRole('admin'), workspace-scoped, live SQL |
| 8 | Retention documented; no rollup table | T1.1, T4.1 | documented prune; live aggregation (D3) |
| 9 | Malformed `?since=` rejected at boundary (EC-1) | T4.1 | `z.string().datetime()` → 422; empty-window→zeros (EC-3) |

**Coverage: 9/9 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green (per-package runners)
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected (per `rules/architecture.md`)
- [ ] CHANGELOG.md updated under `[Unreleased] § Added` (Unbreakable Rule 6)
- [ ] Backward compatibility — `Answer.usage` optional; retrieval/answer response contracts unchanged; analytics default-on only when a pool exists, `THEORAG_ANALYTICS=off` disables
- [ ] Plan-specific: NO raw query text in `query_events` (proven by test); analytics writes are fail-soft (proven by test)
- [ ] **Plan archived** — after `/review` READY_TO_MERGE AND PR merged, move to `knowledge-base/plans/completed/`

## Failure scenarios (when I/O external)

The analytics sink writes to Postgres (DB I/O) on the hot retrieval/answer path; the read endpoint queries Postgres.

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `postgres:query_events` (DB) | INSERT fails (connection reset / constraint) on the hot path | inject a throwing query fn into the pg sink; drive a retrieval | `record()` swallows the error (logs `analytics_write_failed`); the retrieval/answer response is unaffected (200) — fail-soft |
| `postgres:query_events` (DB) | aggregate query fails on `GET /v1/analytics` | inject a throwing query fn | endpoint returns 5xx with a typed error (read path is NOT fail-soft — an analytics read failure is honest); the hot path is untouched |
| analytics disabled | `THEORAG_ANALYTICS=off` | resolver returns no-op | no DB write at all; retrieval/answer unaffected; `GET /v1/analytics` returns zeros |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** Validate end-to-end against real pgvector + the HTTP boundary.

### Execution
```
pnpm -r test                                          # all package unit/contract suites
pnpm --filter @usetheo/rag test:integration -- analytics   # real pgvector: events persist, no text column, aggregates
pnpm -r typecheck
pnpm -r lint
```

### Acceptance Criteria
- [ ] All test suites green (unit + contract + integration)
- [ ] Coverage ≥ 90% on changed files
- [ ] Zero type errors / zero lint warnings
- [ ] Runtime-metric proof — a real retrieval/answer writes a `query_events` row (observed in the integration test), with NO query text column
- [ ] Failure scenarios green — throwing sink never fails the response; `THEORAG_ANALYTICS=off` writes nothing

### If Validation Fails
1. Separate plan-caused from pre-existing (the known schema-introspection 8-vs-13-tables test + cross-package env-bleed are pre-existing — validate via per-package runners).
2. Fix all plan-caused failures.
3. Re-run the chain.
