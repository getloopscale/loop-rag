# Plan: r4-api-retrievals — `POST /v1/retrievals` (vector MVP)

> **Version 1.0** — implements `POST /v1/retrievals` in `@usetheo/rag-api` exposing R1.4's `createVectorRetriever` over HTTP via Hono + Zod. MVP supports `strategy: 'vector'` only; `keyword`/`hybrid` return 501 until R2.1 ships (CLAUDE.md #4). Zero net-new dependencies — reuses `@usetheo/rag/retrievers` + `@usetheo/rag/embedders` + Drizzle + pg. First consumer of the real corpus enabled by `r4-api-worker-pipeline-wiring` (rc.12).

## Goal

> "Implement `POST /v1/retrievals` in `@usetheo/rag-api` such that against a corpus of 5 deterministically-seeded chunks pre-loaded via `pipeline.ingest`, a POST body `{collection_id, query, strategy: 'vector', top_k: 5}` returns HTTP 200 with `response.results.length === 5` AND `response.results[0].score > 0.7` AND `response.results[0].chunk.text` contains the seeded keyword, measured by the new integration test `packages/api/tests/integration/retrievals-pg.integration.test.ts` GREEN against real pgvector at `THEORAG_PG_URI`."

## Context

This slice is the next R4.1 fatia after `r4-api-worker-pipeline-wiring` released as `v0.0.0-rc.12` (2026-06-07). Per [`packages/api/ROADMAP.md § R4.1.4`](../../../packages/api/ROADMAP.md) and [`CLAUDE.md § Fase 4`](../../../CLAUDE.md), R4.1.4 is the first consumer of the real corpus the rc.12 release enabled — without it, no downstream retrieval evidence is possible.

### Inputs consumed

- **Blueprint v1.0**: `.claude/knowledge-base/discoveries/blueprints/r4-api-retrievals-blueprint.md` (`/discover-confidence` verdict **SHIPPABLE_WITH_CAVEATS 89**). 5 ADRs (D1-D5) and 6 recommendations consumed verbatim. Soft cap `soft_floor_citation_density_low` is acknowledged — does not block plan synthesis.
- **R4.1.3 precedent** (DONE): `documents-pg.integration.test.ts` pattern for real-pgvector integration with `setupCleanDb({beforeEach, afterAll})`. Mirror as scaffolding.
- **R1.4 createVectorRetriever** (DONE, rc.7): `packages/rag/src/retrievers/vector-retriever.ts` exposes `Retriever.retrieve(queryVector, {topK, filter, collection_id})` + `composeFilter(filter, builder)` + `ensureHnswIndex(pool)`.
- **R1.5 pipeline.ingest** (DONE via rc.12): allows pre-seeding deterministic corpus.
- **createApp DIP slot** (DONE rc.10 + extended in R4.1.3): `createApp({pool, embedder?})` already accepts pool injection; the embedder slot is documented in the blueprint synthesis.

### Project rules consulted (Step 0)

- `.claude/rules/architecture.md § 2 (DIP)` — handler depends on `Retriever` interface, NOT on pgvector concrete. The lib already provides the interface; api consumes via DI through `createApp`.
- `.claude/rules/architecture.md § Module hygiene` — every NEW file ≤ 500 LoC (default; no project-specific override).
- `.claude/rules/testing.md § 2 Pyramid` — unit tests for handlers (mocked retriever); integration test against real pgvector; e2e level via dogfood scenario `s003-vector-retrieval-top1` (declared in ROADMAP, sliced for follow-up).
- `.claude/rules/code-quality-golden-rule.md` — every new public export (`registerRetrievalsRoutes`) needs wiring triad (caller + integration test + runtime metric).
- `.claude/rules/plan-confidence-golden-rule.md` — Coverage Matrix 100%; ADR alternatives mandatory; no fabricated citations.
- **Unbreakable Rule 9 (Não Reinvente)** — reuse `createVectorRetriever` + `composeFilter` + `ensureHnswIndex` from R1.4; NO SQL reimplementation in api (blueprint D4).
- **Unbreakable Rule 11 (YAGNI)** — no offset pagination; no rerank; no streaming; no hybrid (returns 501); top_k ceiling 50 not 1000.

### Codebase signal verified

| File | Today | This slice |
|---|---|---|
| `packages/api/src/server/app.ts` | `createApp({pool?, embedder?, queue?})` per R4.1.2 + R4.1.3. Registers documents routes. | Adds `registerRetrievalsRoutes(app, deps)` invocation. |
| `packages/api/src/server/handlers/documents.ts` | R4.1.3 precedent — POST /v1/documents/raw + 422 empty_content + 422 invalid filter (none yet but pattern is locked) | Mirror for `handlers/retrievals.ts` (NEW). |
| `packages/rag/src/retrievers/vector-retriever.ts` | `createVectorRetriever({pool, embedder})` returns `Retriever`. | Unchanged. Imported as-is. |
| `packages/rag/src/core/retrieval/` | Existing contract Zod schemas (R0.1): `RetrieveParams`, `RetrievalResponse`, `RetrievalStrategy`, `MetadataFilter`, `ScoredChunk` | Verify these match our HTTP body 1:1; if not, extend rather than reimplement. |
| `packages/api/tests/integration/_helpers/db.ts` | `setupCleanDb` + `getPool` + `ensureHnswIndex` | Reused. |

