---
slug: v8-m7-scale-dogfood
milestone_id: M7
created_at: 2026-07-15
goal: Expose per-collection scale observability (extraction tokens, community count/level, corpus size) on GET /v1/analytics and add a live scale dogfood scenario that ingests a bounded scale corpus end-to-end (real HTTP+Postgres+OpenAI) asserting the M6 STAY posture + non-zero scale metrics — verified by the deterministic suites green AND the live dogfood evidence file (metrics observed non-zero).
---

# ROADMAP-v8 M7 — Live dogfood at scale + scale observability

## Context

M7 dogfoods the corpus-scale capability (M6 verdict = STAY) through the real surfaces and adds the
observability the scale regime needs. All three scale signals are genuinely persisted + queryable
(verified against the live `therag_pgvector` DB): `graph_extraction_cache.tokens` per collection
(extraction cost), `graph_communities` count/level, `documents`/`chunks` (corpus size).

## Baseline Context

### Files that will be touched

| File | LoC | Why it exists |
|---|---|---|
| `packages/api/src/server/store/analytics-sink.ts` | 140 | Add `ScaleObservability` type + `aggregateScale` to the port + empty/noop |
| `packages/api/src/server/store/analytics-sink.test.ts` | ~ | Unit tests for empty/noop scale + shape |
| `packages/api/src/server/store/analytics-sink-pg.ts` | 143 | Implement `aggregateScale` (SQL over the 3 tables) |
| `packages/api/src/server/store/analytics-sink-pg.integration.test.ts` (NEW or existing) | — | Integration test against real pgvector (seed → assert non-zero) |
| `packages/api/src/server/handlers/analytics.ts` | 93 | Expose `scale` when `?collection_id=` is passed; 422 on missing when `scale=1` |
| `packages/api/src/server/handlers/analytics.test.ts` | — | Handler test: scale section present with collection_id, absent without |
| `packages/api/dogfood/scenarios/s019-scale-observability/scenario.ts` (NEW) | 0 | The live scale dogfood scenario |
| `.claude/knowledge-base/dogfood/` evidence (generated) | — | Live evidence file |

### Current callers / seams

- `AnalyticsSink` port (`analytics-sink.ts:91`) — `record` + `aggregate`; DIP-injected via `resolveAnalyticsSink` in `app.ts`.
- `GET /v1/analytics` handler (`analytics.ts:78`) — rag:read + workspace-scoped; calls `deps.analyticsSink.aggregate(workspaceId, since)`.
- Dogfood runner (`dogfood/runner.ts`) — starts the app IN-PROCESS (`createApp` + `serve`), needs `LOOPKNOWLEDGE_PG_URI` + `OPENAI_API_KEY`; scenarios glob `scenarios/s*/scenario.ts`.
- `s018-real-global-sensemaking` (`scenarios/s018-real-global-sensemaking/scenario.ts`) — the template: seed corpus → wait ready → prove global path → GQSR.

### Glossary

- **scale observability** — per-collection metrics for the scale regime: extraction tokens, community count/level, corpus size.
- **STAY posture (M6)** — the router does NOT auto-select global for global_sensemaking by default; explicit `strategy:'global'` still works. M7 asserts this.

### Architecture boundaries

- `AnalyticsSink` is a DIP port; the pg impl is the adapter (`architecture.md § 2`). Handler stays dumb (routes, validates, delegates).
- Fail-soft: analytics never breaks the request (existing ADR D2).

## Prior Art & Related Work

- `s018-real-global-sensemaking` scenario (the seed→ready→global-path→GQSR template).
- M4 `graph_extraction_llm_cache_hit_rate` runtime metric + the `graph_extraction_cache.tokens` column.
- M6 posture gate (STAY) — the posture behavior M7's scenario asserts.
- `/v1/analytics` M5/M7 router counters (the additive-section precedent).

## ADRs

### ADR-M7-1 — Expose scale on the EXISTING `/v1/analytics` via an optional `?collection_id=`, not a new route
- **Decision:** `GET /v1/analytics?collection_id=X` includes a `scale` section (per-collection); without `collection_id` the response is byte-identical to today (backward-compatible, additive).
- **Alternatives rejected:** a new `/v1/analytics/scale` route — more surface, more auth wiring; the DoD says "on /v1/analytics (or the existing surface)". Reuse the existing scoped route (KISS).

