---
slug: retrieval-parity-pack
milestone_id: M10
created_at: 2026-07-03
goal: Activate recency_bias + max_chunks_per_document and add chunk_content_type across /v1/retrievals + /v1/answers + SDK + OpenAPI + analytics.
---

# Plan: Retrieval Parity Pack — `recency_bias` / `max_chunks_per_document` / `chunk_content_type`

> **Version 1.0** — Activate the two retrieval knobs that already exist in the library contract but are fail-fast-rejected by the vector retriever (`recency_bias`, `max_chunks_per_document`) and add a forward-compatible `chunk_content_type` response field, exposing all three uniformly on `/v1/retrievals` + `/v1/answers` + the SDK + OpenAPI + analytics, following the M4 filter-parity + rerank wiring precedent. Closes a competitor-parity gap (Ragie) and a latent honesty gap (a contract advertising knobs the engine refuses). Zero new runtime dependencies.

## Goal

> "Enable RAG retrieval callers to bias results by ingestion recency, cap chunks per document, and read each chunk's content-type, so that the two library-declared-but-rejected knobs work end-to-end and every response chunk carries a content-type, measured by the new unit + integration suite (incl. a HTTP↔library knob-set parity test) passing green with `recency_bias=false` behavior byte-identical to today."

## Context

The hands-on Ragie competitive analysis (`.claude/knowledge-base/competitive/ragie-analysis-2026-07-03.md`) found three retrieval-surface gaps: Ragie's Playground exposes `recency_bias` + `max_chunks_per_document`, and its `/retrievals` response carries `chunk_content_type`. Two of these are worse than absent in theo-rag — they are **advertised then refused**: `RetrieveParamsSchema` (`packages/core/src/contract/retrieval/retrieve-params.ts:24,26`) already declares `max_chunks_per_document` and `recency_bias`, but the vector retriever throws `RetrieverError` on both (`packages/core/src/domain/retrievers/vector-retriever.ts:82-95`, tagged `defer_to: R2.2`). This plan pays down that deferral (M10 in `ROADMAP.md`) and adds `chunk_content_type` as the cheapest forward-compat seam for the M13/M14 multimodal milestones. Discovery is complete: `knowledge-base/discoveries/blueprints/retrieval-parity-pack-blueprint.md` (SHIPPABLE 97.8) locks the decay formula (from llama-index), the cap-vs-MMR decision, and the content-type storage decision.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/domain/retrievers/vector-retriever.ts` | 167 | (see `git log -1`) | Vector retriever; currently fail-fast-rejects both knobs at :82-95 | `workspace_id` isolation SELECT unchanged; `top_k===0 → []` short-circuit kept; error types stay typed |
| `packages/core/src/domain/retrievers/_internal/build-retrieve-sql.ts` | ~70 | — | Builds the chunk SELECT SQL | Existing SELECT columns + placeholder order unchanged; only ADD `c.created_at` |
| `packages/core/src/domain/retrievers/_internal/recency-bias.ts` (NEW) | 0 | — | (to be created — pure decay re-weighter) | — |
| `packages/core/src/domain/retrievers/_internal/cap-per-document.ts` (NEW) | 0 | — | (to be created — pure per-doc cap) | — |
| `packages/core/src/contract/retrieval/retrieve-params.ts` | 40 | — | Library retrieve-params schema (already has both knobs) | Both knobs already present — DO NOT re-add; keep `.strict()` |
| `packages/core/src/contract/chunk/scored-chunk.ts` | 22 | — | Response chunk shape | Existing fields unchanged; ADD `content_type` with default so old callers unaffected |
| `packages/api/src/server/handlers/retrievals.ts` | 261 | — | `/v1/retrievals` handler + request schema + OpenAPI | `top_k≤50` HTTP bound kept; Principal-derived `workspaceId` unchanged |
| `packages/api/src/server/handlers/answers.ts` | 357 | — | `/v1/answers` handler + request schema + OpenAPI | Same knob-set as retrievals; RAG flags unchanged |
| `packages/sdk/src/types.ts` | 155 | — | SDK `RetrievalParams` / `AnswerParams` / response types | Add the 3 fields; keep existing readonly fields |
| `packages/api/src/server/store/analytics-sink.ts` | ~60 | — | `QueryEvent` interface | Add optional new fields; keep existing ones |
| `packages/api/src/server/store/analytics-sink-pg.ts` | ~70 | — | Drizzle insert for query_events | Null-coerce new optional fields |
| `packages/core/src/infrastructure/db/schema.ts` | ~460 | — | Drizzle schema (chunks.created_at:312; query_events:423-459) | `chunks.created_at` already exists (no migration for recency); query_events gets new nullable columns via migration |
| `packages/core/src/infrastructure/db/migrations/00NN_retrieval_parity.sql` (NEW) | 0 | — | (analytics columns for the new knobs) | Additive `ADD COLUMN IF NOT EXISTS` only; no data change |
| `packages/core/src/domain/pipeline/query.ts` | ~51 | — | `queryImpl` pipeline retrieve+rerank | Rerank block unchanged; cap+recency applied consistently with handler |
| `packages/core/src/domain/pipeline/types.ts` | ~130 | — | `QueryOptions` / `AnswerOptions` | Add the two knobs to options (already partially there — verify) |