### Out-of-scope (other backlog slices)

- Hybrid + keyword strategies — CLAUDE.md #4 (returns 501 in this slice)
- Reranking (R2.2)
- Streaming SSE (R3.3)
- Pagination via offset (deferred per blueprint D2)
- Dogfood s003 scenario (separate slice once retrieval gate is integration-test-green)
- POST `/retry` for retrievals (not applicable — retrieval is GET-shaped semantically; we use POST for body convenience)

## Objective

- [ ] `packages/api/src/server/handlers/retrievals.ts` (NEW) implements `POST /v1/retrievals` Zod schema + handler delegating to `createVectorRetriever` from R1.4
- [ ] Handler rejects `strategy: 'keyword' | 'hybrid'` with HTTP 501 + body `{error: 'strategy_not_implemented', strategy, available: ['vector']}`
- [ ] Handler rejects empty `query` with HTTP 400 + body `{error: 'empty_query'}`
- [ ] Handler rejects unknown filter operator with HTTP 422 + body `{error: 'unsupported_operator', operator}`
- [ ] Handler rejects unknown `collection_id` with HTTP 404 + body `{error: 'collection_not_found', id}`
- [ ] `top_k` validates as `z.number().int().min(1).max(50).default(5)` (blueprint D2)
- [ ] Filter Zod schema supports 7 operators: `$eq, $gt, $gte, $lt, $lte, $in, $and` (blueprint D3); `composeFilter` extended in R1.4 if needed
- [ ] `createApp({pool, embedder})` injects the embedder slot; default is OpenAI when `OPENAI_API_KEY` set, stub otherwise (mirrors worker-stage-executor.ts pattern from rc.12)
- [ ] Embedder shared with the worker (`createOpenAIEmbedder` / `createStubEmbedder` from `@usetheo/rag/embedders`)
- [ ] NEW integration test `packages/api/tests/integration/retrievals-pg.integration.test.ts` seeds 5 chunks via `pipeline.ingest`; POSTs query; asserts `results.length === 5` AND `results[0].score > 0.7` AND text-match
- [ ] Contract tests `packages/api/tests/contract/retrievals.contract.test.ts` (NEW) cover all 4 error paths (501 / 400 / 422 / 404) + happy path with mocked retriever
- [ ] `composeFilter` (R1.4 lib) extended to support `$gte, $lte, $in, $and` if not already present; new unit tests in lib
- [ ] ROADMAP `packages/api/ROADMAP.md § R4.1.4` status updated DONE; CHANGELOG `[Unreleased] § Added` entry
- [ ] `/code-quality` PASS; `/review` READY_TO_MERGE; rc.13 cut after merge

## ADRs

### D1 — Borrow r2r's request topology, port to Zod (NOT pydantic translation)

**Decision**: HTTP body shape = `{ query: string, strategy: 'vector', top_k?: number, filter?: MetadataFilter, collection_id: string }` (top-level, NO nested `search_settings` object).

**Rationale**:
- Blueprint D1: r2r's nested `search_settings` is FastAPI/pydantic idiom with `merge_search_settings` logic that adds 14 LoC of corner-case handling. Flatten makes Zod validation + `@hono/zod-openapi` doc generation cheaper.
- Inquebrável Rule 11 (YAGNI): no need for the merge-with-default-override semantics in MVP.
- `architecture.md § Module hygiene`: keeping the Zod schema flat keeps `handlers/retrievals.ts` under 200 LoC.

**Alternatives considered**:
- (b) Verbatim port of `SearchMode + SearchSettings` with discriminated union and merge logic — rejected as over-engineered; 14 LoC of corner-case handling for zero MVP value
- (c) Nested `{query, settings: {top_k, filter}}` shape — rejected because adds no flexibility but doubles the validation surface

**Consequences**: future hybrid/keyword strategies expand `strategy` union additively; nested settings remain available IF a concrete need surfaces (R2.1 hybrid case).

### D2 — `top_k` default=5, ceiling=50

**Decision**: `top_k: z.number().int().min(1).max(50).default(5)`.

**Rationale**:
- Blueprint D2: ROADMAP gate is "top-1 score > 0.7 + 5 items + p95 < 500ms". Default 5 hits the gate directly.
- Smaller ceiling = simpler SLA. pgvector HNSW degrades after ~100 unless `ef_search` is bumped; we're not ready to expose that knob.

**Alternatives considered**:
- (b) Borrow r2r `limit=10, ceiling=1000` verbatim — rejected: 1000 invites pathological queries with no SLA
- (c) `top_k=10, ceiling=20` — rejected: over-budget for the 5-item gate

**Consequences**: ROADMAP gate naturally green; offset pagination deferred (YAGNI).

### D3 — Filter DSL — 7-operator MVP subset

**Decision**: MVP filter supports `$eq, $gt, $gte, $lt, $lte, $in, $and` (7 operators). Other operators return 422 `unsupported_operator`.