### ADR-M7-2 — All three scale signals come from persisted columns (no fabrication)
- **Decision:** extraction cost = `SUM(graph_extraction_cache.tokens)`; communities = count + max(level) + per-level from `graph_communities`; corpus = `count(documents)` + `SUM(chunk_count)` + `SUM(size_bytes)`. All per (workspace, collection).
- **Alternatives rejected:** estimating a USD figure — rejected: not persisted; tokens is the honest, queryable extraction-cost signal (Rule 3).

### ADR-M7-3 — The live scenario asserts the M6 STAY posture, not a RELAX
- **Decision:** the scenario proves explicit `strategy:'global'` works end-to-end AND that the DEFAULT (no strategy) for a global-sensemaking question does NOT auto-select global (STAY / opt-in) — matching the M6 verdict.
- **Alternatives rejected:** asserting auto-global — rejected: M6 is STAY; asserting RELAX would contradict the shipped posture.

## Dependency Graph

```
Phase 1 (scale port + pg impl + handler, TDD)  →  Phase 2 (dogfood scenario)  →  Phase 3 (LIVE run + evidence)
```

## Phase 1 — Scale observability on /v1/analytics

### T1.1 — `ScaleObservability` type + `aggregateScale` port + empty/noop

#### Why this step
The DoD requires scale metrics on the analytics surface. Adding the type + port method + empty/noop
first (pure, no I/O) lets the pg adapter + handler depend on a stable contract (DIP). Reasoning: the
empty/noop path must return zeros-never-nulls (existing EC-3 discipline) so an un-ingested collection
reads 0, not null.

#### Files to edit
- `packages/api/src/server/store/analytics-sink.ts`
- `packages/api/src/server/store/analytics-sink.test.ts`

#### TDD
- `test_scale_empty_is_zeros_not_nulls` — `emptyScaleObservability(cid)` → all-zero corpus/communities/extraction.
- `test_noop_sink_aggregate_scale_returns_zeros` — noop sink `aggregateScale` → zeros.

#### Acceptance criteria
- `ScaleObservability { collection_id, corpus:{documents,chunks,size_bytes}, communities:{total,max_level,per_level}, extraction:{tokens} }`.
- `AnalyticsSink.aggregateScale(workspaceId, collectionId): Promise<ScaleObservability>` on the port.
- noop + empty return zeros (never nulls).

#### DoD
- `pnpm --filter looprag-api test analytics-sink` green; typecheck clean.

### T1.2 — pg `aggregateScale` (SQL over the 3 tables) + handler exposure

#### Why this step
The real adapter computes the per-collection scale from the persisted columns (ADR-M7-2), and the
handler exposes it when `?collection_id=` is passed. Reasoning: workspace-scoping is preserved (the SQL
filters `workspace_id = principal.workspaceId AND collection_id = $param`) so a tenant can only read its
own collection's scale.

#### Files to edit
- `packages/api/src/server/store/analytics-sink-pg.ts`
- `packages/api/src/server/handlers/analytics.ts` + `analytics.test.ts`

#### TDD
- `test_analytics_includes_scale_when_collection_id` — handler with `?collection_id=X` → response has `scale` with that collection_id.
- `test_analytics_omits_scale_without_collection_id` — no `collection_id` → response has NO `scale` (byte-identical to today).
- (integration) `test_aggregate_scale_reads_persisted_columns` — against real pgvector: seed a collection with communities+chunks+extraction-cache → `aggregateScale` returns non-zero totals.

#### Acceptance criteria
- pg `aggregateScale` SQL: extraction `SUM(tokens)` from `graph_extraction_cache`, communities count/max-level/per-level from `graph_communities`, corpus from `documents`/`chunks` — all `WHERE workspace_id=$1 AND collection_id=$2`.
- Handler: `scale` present iff `collection_id` query param present; workspace-scoped; still rag:read.
- Backward-compatible: no `collection_id` → response unchanged.