(Every task's `#### Files to edit` references a row above. Exact `wc -l` / `git log` captured at plan time; LoC ≈ values.)

### Current callers / dependents

- **Symbol:** the fail-fast blocks in `vector-retriever.ts:82-95` — no external caller (internal guard); removing them widens accepted input, does not break callers.
- **Symbol:** `ScoredChunkSchema` in `packages/core/src/contract/chunk/scored-chunk.ts`
  - Callers (production): `packages/core/src/contract/retrieval/retrieval-response.ts` (wraps it in `results`), the retrievals + answers handlers (serialize it), the reranker (returns `ScoredChunk[]`).
  - Callers (tests): the retrievals/answers handler tests, reranker tests.
  - External: yes — it is the `/v1/retrievals` response contract consumed by the SDK. Adding a **defaulted** field is backward-compatible (existing consumers ignore the new field).
- **Symbol:** `RetrieveParamsSchema` / `RetrieveParams` — consumed by every retriever + the pipeline; both knobs already in the type, so no type break.
- **Symbol:** `QueryEvent` (`analytics-sink.ts`) — consumed by `analytics-sink-pg.ts` insert + the analytics read path; new fields are optional.

### Domain glossary

- **recency_bias** — bias retrieval scores toward chunks whose `created_at` (ingestion time) is more recent.
- **max_chunks_per_document** — hard cap on how many chunks any single `document_id` contributes to a result set.
- **chunk_content_type** — a per-chunk content discriminator (`text` today; `audio/image/table/video` after M13/M14).
- **ScoredChunk** — the response shape: `{id, text, score, rerank_score?, index, metadata, document_id, document_name, document_metadata, links}`.
- **fail-fast deferral** — a `RetrieverError` thrown for a not-yet-implemented knob (the state this plan removes).
- **knob-set parity** — the HTTP request accepts exactly the library `RetrieveParams` knobs (M4 pattern).

### Architecture boundaries affected

Per `rules/architecture.md`: the new `recency-bias.ts` + `cap-per-document.ts` are **domain-internal pure functions** (no I/O, no DB, no HTTP) — they live under `domain/retrievers/_internal/` and are injected/called by the retriever + handler, honoring DIP (the domain owns the algorithm; the handler orchestrates). Only `build-retrieve-sql.ts` touches the DB boundary (adds one SELECT column). No new outward dependency direction is introduced. The API layer (`handlers/*`) stays the only place that reads the HTTP body + resolves the Principal (invariant #3).

## Prior Art & Related Work

- **Internal blueprint:** `knowledge-base/discoveries/blueprints/retrieval-parity-pack-blueprint.md` — ADR D1 (recency formula from llama-index `TimeWeightedPostprocessor`), D2 (max_chunks_per_document = original hard cap; no reference has one), D3 (chunk_content_type = metadata-sourced string default `text`). SHIPPABLE 97.8.
- **Reference projects:** `knowledge-base/references/llama-index/llama-index-core/llama_index/core/postprocessor/node_recency.py:204-205` (decay formula `(1-decay)**hours_passed`), `.../indices/query/embedding_utils.py:101-168` (MMR — the rejected alternative for cap), `.../schema.py:779-780` (`mimetype` default `text/plain`), `.../tests/postprocessor/test_base.py:258-300` (deterministic decay test with fixed timestamps).
- **Internal blueprints (wiring precedent):** `knowledge-base/discoveries/blueprints/filter-parity-sql-blueprint.md` (M4 knob-set parity test), `knowledge-base/discoveries/blueprints/r4-api-reranking-blueprint.md` (rerank flag → handler → pipeline → response wiring copied here).
- **Rules:** `rules/testing.md` (deterministic tests, inject a clock; edge vs negative § 4.1), `rules/architecture.md` (DIP, domain-internal pure functions), `rules/parsimony-ladder.md` (zero new dep; no migration for content-type — YAGNI).

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `zod` | (as declared in `packages/core/package.json`) | npm | Schema for `RetrieveParamsSchema` + `ScoredChunkSchema` (already the validation lib) |
| `drizzle-orm` | (as declared) | npm | `chunks.created_at` SELECT + `query_events` insert/migration (already the ORM) |

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale (libs evaluated) | Why this one |
|---|---|---|---|---|
| (none) | — | — | Blueprint Q5: llama-index's decay + MMR are pure stdlib+numpy arithmetic; `(1-decay)**hours` and a per-doc counter are trivial TS — no library warranted (`rules/parsimony-ladder.md` rung 2/5) | — |

### Removed

| Package | Last version | Why removed |
|---|---|---|
| (none) | | |

## Objective

- [ ] Sub-goal 1 — `max_chunks_per_document` works end-to-end (fail-fast removed; deterministic per-doc cap before top_k/rerank; wired both endpoints + SDK + OpenAPI + analytics).
- [ ] Sub-goal 2 — `recency_bias` works end-to-end (fail-fast removed; `created_at` selected; additive bounded decay with injected clock; `false` byte-identical to today; wired both endpoints + SDK + OpenAPI + analytics).
- [ ] Sub-goal 3 — every response chunk on both endpoints carries `content_type` (default `text`, metadata-sourced); SDK response type + OpenAPI updated.
- [ ] Sub-goal 4 — a parity test asserts the HTTP retrieval knob-set == library `RetrieveParams` knob-set, and both endpoints accept the two new request knobs identically.
- [ ] Sub-goal 5 — cross-tenant isolation test still green; negative/edge cases (empty set, cap=1, invalid values → typed 4xx) covered.

## ADRs

### D1 — Recency: additive exponential decay keyed on `created_at`, applied post-retrieval, no mutate-on-read

**Decision:** `recency_bias=true` re-weights each chunk's score as `final = score + (1 - decay) ** hoursSince(created_at, now)`, `decay` a bounded constant (default so the recency term ∈ [0,1]; `THEORAG_RECENCY_DECAY` overridable). Timestamp source is `chunks.created_at`; theo-rag never writes timestamps back on read.
**Rationale:** the formula is proven + dep-free (blueprint Q1/Q5); additive keeps `recency_bias=false` byte-identical; `created_at` is the honest freshness signal (SRP — llama-index's access-time is an app concern we don't own).
**Alternatives considered:** SQL `ORDER BY` blend (rejected — couples scoring to the driver, hard to unit-test with an injected clock, DIP violation per `rules/architecture.md`); mutate-on-read like llama-index `node_recency.py:222` (rejected — side effect on a read path).
**Consequences:** `build-retrieve-sql` SELECTs `c.created_at`; a pure `applyRecencyBias(chunks, now, decay)` is unit-tested with a fixed `now`.

### D2 — `max_chunks_per_document` is a deterministic hard cap applied before top_k + rerank

**Decision:** keep at most N highest-scored chunks per `document_id`, preserving score order, applied BEFORE `top_k` truncation and BEFORE reranking.
**Rationale:** no reference has a per-doc cap (blueprint Q2 negative); MMR is soft diversity + heavier (pairwise similarity) — YAGNI (`rules/parsimony-ladder.md`). A deterministic cap gives the exact "no document dominates" guarantee and is trivially testable.
**Alternatives considered:** port MMR (rejected — over-engineered for the need); SQL `ROW_NUMBER() OVER (PARTITION BY document_id)` (viable equivalent; rejected as default to keep retriever SQL simple + colocate with the post-retrieval rerank step — documented as acceptable if measured better).
**Consequences:** application order (cap → top_k → rerank) documented + asserted.

### D3 — `chunk_content_type` is a string default `"text"`, metadata-sourced, no DB migration

**Decision:** add `content_type: z.string().default('text')` to `ScoredChunkSchema`; source from `chunk.metadata.content_type` if present else `"text"`. No `chunks.content_type` column, no enum, until a concrete second value exists (M13/M14).
**Rationale:** corpus is text-only today; a column + enum + backfill is YAGNI (`rules/parsimony-ladder.md` rung 1). A defaulted response field sourced from existing `jsonb metadata` is the cheapest seam — multimodal only *populates* it, never *reshapes the contract*.
**Alternatives considered:** `chunks.content_type` column now (rejected — migration + backfill for a single value); r2r document-level `DocumentType` enum (rejected — wrong granularity, file-type not chunk content).
**Consequences:** `ScoredChunkSchema` gains `content_type`; serializer reads `metadata.content_type ?? 'text'`; SDK + OpenAPI reflect it.

### D4 — Reuse the rerank/filter wiring pattern verbatim (no new wiring abstraction)

**Decision:** thread the new knobs exactly like `rerank`/`filter` (M4): request schema → handler → retriever/pipeline → response → SDK → OpenAPI → analytics.
**Rationale:** DRY — the pattern is proven and the reviewers know it; a new wiring abstraction is YAGNI.
**Alternatives considered:** a generic "retrieval-knob registry" (rejected — over-engineering for 3 knobs).
**Consequences:** the parity test (M4) extends to cover the new knobs.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Time-decay distorts relevance (buries a relevant old chunk) | Medium | OFF-by-default; bounded/documented decay; test asserts `recency_bias=false` byte-identical to today; additive not multiplicative | impl |
| `chunk_content_type` scope-creeps into a full multimodal migration | Medium | D3 parsimony ADR — response field defaulting to `text`, no column/enum until M13/M14 needs it | impl |
| `max_chunks_per_document` interacts badly with `top_k`/rerank ordering | Low | Document + test the order (cap → top_k → rerank) | impl |
| Activating a deferred knob surfaces a latent retriever bug | Low | TDD RED tests against the previously-rejected inputs BEFORE removing the fail-fast | impl |
| Adding `created_at` to SELECT changes row mapping | Low | Additive column only; unit-test the SQL builder + row mapper | impl |

## Unresolved Questions

- Q1 — default `decay` value: pick so a 1-week-old chunk's recency term is a documented fraction (e.g., ~0.5 at the half-life). Resolved at impl in D1's ADR note; the test pins the chosen constant.
- Q2 — should `recency_bias` apply on `/v1/answers` retrieval stage identically to `/v1/retrievals`? Yes — both share the same retrieve path; the parity test enforces it.
- Q3 — (none further — every other decision resolved by the blueprint ADRs).

## Dependency Graph

```
Phase 1 (max_chunks_per_document) ──▶ Phase 4 (parity + isolation) ──▶ Final Phase (integration)
Phase 2 (recency_bias)          ──▶ Phase 4
Phase 3 (chunk_content_type)    ──▶ Phase 4

Phases 1, 2, 3 are independent of each other (different knobs, minimal file overlap in handlers)
and MAY be implemented in sequence; Phase 4 depends on all three; Final Phase depends on Phase 4.
```

---

## Phase 1: `max_chunks_per_document` (simplest — establishes the wiring pattern)

**Objective:** Activate the per-document cap end-to-end with a pure, deterministic capping function.

### T1.1 — Pure `capChunksPerDocument` function + unit tests

#### Objective
A pure function that caps chunks per `document_id`, preserving score order.

#### Why this step (action + reasoning)
1. **What:** create `cap-per-document.ts` exporting `capChunksPerDocument(chunks: ScoredChunk[], maxPerDoc: number): ScoredChunk[]`.
2. **Why now:** D2 makes this an original hard cap; isolating it as a pure function (no I/O) is the DIP-clean, testable unit — the retriever/handler just calls it. Doing it first (before removing the fail-fast) means the RED tests exist before behavior changes.

#### Evidence
`retrieve-params.ts:25` declares `max_chunks_per_document`; `vector-retriever.ts:82-88` currently throws. Blueprint D2 (no reference has a cap → original).

#### Files to edit
```
packages/core/src/domain/retrievers/_internal/cap-per-document.ts — NEW: the pure cap
packages/core/src/domain/retrievers/_internal/cap-per-document.test.ts — NEW: RED tests first
```

#### Deep file dependency analysis
New pure module; imports only the `ScoredChunk` type. No downstream break — called later by the retriever (T1.2).

#### Deep Dives
- Algorithm: group by `document_id`, within each group keep the top-`maxPerDoc` by `score` desc, then flatten preserving overall score order. Stable for ties (preserve input order).
- Invariants: output length ≤ input length; no document appears more than `maxPerDoc` times; score order preserved.
- Edge cases: `maxPerDoc` ≥ available per doc → no-op; empty input → `[]`; `maxPerDoc = 1` → each doc at most once.

#### Pseudo-code / Signatures
```pseudocode
function capChunksPerDocument(chunks, maxPerDoc):
  counts = {}
  out = []
  for c in chunks sorted by score desc (stable):   # input already score-desc from retriever
    n = counts[c.document_id] ?? 0
    if n < maxPerDoc: out.push(c); counts[c.document_id] = n + 1
  return out
# input:  [d1@0.9, d1@0.8, d2@0.7], maxPerDoc=1  → output: [d1@0.9, d2@0.7]
```

#### Tasks
1. Write RED tests (cap=1, cap>available no-op, empty, ties, order preserved).
2. Implement the function minimally.
3. REFACTOR for clarity.

#### TDD
```
RED:  test_caps_each_document_to_one_when_max_is_1() — asserts d1 appears once
RED:  test_is_noop_when_max_exceeds_available() — asserts input === output
RED:  test_returns_empty_for_empty_input()
RED:  test_preserves_score_order_across_documents()
GREEN: implement capChunksPerDocument
REFACTOR: None expected (single small function)
VERIFY: pnpm --filter @usetheo/rag-core test cap-per-document
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] All 4 RED tests pass — `pnpm --filter @usetheo/rag-core test cap-per-document` exits 0 with 4 passing
- [ ] Pass: cyclomatic complexity ≤ 10; `pnpm --filter @usetheo/rag-core test --coverage` shows coverage ≥ 100 on the new file; `pnpm -r lint` zero warnings; file ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-core test` green; `typecheck`; `lint`

### T1.2 — Remove the fail-fast + apply the cap in the retrieve path

#### Objective
`max_chunks_per_document` no longer throws; the cap is applied before top_k/rerank.

#### Why this step (action + reasoning)
1. **What:** delete the `max_chunks_per_document` throw in `vector-retriever.ts:82-88`; apply `capChunksPerDocument` after the SQL fetch and before `top_k` truncation, consistently in the retriever + the pipeline/handler.
2. **Why now:** T1.1's function exists + is tested; removing the guard is now safe (D2 order documented).

#### Evidence
`vector-retriever.ts:82-88` (the throw); `query.ts:38-43` (where rerank/top_k are applied — same spot for the cap).

#### Files to edit
```
packages/core/src/domain/retrievers/vector-retriever.ts — remove max_chunks throw; apply cap
packages/core/src/domain/pipeline/query.ts — apply cap consistently for /v1/answers path
packages/api/src/server/handlers/retrievals.ts — thread req.max_chunks_per_document (already in RetrieveParams; ensure HTTP schema accepts it)
packages/api/src/server/handlers/answers.ts — same
packages/core/src/domain/retrievers/vector-retriever.test.ts — integration test: cap applied
```

#### Deep file dependency analysis
`vector-retriever.ts` is called by the retrievals handler + the pipeline; removing the throw widens accepted input. `query.ts` `queryImpl` is the /v1/answers retrieve path — cap must apply there too for parity.

#### Deep Dives
- Order (D2): fetch candidates → `capChunksPerDocument` → `top_k` slice → optional rerank. Document this in a comment.
- Invariant: `workspace_id` SELECT unchanged; `top_k===0 → []` kept.
- Edge: `max_chunks_per_document` undefined → no cap (path unchanged).

#### Tasks
1. RED integration test: retriever with cap=1 returns ≤1 chunk/doc.
2. Remove the throw; apply the cap; document order.
3. Mirror in `query.ts` for the answers path.

#### TDD
```
RED:  test_retriever_caps_chunks_per_document_when_set() — integration, real-ish rows
RED:  test_retriever_unchanged_when_cap_absent()
GREEN: remove throw + apply cap in retriever + pipeline
REFACTOR: extract the cap+top_k+rerank order into a small documented helper if it clarifies
VERIFY: pnpm --filter @usetheo/rag-core test vector-retriever
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] The two RED tests pass — `pnpm --filter @usetheo/rag-core test vector-retriever` exits 0; the previously-throwing `max_chunks_per_document` input now returns capped results
- [ ] `recency_bias`/other knobs untouched; isolation SELECT unchanged
- [ ] Pass: complexity ≤ 10; coverage ≥ 90% changed files; lint; size ≤ 500

#### DoD
- [ ] core + api tests green; typecheck; lint

### T1.3 — Wire `max_chunks_per_document` on HTTP + SDK + OpenAPI + analytics

#### Objective
The knob is accepted on both endpoints, typed in the SDK, documented in OpenAPI, and recorded in analytics.

#### Why this step (action + reasoning)
1. **What:** add `max_chunks_per_document` to both HTTP request schemas, the SDK `RetrievalParams`/`AnswerParams`, and the `QueryEvent` + query_events insert.
2. **Why now:** completes the wiring triad (caller + integration + runtime metric) for this knob per `rules/cycle-implement.md`.

#### Evidence
`retrievals.ts:79-80` (rerank in HTTP schema — the pattern); `sdk/types.ts:31-42` (RetrievalParams); `analytics-sink.ts:16-43` (QueryEvent).

#### Files to edit
```
packages/api/src/server/handlers/retrievals.ts — add max_chunks_per_document to RetrievalRequestSchema
packages/api/src/server/handlers/answers.ts — add to AnswerRequestSchema
packages/sdk/src/types.ts — add to RetrievalParams + AnswerParams
packages/api/src/server/store/analytics-sink.ts — add optional max_chunks_per_document to QueryEvent
packages/api/src/server/store/analytics-sink-pg.ts — insert the new field
packages/core/src/infrastructure/db/migrations/00NN_retrieval_parity.sql — NEW: ADD COLUMN max_chunks_per_document
```

#### Deep file dependency analysis
Request schemas feed the handlers; SDK types are the public consumer contract; analytics insert must null-coerce the optional field. The migration is additive (`ADD COLUMN IF NOT EXISTS`).

#### Deep Dives
- HTTP bound: `z.number().int().min(1).max(50).optional()` (mirror `top_k≤50` HTTP tightening).
- Analytics: record the value (low cardinality); nullable column.

#### Tasks
1. RED: handler test posts `max_chunks_per_document` and it is honored + recorded.
2. Add schema fields, SDK fields, analytics field + column.

#### TDD
```
RED:  test_retrievals_endpoint_accepts_and_records_max_chunks_per_document()
RED:  test_answers_endpoint_accepts_max_chunks_per_document()
GREEN: add fields across schema/SDK/analytics + migration
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-api test retrievals answers
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] Both endpoints accept + honor the knob — `pnpm --filter @usetheo/rag-api test` asserts a `query_events` row carries `max_chunks_per_document`
- [ ] SDK types compile — `pnpm --filter @usetheo/rag-sdk typecheck` exits 0; OpenAPI reflects the field (declarative via `createRoute`)
- [ ] Pass: `pnpm -r lint` zero warnings; every changed file ≤ 500 lines; `pnpm --filter @usetheo/rag-core test --coverage` coverage ≥ 90 on changed files ≥ 90%

#### DoD
- [ ] api + sdk tests green; typecheck; lint; migration applies cleanly

---

## Phase 2: `recency_bias`

**Objective:** Activate recency biasing with a pure, clock-injected decay over `created_at`.

### T2.1 — SELECT `created_at` in the retrieve SQL + map it onto the row

#### Objective
Chunks carry their `created_at` out of the retriever so recency can be computed.

#### Why this step (action + reasoning)
1. **What:** add `c.created_at` to the SELECT in `build-retrieve-sql.ts`; map it into the internal row (not necessarily the response).
2. **Why now:** recency (T2.2) needs the timestamp; `chunks.created_at` already exists (schema.ts:312) so no migration.

#### Evidence
`build-retrieve-sql.ts:44-52` (current SELECT, no created_at); `schema.ts:312` (`chunks.created_at`).

#### Files to edit
```
packages/core/src/domain/retrievers/_internal/build-retrieve-sql.ts — add c.created_at to SELECT
packages/core/src/domain/retrievers/_internal/build-retrieve-sql.test.ts — assert created_at in SQL
packages/core/src/domain/retrievers/vector-retriever.ts — map created_at onto the internal row
```

#### Deep file dependency analysis
The SQL builder output is consumed by the retriever's row mapper; adding a column requires the mapper to read it. Response shape unchanged (created_at is internal unless recency uses it).

#### Deep Dives
- Invariant: existing placeholder order + columns unchanged; only append `c.created_at`.
- Edge: rows always have `created_at` (`defaultNow()` — schema.ts:312), so no null handling needed, but code defends with a fallback anyway.

#### TDD
```
RED:  test_build_retrieve_sql_selects_created_at()
RED:  test_retriever_row_carries_created_at()
GREEN: add the column + mapping
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-core test build-retrieve-sql vector-retriever
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] SQL contains `c.created_at`; row exposes it; existing tests still green
- [ ] Pass: `pnpm -r lint` zero warnings; every changed file ≤ 500 lines; `pnpm --filter @usetheo/rag-core test --coverage` coverage ≥ 90 on changed files

#### DoD
- [ ] core tests green; typecheck; lint

### T2.2 — Pure `applyRecencyBias(chunks, now, decay)` with injected clock

#### Objective
Deterministic additive decay re-weighter.

#### Why this step (action + reasoning)
1. **What:** create `recency-bias.ts` exporting `applyRecencyBias(chunks, now, decay)` returning re-scored + re-sorted chunks.
2. **Why now:** D1 formula; injected `now` makes it deterministic (`rules/testing.md § 6`); mirrors llama-index `node_recency.py:204-205` WITHOUT the mutate-on-read.

#### Evidence
Blueprint D1; `node_recency.py:204-205` (formula); `test_base.py:258-300` (deterministic test shape).

#### Files to edit
```
packages/core/src/domain/retrievers/_internal/recency-bias.ts — NEW pure re-weighter
packages/core/src/domain/retrievers/_internal/recency-bias.test.ts — NEW RED tests (fixed now)
```

#### Deep Dives
- Formula (D1): `final = score + (1 - decay) ** hoursSince(created_at, now)`, `hoursSince = max(0, (now - created_at)/3600000)`.
- Invariants: `decay ∈ (0,1)`; recency term ∈ (0,1]; same-age chunks get equal bias (relative order among them unchanged); NEVER mutates input timestamps.
- Edge: empty input → `[]`; a chunk with `created_at` in the future → `hoursSince` clamped to 0 (term = 1, max recency), documented.

#### Pseudo-code / Signatures
```pseudocode
function applyRecencyBias(chunks, now, decay):
  for c in chunks:
    h = max(0, (now - c.created_at) / 3_600_000)
    c.score = c.score + (1 - decay) ** h
  return chunks sorted by score desc (stable)
# fixed now → deterministic ordering (test asserts newest-first at small decay)
```

#### TDD
```
RED:  test_newest_chunk_ranks_first_at_strong_decay() — fixed now, decay near 0
RED:  test_ordering_barely_changes_at_weak_decay() — decay near 1
RED:  test_empty_input_returns_empty()
RED:  test_future_created_at_is_clamped_not_negative()
RED:  test_does_not_mutate_created_at()
GREEN: implement applyRecencyBias
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-core test recency-bias
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] All 5 RED tests pass; deterministic under fixed `now`
- [ ] Pass: cyclomatic complexity ≤ 10; `pnpm --filter @usetheo/rag-core test --coverage` coverage ≥ 100 on the new file; `pnpm -r lint` zero warnings; file ≤ 500 lines