**Rationale**:
- Blueprint D3: `composeFilter` from R1.4 already supports `$eq, $gt, $lt`. Adding `$gte, $lte, $in, $and` is mechanical extension.
- `$like`/`$ilike` blur into the R2.1 keyword strategy (out-of-scope for vector MVP).
- `$overlap` mismatches our singular `collection_id: string` slot.
- `$or` deferred — no concrete demand.

**Alternatives considered**:
- (b) Borrow r2r's full 12-operator set — rejected: scope creep, premature
- (c) 3-operator minimum `$eq, $in, $and` — rejected: ranges (`$gt`/`$lt`) are very common for `metadata.created_at` queries

**Consequences**: future hybrid/keyword strategies add `$like`/`$ilike` additively; explicit operator list in Zod schema makes 422 errors descriptive.

### D4 — Reuse `createVectorRetriever` from R1.4 — NO SQL reimplementation

**Decision**: `handlers/retrievals.ts` calls `retriever.retrieve(queryVector, {topK, filter, collection_id})` where `retriever = createVectorRetriever({pool, embedder})` is built once at app boot and stored on `RetrievalsRoutesDeps`.

**Rationale**:
- Blueprint D4 + Inquebrável Rule 9: R1.4 already has tested SQL builder + HNSW index helper. Reimplementing in api violates DRY.
- `architecture.md § 2 DIP`: api depends on lib's `Retriever` interface, NOT on Drizzle/pg directly.

**Alternatives considered**:
- (b) Inline pgvector SQL in handler — rejected: violates DRY + reinventing R1.4
- (c) Wrap `createVectorRetriever` in an api-side adapter — rejected: YAGNI, no functionality to add at adapter layer

**Consequences**: handler stays under ~150 LoC; future retriever swap (Matryoshka, BM25) is a lib-level change with zero api edits.

### D5 — Zero net-new dependencies

**Decision**: ZERO new entries in `packages/api/package.json` or `packages/rag/package.json` for this slice.

**Rationale**:
- Blueprint D5: every dep r2r uses maps to either we-have-equivalent (Hono/Zod/Drizzle/pg/openai) or out-of-scope (litellm, numpy, networkx).
- Inquebrável Rule 9: don't reinvent, but ALSO don't add deps when existing ones suffice.

**Alternatives considered**:
- (b) Add `tiny-rrf` for score fusion — rejected: out-of-scope (R2.1 hybrid)
- (c) Add `tiny-bm25` — rejected: out-of-scope (R2.1 keyword)

**Consequences**: pnpm lockfile changes only via transitive updates; no audit pollution.

### D6 — Embedder shared with the worker via `createApp({embedder})` slot

**Decision**: `createApp` gains an `embedder?: Embedder` slot. When absent, default fallback mirrors `worker-stage-executor.ts` (rc.12): OpenAI when `OPENAI_API_KEY` set, stub otherwise. Both the worker and the retrievals handler consume the SAME singleton.

**Rationale**:
- DRY: a single embedder selection rule lives in one place.
- DIP: handlers receive the embedder via injection; tests mock it freely.
- Consistency: a deterministic stub in CI (no OpenAI cost), real OpenAI in production with no code branches in handler.

**Alternatives considered**:
- (b) Inline embedder selection inside `handlers/retrievals.ts` — rejected: duplicates worker-stage-executor.ts logic; two sources of truth
- (c) Per-request embedder override via header — rejected: YAGNI; no operator scenario for it

**Consequences**: a small refactor of `worker-stage-executor.ts` to consume the injected embedder instead of constructing internally (deferred to follow-up if not free); handlers get a clean `RetrievalsRoutesDeps.embedder` slot. Existing R4.1.3 worker tests continue to work because they inject the embedder via the same DI seam.

### D7 — Integration test pattern designed (NOT borrowed)

**Decision**: integration test pre-seeds a deterministic 5-chunk corpus via `pipeline.ingest` (NOT via raw INSERT) and asserts `results[0].score > 0.7` + `results.length === 5` + text-match.

**Rationale**:
- Blueprint Q4 synthesis: neither r2r (existence-checks against live server) nor anythingllm (unit-only) gives a directly-borrowable score-threshold pattern. We design ours.
- Mirror R4.1.3 `documents-pg.integration.test.ts` pattern: `setupCleanDb({beforeEach, afterAll})` + raw `pg.Pool` + `THEORAG_PG_URI` env gate.
- Use the real `pipeline.ingest` (now shipped rc.12) so the corpus matches production storage shape.

**Alternatives considered**:
- (b) Raw INSERT into `chunks` + `embeddings` tables — rejected: bypasses the slice this release just enabled; corpus shape may drift from production
- (c) Mock the entire pgvector — rejected: this is integration test by definition; mocking defeats the purpose

**Consequences**: test runs only when `THEORAG_PG_URI` is set + `OPENAI_API_KEY` set OR stub embedder is used (deterministic); test is slow (~3s) but reliable.

## Dependency Graph

```
T0.1 (preflight) → T1.1 (lib: composeFilter extension + unit tests) → T2.1 (api: Zod schema + contract tests RED)
                                                                  ↓
T3.1 (api: handler implementation GREEN) ← T2 RED tests proven
                                       ↓
T4.1 (api: createApp embedder slot + worker refactor) ← independent of T3, BLOCKS T5
                                       ↓
T5.1 (api: integration test pre-seed + assert) ← T3 + T4
                                       ↓
T6 (close-out: ROADMAP + CHANGELOG + dogfood scenario s003 placeholder + /code-quality + /review)
```