#### DoD
- `pnpm --filter looprag-api test analytics` green; integration test green against pgvector; typecheck + lint clean.

## Phase 2 — The live scale dogfood scenario

### T2.1 — `s019-scale-observability` scenario

#### Why this step
The DoD requires a new dogfood scenario ingesting a bounded scale corpus end-to-end asserting the M6
posture + scale metrics. Cloning `s018` (the proven seed→ready→global-path template) and adding the
scale-analytics assertion + the STAY-posture assertion is the KISS path (Rule 9). Reasoning: the
scenario runs in-process against real PG + OpenAI, so its GREEN is genuine live evidence.

#### Files to edit
- `packages/api/dogfood/scenarios/s019-scale-observability/scenario.ts` (NEW)

#### TDD / assertions (the scenario IS the test; its sub-checks are the assertions)
- `corpus_seeded_ready` — the bounded scale corpus reaches ready.
- `graph_communities_populated` — communities formed (extraction ran).
- `scale_analytics_nonzero` — `GET /v1/analytics?collection_id=X` returns `scale` with communities.total>0 AND corpus.chunks>0 AND extraction.tokens>0.
- `explicit_global_answer_nonempty` — `strategy:'global'` answer works end-to-end (HTTP).
- `stay_posture_default_not_global` — a global-sensemaking question with NO explicit strategy does NOT auto-route to global (STAY / opt-in per M6) — asserted via the retrieval/router surface.

#### Acceptance criteria
- Scenario file at `scenarios/s019-scale-observability/scenario.ts` exporting `default async run(ctx)`.
- Picked up by the runner glob `scenarios/s*/scenario.ts`.
- Emits a `ScenarioResult` with the sub-checks above.

#### DoD
- The scenario compiles + typechecks; runs in the catalog.

## Failure scenarios

External-I/O: real HTTP + Postgres + OpenAI.
- **OpenAI extraction slow/fails** → the scenario's ready-wait deadline (180s) surfaces `only N/M ready` honestly (no fabricated pass), mirroring s018.
- **PG unreachable** → the runner refuses (golden-rule hard cap #3: `LOOPKNOWLEDGE_PG_URI` required) — fail-fast, never a silent in-memory degrade.
- **communities do not form** → `graph_communities_populated` reads false honestly (a real signal, not masked).

## Coverage Matrix

| DoD bullet | Task |
|---|---|
| New dogfood scenario: bounded scale corpus + global-sensemaking end-to-end, asserting M6 posture | T2.1 + Phase 3 LIVE |
| Scale observability on /v1/analytics: extraction cost, community count/level, corpus-size | T1.1 + T1.2 |
| Dogfood evidence file committed; scenario in catalog | Phase 3 |
| Wiring triad: scenario runs in catalog; metrics observed non-zero; evidence persisted | T2.1 + Phase 3 (live evidence) |

## Global DoD

- `pnpm --filter looprag-api test` + `test:integration` green (no regression).
- typecheck + lint clean.
- The live dogfood evidence file committed with the scale metrics observed non-zero.
- CHANGELOG `[Unreleased]` updated.

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Live scale ingest is slow/expensive | MEDIUM | bounded sub-corpus (≤12 docs) + the extraction cache keeps it tractable | scenario |
| The scale SQL leaks cross-tenant data | HIGH | every query filters `workspace_id=$principal AND collection_id=$param`; integration test asserts scoping | pg adapter |
| DB-accumulation flake (#110) on list surfaces | MEDIUM | the scenario queries by explicit collection_id (not first-page list) | scenario |

## Unresolved Questions

- (none — the three scale signals are confirmed persisted + queryable against the live DB; the posture assertion matches the shipped M6 STAY.)

## Final Phase — Integration Validation + LIVE

- Deterministic suites green (`test` + `test:integration`), typecheck + lint clean.
- **LIVE:** run `s019` via the dogfood runner against `therag_pgvector` (`LOOPKNOWLEDGE_PG_URI=postgresql://therag:therag@127.0.0.1:5433/therag`) + real OpenAI → DOGFOOD_PASS with the scale metrics observed non-zero; commit the evidence file.