#### DoD
- [ ] core tests green; typecheck; lint

### T2.3 — Remove the fail-fast + wire `recency_bias` end-to-end

#### Objective
`recency_bias` works on both endpoints + SDK + OpenAPI + analytics; `false` is byte-identical to today.

#### Why this step (action + reasoning)
1. **What:** delete the `recency_bias` throw (`vector-retriever.ts:90-95`); apply `applyRecencyBias` when the flag is set (injecting a real clock at the composition root); thread across handlers/SDK/OpenAPI/analytics.
2. **Why now:** T2.1 (created_at) + T2.2 (function) are ready; removing the guard is safe.

#### Evidence
`vector-retriever.ts:90-95`; `analytics-sink.ts` (add recency_bias); `retrievals.ts`/`answers.ts` (HTTP schema — recency_bias already in RetrieveParams, add to HTTP body).

#### Files to edit
```
packages/core/src/domain/retrievers/vector-retriever.ts — remove throw; apply recency when set (inject clock)
packages/core/src/domain/pipeline/query.ts — apply on the answers retrieve path
packages/api/src/server/handlers/retrievals.ts — recency_bias in RetrievalRequestSchema
packages/api/src/server/handlers/answers.ts — recency_bias in AnswerRequestSchema
packages/sdk/src/types.ts — recency_bias in RetrievalParams + AnswerParams
packages/api/src/server/store/analytics-sink.ts — recency_bias in QueryEvent
packages/api/src/server/store/analytics-sink-pg.ts — insert recency_bias
packages/core/src/infrastructure/db/migrations/00NN_retrieval_parity.sql — ADD COLUMN recency_bias
packages/core/src/domain/retrievers/vector-retriever.test.ts — integration: recency changes order; false = identical
```