T1.1 and T2.1 can run in parallel after T0.1 (different packages). T4.1 unblocks T5.1. T5.1 is the Goal gate.

## Phases

### T0.1 — Preflight (path validation + env probes)

**Goal**: confirm test runner config picks up new test paths; confirm `THEORAG_PG_URI` accepting + pgvector available; confirm `composeFilter` current operator set.

#### Files to edit

- `packages/api/vitest.contract.config.ts` (verify) — contract test glob
- `packages/api/vitest.integration.config.ts` (verify) — integration glob
- `packages/rag/src/retrievers/vector-retriever.ts` (read only)
- `packages/rag/src/retrievers/compose-filter.ts` (read only) — confirm current operator support

#### Deep file dependency analysis

T0 reads only; no edits unless config gap surfaces. If `vitest.contract.config.ts` glob doesn't include `tests/contract/retrievals.contract.test.ts` path pattern, add it in this task (do NOT defer to T2).

#### TDD

No new tests in T0; this is preflight.

#### Acceptance Criteria

- [ ] `packages/api/vitest.contract.config.ts` glob includes `tests/contract/**/*.test.ts` (confirm; if not, fix in this task)
- [ ] `packages/api/vitest.integration.config.ts` glob includes `tests/integration/**/*.integration.test.ts` (confirm; if not, fix)
- [ ] `pg_isready -h localhost -p 5433` returns ready (or operator updates `THEORAG_PG_URI` accordingly)
- [ ] `packages/rag/src/retrievers/compose-filter.ts` operator set inventoried (confirm whether `$gte, $lte, $in, $and` already supported or need extension in T1)

#### DoD

- [ ] Inventory file at path `packages/api/tests/integration/_helpers/_t0_inventory_text` (NEW file created by this task; not yet existing on disk) documents what config paths and lib paths were verified

### T1.1 — Lib: extend `composeFilter` with `$gte, $lte, $in, $and` operators

**Goal**: `composeFilter` from R1.4 supports the 7-operator MVP subset (D3); unit tests pin each new operator.

#### Files to edit

- `packages/rag/src/retrievers/compose-filter.ts` (UPDATE) — extend operator switch
- `packages/rag/src/retrievers/__tests__/compose-filter.test.ts` (UPDATE or NEW) — add tests for `$gte, $lte, $in, $and`

#### Deep file dependency analysis

`composeFilter(filter, builder)` returns Drizzle SQL conditions. Currently supports `$eq, $gt, $lt` (verify in T0). Adding 4 new operators is mechanical: each maps to a Drizzle conditional builder method (`gte`, `lte`, `inArray`, `and`). Edge case: `$and` is recursive (nested clauses). Tests pin each.

#### TDD

##### RED

- `compose-filter.test.ts`: `composeFilter({ "metadata.year": { $gte: 2020 } })` produces SQL containing `gte(metadata->>year, 2020)` (assertion via toString of returned condition)
- `composeFilter({ "doc_id": { $in: ["a", "b"] } })` produces SQL with `inArray`
- `composeFilter({ "$and": [{ "a": { $eq: 1 } }, { "b": { $gt: 2 } }] })` produces SQL with `and(eq(...), gt(...))`
- `composeFilter({ "x": { $unsupported_op: 1 } })` throws `Error('unsupported_operator: $unsupported_op')`

##### GREEN

- Switch statement in `compose-filter.ts` adds 4 new branches
- Default branch throws with explicit operator name

##### REFACTOR

- Extract operator map to module-level const for KISS; ensure < 100 LoC total

#### Acceptance Criteria

- [ ] 4 new unit tests passing
- [ ] `$unsupported_op` throws with name in error message
- [ ] No new public exports (operator handling stays internal to `composeFilter`)
- [ ] File ≤ 100 LoC

#### DoD

- [ ] `pnpm --filter @usetheo/rag test compose-filter.test.ts` GREEN
- [ ] `pnpm --filter @usetheo/rag typecheck` clean

### T2.1 — Api: Zod schema + contract tests (RED) for `POST /v1/retrievals`

**Goal**: Zod request schema + all 4 error paths (501 / 400 / 422 / 404) + happy-path contract test with mocked retriever.

#### Files to edit

- `packages/api/src/server/handlers/retrievals.ts` (NEW) — Zod schema + handler skeleton (returns NotImplemented for now to make RED tests fail with WRONG reason)
- `packages/api/tests/contract/retrievals.contract.test.ts` (NEW) — 5 tests (1 happy + 4 errors)
- `packages/api/src/server/app.ts` (UPDATE) — register routes (will fail tests until T3 makes handler real)

#### Deep file dependency analysis

Contract tests use `createApp` + `app.request('/v1/retrievals', {method: 'POST', body: ...})`. Mock the retriever via `RetrievalsRoutesDeps.retriever` injection. Zod schema goes in `handlers/retrievals.ts` co-located for KISS (under ~50 LoC of schema).