#### Deep Dives
- Clock injection: the retriever receives a `now()` provider (or `Date.now` at the composition root; the unit test injects a fixed clock). NO wall-clock read inside the pure function.
- Invariant (critical): `recency_bias=false` produces byte-identical results to today (test asserts).
- Order vs cap/rerank: recency re-weights scores BEFORE the cap + top_k + rerank (recency changes which chunks are "top").

#### TDD
```
RED:  test_recency_true_reorders_toward_recent() — integration, injected clock
RED:  test_recency_false_is_byte_identical_to_baseline() — snapshot equality
RED:  test_retrievals_and_answers_accept_and_record_recency_bias()
GREEN: remove throw + wire everywhere + migration
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-core test vector-retriever && pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] recency_bias honored on both endpoints; `false` identical to today; analytics records it
- [ ] SDK + OpenAPI reflect `recency_bias`; `drizzle-kit migrate` applies the new column with exit 0
- [ ] Pass: complexity; coverage ≥ 90%; lint; size

#### DoD
- [ ] core + api + sdk tests green; typecheck; lint

---

## Phase 3: `chunk_content_type`

**Objective:** Every response chunk carries `content_type` (default `text`, metadata-sourced).

### T3.1 — Add `content_type` to `ScoredChunkSchema` + serializer sourcing

#### Objective
`content_type` present on every `ScoredChunk`, defaulting to `text`.

#### Why this step (action + reasoning)
1. **What:** add `content_type: z.string().default('text')` to `ScoredChunkSchema`; populate from `metadata.content_type ?? 'text'` where chunks are built into the response.
2. **Why now:** D3 — the cheapest forward-compat seam; metadata-sourced, no migration.

#### Evidence
`scored-chunk.ts:10-22` (current shape, no content_type); blueprint D3; llama-index `schema.py:779-780` (mimetype default pattern).

#### Files to edit
```
packages/core/src/contract/chunk/scored-chunk.ts — add content_type field (default 'text')
packages/core/src/domain/retrievers/vector-retriever.ts — populate content_type from metadata ?? 'text'
packages/core/src/contract/chunk/scored-chunk.test.ts — assert default + metadata sourcing
```

#### Deep file dependency analysis
`ScoredChunkSchema` is the response contract (consumed by retrieval-response + handlers + reranker + SDK). A **defaulted** field is backward-compatible (old callers ignore it; parsing old data yields `'text'`).

#### Deep Dives
- Sourcing: `content_type = (chunk.metadata?.content_type as string) ?? 'text'`.
- Invariant: existing fields unchanged; reranker (returns ScoredChunk[]) must preserve content_type.
- Edge: metadata absent → `'text'`; metadata.content_type non-string → coerce/default to `'text'`.

#### TDD
```
RED:  test_scored_chunk_defaults_content_type_to_text()
RED:  test_scored_chunk_sources_content_type_from_metadata()
GREEN: add field + sourcing
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-core test scored-chunk vector-retriever
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] Every ScoredChunk carries `content_type` (default `text`) — `pnpm --filter @usetheo/rag-core test scored-chunk` asserts default + metadata sourcing
- [ ] Reranker output preserves content_type
- [ ] Pass: `pnpm -r lint` zero warnings; every changed file ≤ 500 lines; `pnpm --filter @usetheo/rag-core test --coverage` coverage ≥ 90 on changed files