#### TDD

##### RED (5 tests)

1. **happy path**: POST `{query: 'hello', collection_id: 'col_x', strategy: 'vector', top_k: 5}` → mock retriever returns 5 ScoredChunks → response 200 with `results.length === 5`
2. **501 keyword**: POST `strategy: 'keyword'` → 501 + body `{error: 'strategy_not_implemented', strategy: 'keyword', available: ['vector']}`
3. **501 hybrid**: POST `strategy: 'hybrid'` → 501 same shape
4. **400 empty query**: POST `query: ''` → 400 + `{error: 'empty_query'}`
5. **422 unsupported operator**: POST `filter: {meta: {$nin: [1]}}` → 422 + `{error: 'unsupported_operator', operator: '$nin'}`
6. **404 unknown collection**: POST `collection_id: 'col_unknown'` → 404 + `{error: 'collection_not_found', id: 'col_unknown'}` (requires repo lookup; mocked here)

##### GREEN

- Skeleton handler in T2 that throws — tests fail at GREEN until T3 closes them out. Acceptable per RED phase.

##### REFACTOR

- Zod schema extracted to a `const RetrievalRequestSchema = z.object({...})` at top of `retrievals.ts`

#### Acceptance Criteria

- [ ] 6 contract tests written; all RED (failing) by end of T2
- [ ] Zod schema covers: query (non-empty string), strategy (literal union), top_k (1-50, default 5), filter (record with 7-op operator validation), collection_id (string)
- [ ] `app.ts` registers the new route handler

#### DoD

- [ ] `pnpm --filter @usetheo/rag-api test retrievals.contract.test.ts` shows 6 tests FAILING (RED) — proves test wiring is real

### T3.1 — Api: handler implementation (RED → GREEN)

**Goal**: handler delegates to `Retriever.retrieve` per D4. All 6 T2 tests turn GREEN.

#### Files to edit

- `packages/api/src/server/handlers/retrievals.ts` (UPDATE — fill in handler logic)

#### Deep file dependency analysis

Handler flow:
1. Parse + validate body via Zod (auto-rejects invalid strategy literal → 501 path needs explicit check before Zod)
2. Check collection exists via `deps.collectionsRepo.get(collection_id)` → 404 if missing
3. Embed query via `deps.embedder.embedBatch([query])[0]`
4. Call `deps.retriever.retrieve(queryVector, {topK: body.top_k, filter: body.filter, collection_id: body.collection_id})`
5. Map ScoredChunk[] → response shape `{results: [{chunk, score}]}`
6. Return 200 JSON

Handler file should stay under 150 LoC.

#### TDD

##### RED

T2's 6 tests are already RED. T3 makes them GREEN.

##### GREEN

- Implement handler logic; reuse existing patterns from `handlers/documents.ts` (body parsing, error envelope shape)

##### REFACTOR

- Extract `buildErrorResponse(c, code, error, extra)` helper if 4+ error sites duplicate boilerplate (only if necessary; KISS)

#### Acceptance Criteria

- [ ] All 6 T2 contract tests GREEN
- [ ] Handler file ≤ 150 LoC
- [ ] No `any` types; all imports use `import type` where applicable
- [ ] Handler does NOT touch SQL directly (per D4)

#### DoD

- [ ] `pnpm --filter @usetheo/rag-api test retrievals.contract.test.ts` GREEN 6/6
- [ ] `pnpm --filter @usetheo/rag-api typecheck` clean
- [ ] `pnpm --filter @usetheo/rag-api lint` clean (0 warnings)

### T4.1 — Api: `createApp({embedder})` slot + DI seam

**Goal**: `createApp` accepts `embedder?: Embedder`; default fallback matches `worker-stage-executor.ts` (rc.12) logic. Handler dependency closed.

#### Files to edit

- `packages/api/src/server/app.ts` (UPDATE) — add `embedder?` slot to `CreateAppOptions`; default-fallback logic (OpenAI when key, stub otherwise)
- `packages/api/src/server/app.test.ts` (UPDATE) — 2 new tests: explicit embedder injection + default fallback
- `packages/api/src/worker-stage-executor.ts` (UPDATE) — accept injected `embedder` if provided, fall back to internal construction otherwise (preserves existing worker tests)

#### Deep file dependency analysis

Existing `createApp` builds documents routes deps; extend with embedder. `worker-stage-executor.ts` (rc.12) currently constructs its own embedder; refactor to accept-or-construct so worker tests stay green and retrievals handler uses the same selection rule. Both consumers share a single embedder selection function.

#### TDD

##### RED

- `app.test.ts`: explicit `createApp({embedder: stubEmbedder})` → app uses the stub (verify via mock route)
- `app.test.ts`: `createApp({})` with `OPENAI_API_KEY` env unset → uses stub embedder (no SDK boot)

##### GREEN

- Extract `selectEmbedder(env): Embedder` helper from `worker-stage-executor.ts`; consume from both sites

##### REFACTOR

- `selectEmbedder` lives in `packages/api/src/server/_internal/embedder-selection.ts` (NEW) ≤ 30 LoC

#### Acceptance Criteria

- [ ] `createApp({embedder})` slot present + typed
- [ ] Default fallback uses `selectEmbedder` helper
- [ ] Existing 161+ tests still green (no regressions)
- [ ] `worker-stage-executor.ts` refactored to consume `selectEmbedder` instead of inline logic

#### DoD

- [ ] `pnpm --filter @usetheo/rag-api test` 167+ tests GREEN
- [ ] `pnpm --filter @usetheo/rag-api typecheck + lint` clean

### T5.1 — Api: integration test against real pgvector — THE Goal gate

**Goal**: integration test `retrievals-pg.integration.test.ts` (NEW) pre-seeds 5 chunks via `pipeline.ingest`; POSTs query; asserts `results.length === 5` + `results[0].score > 0.7` + text-match. **This test is the literal Goal SMART metric.**

#### Files to edit

- `packages/api/tests/integration/retrievals-pg.integration.test.ts` (NEW)
- `packages/api/tests/integration/_helpers/seed-corpus.ts` (NEW) — small helper that pre-seeds N deterministic chunks via lib's `pipeline.ingest` (NOT raw INSERT)

#### Deep file dependency analysis

Test must:
1. `setupCleanDb({beforeEach, afterAll})` (reused from R4.1.3)
2. Build `createApp({pool, embedder: stubEmbedder})` — stub embedder for determinism (real OpenAI optional via env)
3. Call `seed-corpus` helper to ingest 5 chunks with known text + computed deterministic vectors
4. POST `/v1/retrievals` with query matching one chunk
5. Assert response shape + score gate

Stub embedder produces deterministic 1536-dim vectors per R1.3 — same seeded vector for same input. Query-text-match (e.g., query "carbon" matches a chunk containing "carbon footprint") deterministically returns high cosine similarity because the stub produces identical vectors for identical text segments.

#### TDD

##### RED

- Test exists; fails because handler returns NotImplemented from T3 RED OR because helper isn't wired yet

##### GREEN

- Helper `seed-corpus.ts` wired via `pipeline.ingest`
- Handler T3 GREEN
- T4 DI seam wired

##### REFACTOR

- Extract corpus fixtures to JSON file if test grows to >150 LoC

#### Acceptance Criteria

- [ ] Test passes against real pgvector at `THEORAG_PG_URI`
- [ ] `results.length === 5` AND `results[0].score > 0.7` AND `results[0].chunk.text` contains the seeded keyword
- [ ] Test runtime < 10s
- [ ] Test gated by `describeIntegration` (skips when `THEORAG_PG_URI` absent — never fails CI without the env)

#### DoD

- [ ] `THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration retrievals-pg.integration.test.ts` GREEN
- [ ] **Goal SMART metric met** — this test IS the Goal

### T6.1 — Close-out: ROADMAP + CHANGELOG + s003 placeholder + quality gates

**Goal**: documentation in sync; quality gates ready for `/code-quality` + `/review`.

#### Files to edit

- `packages/api/ROADMAP.md` (UPDATE) — mark R4.1.4 status DONE; update gates table
- `CLAUDE.md` (UPDATE) — bump status header to reflect R4.1.4 done
- `CHANGELOG.md` (UPDATE) — `[Unreleased] § Added` entry
- `packages/api/dogfood/scenarios/s003-vector-retrieval-top1/` (NEW placeholder) — scenario stub + a companion `expected` markdown file describing the dogfood gate (slice itself ships in follow-up R4.1.4-dogfood — out-of-scope here but placeholder declares the slot per ROADMAP gates table convention)

#### Deep file dependency analysis

ROADMAP gates row for `r4-api-retrievals` populated. CHANGELOG entry follows the rc.12 format precedent. s003 scenario placeholder is a stub directory + README only — NO scenario.ts (deferred to follow-up); aligns with "evolutive scenario catalog" per `cycle-dogfood-run.md`.

#### TDD

No new tests; this is doc + close-out. Existing test gates re-run.

#### Acceptance Criteria

- [ ] ROADMAP.md R4.1.4 marked DONE; gates table row populated
- [ ] CLAUDE.md status header updated
- [ ] CHANGELOG.md `[Unreleased]` entry added
- [ ] s003 placeholder directory exists with README

#### DoD

- [ ] `pnpm -r typecheck + lint` clean
- [ ] `pnpm --filter @usetheo/rag-api test` GREEN
- [ ] `pnpm --filter @usetheo/rag-api test:integration` GREEN (when env set)
- [ ] `/code-quality r4-api-retrievals` PASS / PASS_WITH_CAVEATS

## Coverage Matrix

Every ROADMAP requirement + every blueprint recommendation MUST map to at least one task.