#### DoD
- [ ] core tests green; typecheck; lint

### T3.2 — Reflect `content_type` in SDK response type + OpenAPI + both endpoints

#### Objective
The SDK response type + OpenAPI carry `content_type`; both endpoints return it.

#### Why this step (action + reasoning)
1. **What:** add `content_type` to the SDK `ScoredChunk` response type; confirm OpenAPI reflects it (declarative); integration-test both endpoints' responses.
2. **Why now:** completes the response wiring for the field.

#### Evidence
`sdk/types.ts` (response types); retrievals/answers handlers serialize ScoredChunk.

#### Files to edit
```
packages/sdk/src/types.ts — add content_type to the ScoredChunk response type
packages/api/src/server/handlers/retrievals.test.ts — assert response chunks carry content_type
packages/api/src/server/handlers/answers.test.ts — assert answer sources carry content_type
```

#### TDD
```
RED:  test_retrievals_response_chunks_carry_content_type()
RED:  test_answers_sources_carry_content_type()
GREEN: add SDK type; verify OpenAPI declarative reflection
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-api test && pnpm --filter @usetheo/rag-sdk typecheck
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] Both endpoints' responses carry `content_type` — `pnpm --filter @usetheo/rag-api test` asserts it; `pnpm --filter @usetheo/rag-sdk typecheck` exits 0
- [ ] Pass: `pnpm -r lint` zero warnings; every changed file ≤ 500 lines; `pnpm --filter @usetheo/rag-core test --coverage` coverage ≥ 90 on changed files

#### DoD
- [ ] api + sdk green; typecheck; lint

---

## Phase 4: Parity + isolation

**Objective:** Prove the HTTP knob-set == library knob-set and tenant isolation holds.

### T4.1 — HTTP↔library knob-set parity test (M4 pattern)

#### Objective
A test that fails if the HTTP retrieval knob-set drifts from the library `RetrieveParams` knob-set.

#### Why this step (action + reasoning)
1. **What:** extend/add a parity test asserting the set of retrieval knobs accepted by `/v1/retrievals` equals the library `RetrieveParams` knob-set (minus internal-only `workspaceId`), and that `/v1/answers` accepts the two new knobs identically.
2. **Why now:** D4 — mirrors M4 `filter-parity`; prevents future drift.

#### Evidence
`knowledge-base/discoveries/blueprints/filter-parity-sql-blueprint.md` (parity pattern); `retrieve-params.ts` (library knob-set).

#### Files to edit
```
packages/api/src/server/handlers/retrieval-parity.test.ts — NEW parity test
```

#### TDD
```
RED:  test_http_retrieval_knob_set_equals_library_retrieve_params_minus_internal()
RED:  test_answers_accepts_recency_bias_and_max_chunks_identically()
GREEN: (schemas already aligned from Phases 1-3) — the test passes once wiring is complete
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-api test retrieval-parity
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] Parity test green — `pnpm --filter @usetheo/rag-api test retrieval-parity` exits 0; it would fail if a knob were added to `RetrieveParams` but not the HTTP schema
- [ ] Pass: `pnpm -r lint` zero warnings; every changed file ≤ 500 lines