| # | Requirement / Recommendation | Source | Mapped to |
|---|---|---|---|
| 1 | POST `/v1/retrievals` Zod schema + handler | ROADMAP R4.1.4 + Blueprint Rec #1 | T2.1 + T3.1 |
| 2 | `strategy: 'vector'` MVP; keyword/hybrid → 501 | ROADMAP R4.1.4 + Blueprint D1 | T2.1 (test) + T3.1 (impl) |
| 3 | `top_k` default 5, ceiling 50 | Blueprint D2 + Rec #2 | T2.1 (Zod) + T3.1 (handler) |
| 4 | Filter DSL — 7 operators | Blueprint D3 + Rec #3 | T1.1 (lib) + T2.1 (Zod) + T3.1 (handler 422) |
| 5 | Integration test `results[0].score > 0.7` + `results.length === 5` | ROADMAP gate + Blueprint Rec #4 | T5.1 (THE Goal gate) |
| 6 | Handler delegates to `createVectorRetriever` (NO SQL reimpl) | Blueprint D4 + Rec #5 | T3.1 |
| 7 | ZERO net-new deps | Blueprint D5 + Rec #6 | T0.1 (verify) |
| 8 | `createApp({embedder})` slot + DI seam | Blueprint D6 | T4.1 |
| 9 | Integration test pattern designed (NOT borrowed) | Blueprint D7 | T5.1 |
| 10 | ROADMAP + CHANGELOG sync | ROADMAP convention | T6.1 |
| 11 | s003 dogfood scenario placeholder | ROADMAP gates table | T6.1 |
| 12 | composeFilter extension with $gte/$lte/$in/$and | Blueprint Rec #3 | T1.1 |

**Coverage: 12/12 (100%)**. Zero ADR-deferred requirements.

## Global Definition of Done

- [ ] All 12 Coverage Matrix items closed via their mapped task
- [ ] All Acceptance Criteria boxes checked in T0-T6
- [ ] `pnpm -r typecheck` exits 0
- [ ] `pnpm -r lint` exits 0 with 0 warnings
- [ ] `pnpm --filter @usetheo/rag-api test` 167+ tests GREEN (was 165 at rc.12)
- [ ] `pnpm --filter @usetheo/rag test` 305+ tests GREEN (was 303 at rc.12; +2 for composeFilter extension)
- [ ] `pnpm --filter @usetheo/rag-api test:integration` GREEN against real pgvector
- [ ] `pnpm --filter @usetheo/rag test:integration` GREEN against real pgvector (no regression)
- [ ] No new file exceeds 500 LoC (per `architecture.md § Module hygiene`)
- [ ] Handler `handlers/retrievals.ts` ≤ 150 LoC
- [ ] Helper `_internal/embedder-selection.ts` ≤ 30 LoC
- [ ] Helper `_helpers/seed-corpus.ts` ≤ 80 LoC
- [ ] `composeFilter` ≤ 100 LoC
- [ ] Wiring triad satisfied for every new public export: caller present + integration test exists + runtime metric DEFERRED (no new metrics introduced; ADR D6 explains that latency p95 belongs to dogfood s003, not unit)
- [ ] `/code-quality r4-api-retrievals` verdict PASS or PASS_WITH_CAVEATS
- [ ] `/review r4-api-retrievals` verdict READY_TO_MERGE

## Final Phase: Integration Validation

After T0-T6 complete, run the full chain:

```bash
pnpm -r typecheck && pnpm -r lint && \
  pnpm --filter @usetheo/rag-api test && \
  pnpm --filter @usetheo/rag test && \
  THEORAG_PG_URI="postgres://therag:therag@localhost:5433/therag" \
    pnpm --filter @usetheo/rag-api test:integration && \
  THEORAG_PG_URI="postgres://therag:therag@localhost:5433/therag" \
    pnpm --filter @usetheo/rag test:integration
```

All exit codes MUST be 0. If any fails, the plan failed — return to the responsible task.

This is the "eat your own cooking" gate. Per the cycle-implement.md contract, `run_validation.py` consolidates these into a single PASS/PARTIAL/FAIL verdict. PARTIAL is acceptable only when documented SKIP entries reference an explicit ADR (none expected for this slice).

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `@usetheo/rag` (workspace) | workspace | npm | retrievers (`createVectorRetriever`), embedders (`createOpenAIEmbedder`, `createStubEmbedder`), pipeline (`createAnswerPipeline.ingest`), filter compiler (`composeFilter`). Blueprint D4 — handler delegates to lib, no SQL reimpl. |
| `hono` | `^4.x` | npm | HTTP framework (locked stack). Existing R4.1.1+ baseline. |
| `@hono/zod-openapi` | `^0.x` | npm | OpenAPI auto-gen from Zod schemas. Existing R4.1.1+ baseline. |
| `zod` | `^3.25.x` | npm | Request body validation. Existing R0.1 baseline. |
| `drizzle-orm` | `^0.45.0` | npm | Pgvector query builder via `composeFilter` extension at lib layer. Existing R4.1.2 baseline. |
| `pg` | `^8.13.0` | npm | Postgres driver. Existing R4.1.2 baseline. |
| `openai` | `^6.41.0` | npm | Embedder via `createOpenAIEmbedder`. Existing R1.3 baseline. Loaded via DI through `selectEmbedder`. |
| `vitest` | `^4.x` | npm (dev) | Test runner. Existing baseline. |

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale (libs evaluated) | Why this one |
|---|---|---|---|---|
| (none) | — | — | — | Blueprint D5 + Plan ADR D5: ZERO net new deps. Every requirement R4.1.4 surfaces maps to an existing lib in the workspace (handler→Hono; validation→Zod; SQL→`composeFilter` extension within `@usetheo/rag`; embedding→`@usetheo/rag/embedders`; tests→vitest). |