#### DoD
- [ ] api green; typecheck; lint

### T4.2 — Cross-tenant isolation still holds with the new knobs

#### Objective
The new knobs never widen tenant scope.

#### Why this step (action + reasoning)
1. **What:** an integration test that sets recency_bias + max_chunks + reads content_type as tenant A and asserts zero tenant-B rows leak.
2. **Why now:** invariant #2/#3 (`theo-data/CLAUDE.md`) — any retrieval change must re-prove isolation.

#### Evidence
`retrieve-params.ts` workspaceId comment (issue #61 isolation 2nd layer).

#### Files to edit
```
packages/core/src/domain/retrievers/vector-retriever.isolation.test.ts — extend with the new knobs
```

#### TDD
```
RED:  test_new_knobs_do_not_leak_cross_tenant() — tenant A query with all 3, asserts only A's chunks
GREEN: (isolation SELECT unchanged) — passes
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-core test isolation
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] Isolation test green with all three features active — `pnpm --filter @usetheo/rag-core test isolation` asserts zero cross-tenant rows
- [ ] Pass: `pnpm -r lint` zero warnings on changed files

#### DoD
- [ ] core green; typecheck; lint

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | `max_chunks_per_document` fail-fast removed + cap works | T1.1, T1.2 | Pure cap fn + retriever/pipeline application |
| 2 | `max_chunks_per_document` on HTTP+SDK+OpenAPI+analytics | T1.3 | Wiring triad |
| 3 | `recency_bias` needs created_at | T2.1 | SQL SELECT + row map |
| 4 | `recency_bias` decay fn (deterministic) | T2.2 | Pure clock-injected re-weighter |
| 5 | `recency_bias` fail-fast removed + wired | T2.3 | Remove throw + wire everywhere; false = identical |
| 6 | `chunk_content_type` on response | T3.1 | Schema field + metadata sourcing |
| 7 | `chunk_content_type` on SDK+OpenAPI+both endpoints | T3.2 | Response wiring |
| 8 | HTTP↔library knob-set parity | T4.1 | Parity test (M4 pattern) |
| 9 | Isolation preserved | T4.2 | Cross-tenant test |
| 10 | Negative/edge cases (empty, cap=1, invalid → 4xx) | T1.1, T2.2, T1.3/T2.3 (schema bounds) | Unit + handler tests |

**Coverage: 10/10 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected (≤ 500 lines per changed file, per `rules/architecture.md`)
- [ ] CHANGELOG.md updated under `[Unreleased]`
- [ ] Backward compatibility preserved — `ScoredChunk.content_type` is defaulted; both knobs additive; `recency_bias=false` byte-identical to today
- [ ] Plan-specific: parity test green; isolation test green; analytics records all three
- [ ] Runtime-metric proof — a query_events row is observed carrying `recency_bias` / `max_chunks_per_document` in an integration test (not just compiled)
- [ ] Plan archived after `/review` = READY_TO_MERGE + PR merged

## Failure scenarios (external I/O — Postgres)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `postgres:chunks` (DB) | query returns rows with the new `created_at` column absent (old snapshot / view drift) | unit-test the row mapper with a row missing `created_at` | mapper defaults recency term safely (clamped), no crash; recency has no effect for that row |
| `postgres:chunks` (DB) | empty result set with `recency_bias=true` / `max_chunks_per_document=N` | integration test with an empty collection | both features are no-ops; response is `results: []`, no error |
| `postgres:query_events` (DB) | analytics insert fails after a successful retrieval | existing `recordAnalyticsSafe` fire-and-forget path (unchanged) | retrieval result still returned; analytics failure swallowed by the existing safe wrapper (no new behavior) |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** Validate all three features in a real workload.

### Execution
```
pnpm -r test          # unit + integration
pnpm -r typecheck     # zero type errors
pnpm -r lint          # zero warnings
pnpm --filter @usetheo/rag-api test   # endpoint integration incl. parity + isolation
```

### Acceptance Criteria
- [ ] All suites green (unit + integration) — `pnpm -r test` exits 0
- [ ] Coverage ≥ 90% on changed files (pure fns 100%)
- [ ] Zero type errors (`pnpm -r typecheck` exits 0); zero lint warnings (`pnpm -r lint` exits 0)
- [ ] Runtime-metric proof — a query_events row observed with `recency_bias` + `max_chunks_per_document` in an integration test
- [ ] Failure scenarios green — the 3 `## Failure scenarios` rows exercised by `pnpm --filter @usetheo/rag-core test` (empty-set no-op; missing-`created_at` clamp; analytics-insert-fail swallowed)
- [ ] `recency_bias=false` snapshot byte-identical to the pre-change baseline

### If Validation Fails
1. Separate plan-caused vs pre-existing failures
2. Fix all plan-caused failures
3. Re-run the chain
4. Log pre-existing issues in the PR description (do not block)