### Removed

| Package | Last version | Why removed |
|---|---|---|
| (none) | — | — |

## Accepted Risks

None at plan time. All 5 blueprint ADRs (D1-D5) absorbed; 2 plan-level ADRs added (D6, D7). 5 MUST-FIX edge cases from `.claude/knowledge-base/reviews/r4-api-retrievals-edge-cases-2026-06-07.md` injected via `inject_must_fix.py`. 3 SHOULD-TEST items will be absorbed into respective TDD sections during implementation. 2 DOCUMENT items (EC-9 `pipeline.ingest` is lib not worker; EC-10 7-operator allow-list is intentionally restrictive) recorded here:

- **EC-9 (accepted)**: T5 uses `createAnswerPipeline().ingest()` (lib, synchronous await) — NOT the worker subprocess. No pg-boss queue complexity in the test path.
- **EC-10 (accepted)**: 7-operator MVP allow-list is deliberately restrictive (D3). Future operator additions extend `composeFilter` + Zod schema + 422 test atomically.

Discovery confidence verdict was SHIPPABLE_WITH_CAVEATS 89 — soft cap `soft_floor_citation_density_low` is acknowledged as a documentation-style finding (shorthand citations like `retrieval_router.py:142` diluted density) and does NOT block plan synthesis.

## Absorbed MUST-FIX items (from /edge-case-plan)

### EC-1 (auto-absorbed): Empty `$in: []` filter silently returns zero matches instead of erroring
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T1 (composeFilter extension), T2 (Zod schema)
- **Family:** Input / Format
- **Scenario:** Caller posts `filter: {meta: {$in: []}}` — Drizzle's `inArray(col, [])` is treated as `WHERE col IN ()` which Postgres evaluates as always-false → response `results.length === 0` regardless of corpus. Indistinguishable from "no matches" + no error feedback.
- **Impact:** confusing user-facing behavior; debugging session burns hours. Real R4.1.3 precedent: empty-content rejection at boundary (rc.12 v1.4 absorption F-dom-pipe-NEW-1) — same KISS lesson.
- **Suggested fix:** in `composeFilter`, throw `Error('unsupported_operator: empty $in array')` when `$in` value is `[]`; T2 contract test for 422 response.

### EC-2 (auto-absorbed): `query` whitespace-only bypasses `empty_query` 400 rejection
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T2 (Zod schema), T3 (handler)
- **Family:** Input / Format
- **Scenario:** POST body `query: "   \n\t  "` — Zod `z.string().min(1)` accepts it (length=4). Handler then embeds whitespace via OpenAI → returns 5 noisy results with low scores. Exact mirror of R4.1.3 rc.12 v1.5 absorption (F-dom-pipe-PASS2-1 whitespace bypass).
- **Impact:** wasted OpenAI cost on noise queries; gate may flake (top-1 score < 0.7 by coincidence).
- **Suggested fix:** Zod schema uses `z.string().trim().min(1)` OR explicit `body.query.trim().length === 0` check returning 400 `empty_query` BEFORE embedder call.

### EC-3 (auto-absorbed): Embedder failure (OpenAI 429 / network error / 5xx) crashes handler with uncaught 500
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T3 (handler implementation)
- **Family:** I/O / Resource
- **Scenario:** `deps.embedder.embedBatch([query])` throws (OpenAI rate-limit 429, network timeout, 5xx). Handler has no try/catch; pg-boss-style failure escapes as Hono 500 with stack trace leaked to client.
- **Impact:** stack trace leak (security/privacy); no retry hint for client; observability gap.
- **Suggested fix:** wrap embedder call in try/catch returning 503 `embedder_unavailable` with `Retry-After` header on 429 (read `error.headers['retry-after']` if OpenAI SDK exposes it), 502 `embedder_error` otherwise. Test in T3 mocks throw to assert response shape.

### EC-4 (auto-absorbed): `collection_id` empty string passes Zod default validation
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T2 (Zod schema)
- **Family:** Input
- **Scenario:** POST body `collection_id: ""` — `z.string()` default accepts empty string. Handler then calls `collectionsRepo.get('')` which returns undefined → 404 `collection_not_found, id: ""`. Misleading error (caller may think collection was deleted).
- **Impact:** wrong error envelope; logs polluted with `id: ""` 404 events.
- **Suggested fix:** Zod schema uses `collection_id: z.string().min(1)` (one-line change); 422 response with `error: 'invalid_collection_id'` distinct from 404.

### EC-5 (auto-absorbed): `$and` recursive filter unbounded depth causes stack overflow
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T1 (composeFilter extension)
- **Family:** Input / Format
- **Scenario:** Hostile caller posts `filter: {$and: [{$and: [{$and: [...100 levels...]}]}]}`. `composeFilter` recurses on nested `$and` clauses; Node default stack overflows around 10k frames; smaller corpora may overflow at shallower depths via Drizzle SQL builder allocation.
- **Impact:** crash, possibly 500. Trivial DoS vector.
- **Suggested fix:** add `depth: number = 0` param to `composeFilter` recursive call; throw `Error('filter_too_deep: max 5 nested levels')` when depth > 5; T1 unit test pins the cap.

