---
slug: r4-api-hybrid-retrieval
created_at: 2026-06-22
goal: Wire the existing lib keyword + hybrid retrievers into the API so POST /v1/retrievals dispatches across vector/keyword/hybrid (removing the 501 gate), measured by an integration suite asserting keyword + hybrid each return ≥1 scored chunk against real pgvector+FTS while vector stays unchanged.
---

# Plan: API hybrid + keyword retrieval wiring (`r4-api-hybrid-retrieval`)

> **Version 1.0** — The lib (`@usetheo/rag`, dir `packages/core`) already ships `createKeywordRetriever` (Postgres FTS via `websearch_to_tsquery` + `ts_rank`) and `createHybridRetriever` (Reciprocal Rank Fusion, k=60, vector+keyword in parallel), both implemented + unit-tested, plus migration `0002_add_text_search.sql` (tsvector generated column + GIN index). The API does NOT use them: `POST /v1/retrievals` returns **501 `strategy_not_implemented`** for any `strategy != 'vector'` (`retrievals.ts:180-187`) and hardcodes `strategy: 'vector'` in the retrieve call (`retrievals.ts:211`); `app.ts:buildPipelineDeps` only builds `createVectorRetriever`. This plan introduces an API-layer **strategy-dispatching retriever** (new `providers/retriever-selection.ts`, mirroring the existing `embedder-selection.ts`/`llm-provider-selection.ts` selection pattern), wires it into `buildPipelineDeps`, removes the 501 gate, and proves keyword + hybrid end-to-end against real pgvector. **Zero lib changes, zero new dependency.**

## Goal

> Enable `@usetheo/rag-api` callers to retrieve via keyword and hybrid strategies (not only vector) so that `POST /v1/retrievals` dispatches across all three strategies instead of returning 501, measured by `retrievals-strategies.integration.test.ts` asserting keyword + hybrid each return ≥ 1 scored chunk against real pgvector+FTS and the vector path stays unchanged.

## Context

`packages/api/ROADMAP.md` carried `r4-api-observability` as the API tail; with that shipped (rc.31), the highest user-visible remaining gap in the RAG surface is retrieval quality: the public OpenAPI spec advertises `strategy: vector|keyword|hybrid`, but two of the three return 501. Hybrid (vector + keyword via RRF) is the single biggest retrieval-quality lever in a RAG product, and the lib work for it (R2.1) was completed on the lib side (`hybrid-retriever.ts` `5eedc4e`, `keyword-retriever.ts` `ff6c500`, migration `0002`) but never surfaced through the API. The retrievals handler comment is explicit: `501 — strategy_not_implemented (keyword/hybrid until R2.1)` (`retrievals.ts:29`) and `D1 — strategy gate: keyword/hybrid return 501 until R2.1 ships` (`retrievals.ts:180`). R2.1 has shipped on the lib; this slice closes the API gap. The selection-provider pattern already exists in the codebase (`providers/embedder-selection.ts`, `providers/llm-provider-selection.ts`), so the dispatch belongs there for consistency (SRP + the established composition idiom).

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/api/src/server/providers/retriever-selection.ts` (NEW) | 0 | — | (NEW) builds vector/keyword/hybrid + a strategy-dispatching `Retriever` | — |
| `packages/api/src/server/providers/retriever-selection.test.ts` (NEW) | 0 | — | (NEW) unit test — routing by strategy via stub sub-retrievers | — |
| `packages/api/src/server/app.ts` | 414 | `6d6e090` (2026-06-22) | composition root; `buildPipelineDeps` builds embedder→retriever→pipeline (`app.ts:237-267`), only `createVectorRetriever` | dispatcher replaces vector-only default; `options.retriever` explicit override stays back-compat; answers pipeline gets the dispatcher (defaults to vector — no answers behavior change) |
| `packages/api/src/server/handlers/retrievals.ts` | 224 | `dcf5ee2` (2026-06-20) | `POST /v1/retrievals`; 501 gate (`:180-187`), hardcoded `strategy:'vector'` (`:211`), OpenAPI 501 response (`:137`) | remove 501 gate; pass `req.strategy`; keep 400 empty_query, 422 unsupported_operator, 404 collection_not_found unchanged |
| `packages/api/src/server/providers/embedder-selection.ts` | 36 | `6bde6c4` (2026-06-19) | selection-provider pattern reference | read-only reference (pattern to mirror) |
| `packages/api/tests/integration/retrievals-strategies.integration.test.ts` (NEW) | 0 | — | (NEW) keyword + hybrid + vector-regression + concurrent dispatch against real pgvector+FTS | — |
| `packages/api/tests/integration/retrievals-pg.integration.test.ts` | 101 | `43dc6f4` (2026-06-20) | existing vector Goal-gate test + `seedRetrievalCorpus`/`setupCleanDb` helpers | must keep passing unchanged (vector regression guard) |
| `CHANGELOG.md` | — | `4f9f2e8` (2026-06-22) | public contract | add `[Unreleased] § Added` entry |
| `packages/api/ROADMAP.md` | — | `e4797c7` (2026-06-22) | roadmap | post-merge: note keyword/hybrid API DONE |

### Current callers / dependents

- **Symbol:** `buildPipelineDeps` (`app.ts:238`) — private to `createApp`; only caller is `createApp` (`app.ts:395`). Changing its internal retriever construction is local; no external caller.
- **Symbol:** `registerRetrievalsRoutes(app, { collectionsRepo, retriever })` (`app.ts:397`, defined `retrievals.ts:143`) — sole caller is `createApp`. The `RetrievalsDeps.retriever` shape (`retrievals.ts:94`) is unchanged (still a single `Retriever`); only WHICH retriever is injected changes.
- **Symbol:** `createKeywordRetriever` / `createHybridRetriever` / `createVectorRetriever` (exported from `@usetheo/rag/retrievers`, `packages/core/src/domain/retrievers/index.ts:16-22`) — production callers today: `createVectorRetriever` in `app.ts:247` + `hybrid-retriever.ts:27`; `createKeywordRetriever` in `hybrid-retriever.ts:28`. This plan adds the API as a caller of all three (via the new provider).
- **Symbol:** `RetrievalStrategySchema = z.enum(['vector','keyword','hybrid'])` (`packages/core/src/contract/retrieval/strategy.ts:7`) — already parsed by `RetrievalRequestSchema` (`retrievals.ts:83`); no change.
- **Symbol:** `options.retriever` (CreateAppOptions) — injected by `retrievals-pg.integration.test.ts:39` (`createVectorRetriever`). Back-compat: explicit override still wins; existing test unchanged.
- **External (other repos):** none — `packages/api` is the top of the workspace.

### Domain glossary

- **strategy** — the retrieval mode requested per call: `vector` (pgvector cosine), `keyword` (Postgres FTS), `hybrid` (both fused via RRF). Enum at `contract/retrieval/strategy.ts`.
- **RRF (Reciprocal Rank Fusion)** — combine two ranked lists: `score = 1/(k+rank_vector) + 1/(k+rank_keyword)`, k=60; single-list chunks get one term (`hybrid-retriever.ts:66-98`).
- **dispatching retriever** — an API-layer `Retriever` that holds the three lib retrievers and routes `.retrieve(params)` to the one named by `params.strategy`.
- **FTS** — Postgres full-text search; `websearch_to_tsquery('english', q)` (safe for raw user input) + `ts_rank`, requires migration `0002` tsvector column + GIN index.
- **selection provider** — the established API idiom (`providers/embedder-selection.ts`, `providers/llm-provider-selection.ts`) that resolves a concrete dependency from options/env behind a pure function.

### Architecture boundaries affected

- **interface → application (composition root):** the new `retriever-selection.ts` lives in the API `providers/` layer (composition concern), consumes the lib's `Retriever` port (`@usetheo/rag/retrievers`). Direction: API depends inward on the lib contract — allowed per `architecture.md § 1`. No new boundary is crossed; this mirrors the existing embedder/llm selection providers.
- **DIP:** the dispatcher depends on the `Retriever` abstraction (the lib port), not on concrete SQL — same as today. The handler still depends on the injected `Retriever` interface (`retrievals.ts:94`), unchanged.

## Prior Art & Related Work

- **In-repo lib implementation (the design source):** `packages/core/src/domain/retrievers/hybrid-retriever.ts:1-98` (RRF k=60, `Promise.all([vector, keyword.catch(()=>[])])`), `keyword-retriever.ts:1-114` (`websearch_to_tsquery` + `ts_rank`), `vector-retriever.ts` — all exported from `index.ts:16-22` and unit-tested (`hybrid-retriever.test.ts`, `keyword-retriever.test.ts`).
- **In-repo selection-provider pattern:** `packages/api/src/server/providers/embedder-selection.ts:1-36` and `llm-provider-selection.ts` — the exact idiom this plan mirrors for `retriever-selection.ts`.
- **In-repo integration-test harness:** `packages/api/tests/integration/retrievals-pg.integration.test.ts` + `_helpers/seed-corpus.ts` (`seedRetrievalCorpus`) + `_helpers/db.ts` (`getPool`/`setupCleanDb`) + `_helpers/auth.ts` (`createTestApp`) — reused verbatim for the new strategy tests.
- **Migration:** `packages/core/src/infrastructure/db/migrations/0002_add_text_search.sql` — the FTS column the keyword path needs (already applied by `setupCleanDb`).

## Objective

- [ ] Sub-goal 1 — a strategy-dispatching `Retriever` exists in the API providers layer, routing by `params.strategy`.
- [ ] Sub-goal 2 — `buildPipelineDeps` builds the dispatcher (pool-derived default) and injects it into both the retrievals route and the answer pipeline.
- [ ] Sub-goal 3 — the 501 `strategy_not_implemented` gate is removed; the handler passes `req.strategy` through.
- [ ] Sub-goal 4 — keyword + hybrid each return ≥ 1 scored chunk against real pgvector+FTS (integration-proven); vector path unchanged.
- [ ] Sub-goal 5 — the OpenAPI route def no longer advertises a 501 response for retrievals.

## ADRs

### D1 — Dispatch via an API-layer selection provider (not a lib change, not per-handler branching)

- **Decision:** add `packages/api/src/server/providers/retriever-selection.ts` exporting `createDispatchingRetriever({ pool, embedder, overrides? })` that builds the three lib retrievers and returns a single `Retriever` routing `.retrieve(params)` on `params.strategy`. `buildPipelineDeps` uses it as the pool-derived default.
- **Rationale:** mirrors the established `embedder-selection.ts`/`llm-provider-selection.ts` idiom (consistency, SRP — composition lives in `providers/`); keeps the handler dumb (it already calls `retriever.retrieve({...})` — only the hardcoded strategy and the 501 gate change); the lib stays untouched (R2.1 is done — Unbreakable Rule 9, do not reinvent / do not re-touch a finished, tested module).
- **Alternatives considered:** (a) **branch in the handler** (`if strategy==='keyword' ...`) — rejected: scatters composition into the handler, violates SRP, and duplicates what a provider does cleanly. (b) **export a dispatcher from the lib** — rejected: strategy-selection is an API composition concern, not a domain concern; adding it to the lib would expand a finished module for one consumer (YAGNI). (c) **inject a `Record<strategy,Retriever>` map into `RetrievalsDeps`** — rejected: changes the handler's deps shape and pushes routing into the handler; the dispatcher-as-`Retriever` keeps the existing `retriever: Retriever` seam intact.
- **Consequences:** enables all three strategies behind the existing single-`Retriever` seam; the answer pipeline transparently becomes hybrid-capable (though the answers API does not yet expose a strategy field — see Unresolved Q1); one new small file in the established providers folder.

### D2 — Pool-derived default; `options.retriever` explicit override preserved

- **Decision:** `buildPipelineDeps` resolves `retriever = options.retriever ?? (pool ? createDispatchingRetriever({pool, embedder}) : undefined)`. The dispatcher's `overrides?` seam lets unit tests inject stub sub-retrievers without a pool.
- **Rationale:** preserves the existing `options.retriever` injection used by `retrievals-pg.integration.test.ts:39` (back-compat — that test keeps passing as the vector-regression guard); new keyword/hybrid integration tests use the pool-derived dispatcher (real FTS).
- **Alternatives considered:** drop `options.retriever` and always build the dispatcher — rejected: breaks the existing test seam and removes a useful injection point for no gain.
- **Consequences:** zero change to existing test call sites; the dispatcher is the single place that knows about all three strategies.

### D3 — Remove the 501; pass `req.strategy`; drop the 501 OpenAPI response

- **Decision:** delete the `if (req.strategy !== 'vector')` 501 block (`retrievals.ts:180-187`), change `strategy: 'vector'` → `strategy: req.strategy` (`retrievals.ts:211`), and remove the `501` entry from the route def responses (`retrievals.ts:137`) so the public contract no longer advertises an unimplemented status.
- **Rationale:** the gate's stated condition ("until R2.1 ships") is now satisfied; leaving a 501 in the OpenAPI spec for an implemented capability is a stale contract.
- **Alternatives considered:** keep the 501 response documented "just in case" — rejected: it would misrepresent the contract; codegen clients would generate dead error handling.
- **Consequences:** keyword/hybrid become first-class; the OpenAPI operation count is unchanged (still one retrievals op), only its response set shrinks by the 501.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Keyword path depends on migration `0002` FTS column; a DB missing it errors at query time | Medium | Integration test runs against `setupCleanDb` which applies all migrations; the keyword retriever's `websearch_to_tsquery` is the documented contract (`keyword-retriever.ts:1-10`); DB errors surface as `RetrieverError` → handler 500 (existing path) | API |
| Hybrid runs two queries (vector + keyword) per request — ~2× DB load vs vector | Low | RRF is the lib's chosen design (already merged); top_k bounds result size; measure-first before any caching (YAGNI) | API |
| Answer pipeline silently gets the dispatcher but answers API can't request a strategy yet | Low | Defaults to `vector` (schema default) — no behavior change; documented as Unresolved Q1, deferred to a follow-up lib slice | API |
| Empty FTS match for keyword → `[]` could read as "broken" to callers expecting vector recall | Low | Documented behavior (keyword is exact-term FTS); hybrid covers recall by fusing vector; integration test asserts keyword returns ≥1 for a seeded exact-term query | API |

## Unresolved Questions

- Q1 — Should `POST /v1/answers` expose a `strategy` field so RAG answers can use hybrid retrieval? Threading it requires lib changes to `AnswerOptions`/`queryImpl` (`packages/core/src/domain/pipeline/`), which is OUT OF SCOPE here (the lib is finished for R2.1; this slice is API-only). **Deferred** to a follow-up lib slice; this plan only makes the pipeline hybrid-*capable* by injecting the dispatcher (defaults to vector). Flagged for `/edge-case-plan`.
- Q2 — Does the hybrid RRF score range (small fractions ~1/60) confuse clients that previously saw cosine scores ~0.7-1.0 on the vector path? The score field is strategy-dependent by design; documented in the CHANGELOG entry. No code change needed.

## Dependencies

**(none — no new runtime dependency.)** This slice reuses `@usetheo/rag/retrievers` (`createKeywordRetriever`, `createHybridRetriever`, `createVectorRetriever`) which is already a workspace dependency of `@usetheo/rag-api` (`packages/api/package.json`). No package.json change. Migration `0002_add_text_search.sql` already exists and is applied by the integration harness. Per Unbreakable Rule 9, nothing is reinvented.

## Dependency Graph

```
Phase 1 ──▶ T1.1 (dispatcher + unit test)
                │
                ▼
            T1.2 (wire app.ts + remove 501 + integration tests)
                │
                ▼
        Final Phase: Integration Validation
```

T1.1 blocks T1.2 (the wiring imports the dispatcher). Single phase + validation; no parallelism.

---

## Phase 1: Wire keyword + hybrid strategies into the API

**Objective:** dispatch `POST /v1/retrievals` across vector/keyword/hybrid via an API selection provider, removing the 501 gate, proven against real pgvector+FTS.

### T1.1 — Strategy-dispatching retriever (selection provider)

#### Objective
Add `createDispatchingRetriever` that builds the three lib retrievers and routes `.retrieve(params)` by `params.strategy`.

#### Why this step (action + reasoning)

1. **What this step does** — introduces `packages/api/src/server/providers/retriever-selection.ts` exporting `createDispatchingRetriever({ pool, embedder, overrides? }): Retriever`, plus its unit test that injects stub sub-retrievers via `overrides` and asserts each strategy routes to the right one.

2. **Why it is necessary now** — per ADR D1, dispatch is an API composition concern that belongs in `providers/` (mirroring `embedder-selection.ts`), not in the handler or the finished lib. Building it first (before wiring) lets the unit test prove routing in isolation (no pool) before the integration test proves it against real SQL — TDD pyramid (unit → integration) per `testing.md § 2`.

#### Evidence
- Existing selection providers: `packages/api/src/server/providers/embedder-selection.ts:1-36`.
- Lib retrievers + exports: `packages/core/src/domain/retrievers/index.ts:16-22`; `hybrid-retriever.ts:26-59`; `keyword-retriever.ts:38-...`.
- Strategy enum: `packages/core/src/contract/retrieval/strategy.ts:7`.

#### Files to edit
```
packages/api/src/server/providers/retriever-selection.ts — (NEW) createDispatchingRetriever + overrides seam
packages/api/src/server/providers/retriever-selection.test.ts — (NEW) RED unit test: routing by strategy
```

#### Deep file dependency analysis
- `retriever-selection.ts` (NEW): imports `createVectorRetriever`, `createKeywordRetriever`, `createHybridRetriever`, `type Retriever` from `@usetheo/rag/retrievers`; `type Embedder` from `@usetheo/rag/embedders`; `type Pool` from `pg`; `type RetrievalStrategy` from `@usetheo/rag/contract` (or the re-export used by retrievals.ts). No downstream depends on it until T1.2 wires it.
- `retriever-selection.test.ts` (NEW): co-located unit test per `testing.md § 5` (`<name>.test.ts`).

#### Deep Dives
- Data structure: `const byStrategy: Record<RetrievalStrategy, Retriever> = { vector, keyword, hybrid }`.
- Algorithm: `retrieve(params)` → `byStrategy[params.strategy ?? 'vector'].retrieve(params)`; `dispose()` → call each sub-retriever's optional `dispose?.()`.
- Invariant: the dispatcher is **stateless** (holds three retriever refs, no mutable state) — concurrent calls are independent.
- Edge cases: `params.strategy` undefined → defaults to `'vector'` (matches schema default); `top_k === 0` handled inside each lib retriever (returns `[]`).

#### Pseudo-code / Signatures
```pseudocode
interface RetrieverSelectionOptions {
  pool: Pool
  embedder: Embedder
  overrides?: Partial<Record<RetrievalStrategy, Retriever>>  // test seam
}
function createDispatchingRetriever(opts): Retriever
  vector  = opts.overrides?.vector  ?? createVectorRetriever({ pool, embedder })
  keyword = opts.overrides?.keyword ?? createKeywordRetriever({ pool })
  hybrid  = opts.overrides?.hybrid  ?? createHybridRetriever({ pool, embedder })
  byStrategy = { vector, keyword, hybrid }
  return {
    retrieve(params) => byStrategy[params.strategy ?? 'vector'].retrieve(params),
    dispose() => { vector.dispose?.(); keyword.dispose?.(); hybrid.dispose?.() }
  }

# Example
input:  retrieve({ query: 'q', strategy: 'keyword', top_k: 5, collection: 'col_x' })
effect: routes to keyword.retrieve(same params)
```

#### Tasks
1. Write `retriever-selection.test.ts` with stub sub-retrievers via `overrides` (RED).
2. Implement `createDispatchingRetriever` (GREEN).
3. Refactor for clarity if needed (extract `byStrategy` typing).

#### TDD
```
RED:     test_dispatches_to_vector_retriever_for_vector_strategy() — stub vector returns sentinel; assert returned
RED:     test_dispatches_to_keyword_retriever_for_keyword_strategy() — stub keyword sentinel asserted
RED:     test_dispatches_to_hybrid_retriever_for_hybrid_strategy() — stub hybrid sentinel asserted
RED:     test_defaults_to_vector_when_strategy_undefined() — params without strategy → vector stub
RED:     test_dispose_calls_each_subretriever_dispose() — three dispose spies all called
GREEN:   Implement createDispatchingRetriever with overrides seam
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -- retriever-selection
```

#### Concurrency tests (only when applicable)
The dispatcher is stateless routing (holds three retriever refs, no shared mutable state); the unit test exercises pure routing with stubs. The mixed-strategy in-flight invariant is proven at the integration layer in T1.2.

(none — single-threaded)

#### Acceptance Criteria
- [ ] All 5 RED tests pass: `pnpm --filter @usetheo/rag-api test -- retriever-selection` exits 0 with 5 passed.
- [ ] Complexity ≤ 10: `pnpm --filter @usetheo/rag-api lint` reports zero `complexity` errors on `retriever-selection.ts` (eslint complexity rule).
- [ ] Coverage on routing path 100%: every `byStrategy[...]` arm is hit by a test — verified by the 5 routing tests above each asserting a distinct strategy sentinel.
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0 with zero errors on changed files.
- [ ] Size ≤ 500 lines: `wc -l packages/api/src/server/providers/retriever-selection.ts` returns ≤ 500 (expected ~40).

#### DoD
- [ ] Unit tests green: `pnpm --filter @usetheo/rag-api test -- retriever-selection` exits 0.
- [ ] Types clean: `pnpm -r typecheck` exits 0 with zero errors.
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0 with zero errors.
- [ ] Size budget respected: `wc -l packages/api/src/server/providers/retriever-selection.ts` returns ≤ 500.

### T1.2 — Wire dispatcher into app.ts, remove 501, integration-prove keyword + hybrid

#### Objective
Build the dispatcher in `buildPipelineDeps`, inject it into retrievals + answer pipeline, remove the 501 gate, pass `req.strategy`, and prove keyword/hybrid/vector against real pgvector+FTS.

#### Why this step (action + reasoning)

1. **What this step does** — in `app.ts:buildPipelineDeps`, replace `createVectorRetriever({pool,embedder})` with `createDispatchingRetriever({pool,embedder})` as the pool-derived default (keeping `options.retriever ??` override); delete the 501 block and pass `req.strategy` in `retrievals.ts`; remove the 501 OpenAPI response; add `retrievals-strategies.integration.test.ts`.

2. **Why it is necessary now** — this is the wiring that makes the lib capability reachable (ADR D2/D3). It must follow T1.1 (imports the dispatcher) and be proven against REAL Postgres+FTS because keyword/hybrid behavior is SQL-dependent — a unit test cannot prove `websearch_to_tsquery` matching (`testing.md § 2`: boundaries use real implementations).

#### Evidence
- `app.ts:238-267` (`buildPipelineDeps`), `app.ts:395-401` (retrievals/answers registration).
- `retrievals.ts:180-187` (501 gate), `:211` (hardcoded strategy), `:137` (501 response).
- Existing harness: `retrievals-pg.integration.test.ts:1-45` + `_helpers/seed-corpus.ts`.

#### Files to edit
```
packages/api/src/server/app.ts — buildPipelineDeps builds dispatcher; pipeline + retrievals route get it
packages/api/src/server/handlers/retrievals.ts — remove 501 gate (:180-187); strategy:req.strategy (:211); drop 501 response (:137)
packages/api/tests/integration/retrievals-strategies.integration.test.ts — (NEW) keyword + hybrid + vector-regression + concurrent dispatch
CHANGELOG.md — [Unreleased] § Added entry
```

#### Deep file dependency analysis
- `app.ts`: `buildPipelineDeps` (private, sole caller `createApp`) swaps the retriever constructor; `createAnswerPipeline({... retriever ...})` now receives the dispatcher (defaults to vector for answers — no answers behavior change). Import `createDispatchingRetriever` from `./providers/retriever-selection.js`; `createVectorRetriever` import may remain only if still referenced (else removed to avoid dead import — code-quality D1).
- `retrievals.ts`: delete the 501 `if`; change the retrieve call's `strategy` literal to `req.strategy`; remove the `501:` key from the route def `responses`. `RetrievalsDeps.retriever` shape unchanged. Downstream: only `createApp` registers this route.
- `retrievals-strategies.integration.test.ts` (NEW): reuses `seedRetrievalCorpus`, `getPool`, `setupCleanDb`, `createTestApp`; describe block MUST contain the literal `retrievals` AND `strategies` so `-t` matching works.

#### Deep Dives
- Invariant to preserve: vector path output unchanged (`retrievals-pg.integration.test.ts` must still pass) — the dispatcher routes `vector` to the same `createVectorRetriever`.
- Keyword assertion: seed a corpus whose chunk text contains a distinctive term; query that exact term with `strategy:'keyword'`; assert ≥ 1 result whose text contains the term. (FTS `websearch_to_tsquery('english', term)`.)
- Hybrid assertion: same seeded corpus; `strategy:'hybrid'`; assert ≥ 1 result and that fusion returns chunks found by either path (RRF). Scores are RRF fractions (~1/60), NOT cosine — assert `score > 0`, not `> 0.7`.
- Edge case: keyword query with no FTS match → `[]` (200 with empty results, not 501/500).

#### Pseudo-code / Signatures
```pseudocode
# app.ts buildPipelineDeps (changed line)
retriever = options.retriever
         ?? (pool ? createDispatchingRetriever({ pool, embedder }) : undefined)

# retrievals.ts (gate removed; strategy threaded)
- if (req.strategy !== 'vector') return jsonErr(c, 501, {...})   # DELETED
  const scored = await retriever.retrieve({ query: req.query, strategy: req.strategy, top_k, filter, collection })
```

#### Tasks
1. Write `retrievals-strategies.integration.test.ts` (RED — keyword/hybrid currently 501).
2. Build dispatcher in `buildPipelineDeps`; inject into retrievals route + answer pipeline (GREEN part 1).
3. Remove 501 gate + pass `req.strategy` + drop 501 response in `retrievals.ts` (GREEN part 2).
4. Update CHANGELOG `[Unreleased] § Added`.
5. Refactor: remove now-dead `createVectorRetriever` import from `app.ts` if unreferenced.

#### TDD
```
RED:     test_keyword_strategy_returns_scored_chunks() — POST /v1/retrievals strategy:'keyword' → 200 + results.length>=1 + term match
RED:     test_hybrid_strategy_returns_fused_chunks() — strategy:'hybrid' → 200 + results.length>=1 + score>0
RED:     test_vector_strategy_unchanged_regression() — strategy:'vector' → 200 + results.length>=1 (parity w/ existing test)
RED:     test_keyword_no_match_returns_empty_200() — nonsense term → 200 + results.length===0 (not 501/500)
RED:     test_concurrent_mixed_strategy_dispatch() — Promise.all([vector,keyword,hybrid]) → 3 independent 200s
RED:     test_keyword_and_hybrid_respect_collection_scoping() — (EC-1) seed 2 collections; keyword+hybrid scoped to A → zero B chunks
GREEN:   Wire dispatcher + remove 501 + thread req.strategy
REFACTOR: Remove dead createVectorRetriever import from app.ts if unreferenced
VERIFY:  THEORAG_PG_URI=postgresql://therag:therag@localhost:5433/therag pnpm --filter @usetheo/rag-api test:integration -t "retrievals strategies"
```

#### Concurrency tests (only when applicable)
`test_concurrent_mixed_strategy_dispatch()` (above) is the happens-before observation: `Promise.all` of three in-flight retrievals (one per strategy) followed by asserting each returns its independent result set. This proves the stateless dispatcher + the lib retrievers' shared pool handle concurrent mixed-strategy load without cross-talk (mirrors the existing EC-7 `Promise.all(5)` pattern in `retrievals-pg.integration.test.ts`).

#### Acceptance Criteria
- [ ] `THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration -t "retrievals strategies"` — all 6 tests green (incl. EC-1 collection-scoping guard).
- [ ] Existing `retrievals-pg.integration.test.ts` still green (vector regression guard): `THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration -t "retrievals"`.
- [ ] No 501 remains: `grep -nE "501|strategy_not_implemented" packages/api/src/server/handlers/retrievals.ts` returns zero matches.
- [ ] Complexity ≤ 10: `pnpm --filter @usetheo/rag-api lint` reports zero `complexity` errors on `app.ts` and `retrievals.ts`.
- [ ] Coverage on changed lines: the keyword/hybrid/vector branches are each exercised by a passing integration test (the 6 tests above).
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0 with zero errors on changed files.
- [ ] Size ≤ 500: `wc -l packages/api/src/server/app.ts packages/api/src/server/handlers/retrievals.ts` returns each ≤ 500.

#### DoD
- [ ] Unit tests green: `pnpm --filter @usetheo/rag-api test` exits 0.
- [ ] Integration green: `THEORAG_PG_URI=postgresql://therag:therag@localhost:5433/therag pnpm --filter @usetheo/rag-api test:integration` exits 0.
- [ ] Types clean: `pnpm -r typecheck` exits 0.
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0 with zero errors.
- [ ] CHANGELOG `[Unreleased] § Added` updated: `grep -q "r4-api-hybrid-retrieval" CHANGELOG.md` returns 0.
- [ ] Size budget respected: `wc -l` on changed files returns each ≤ 500.

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | Strategy-dispatching retriever exists in API | T1.1 | `createDispatchingRetriever` in `providers/retriever-selection.ts` |
| 2 | Routing by strategy proven in isolation | T1.1 | 5 unit tests (vector/keyword/hybrid/default/dispose) |
| 3 | Dispatcher wired as pool-derived default | T1.2 | `buildPipelineDeps` builds dispatcher; `options.retriever` override preserved |
| 4 | Answer pipeline hybrid-capable | T1.2 | pipeline receives dispatcher (defaults vector; answers API surface deferred — Q1) |
| 5 | 501 gate removed; `req.strategy` threaded | T1.2 | `retrievals.ts` gate deleted, strategy passed |
| 6 | Keyword returns scored chunks vs real FTS | T1.2 | `test_keyword_strategy_returns_scored_chunks` |
| 7 | Hybrid returns RRF-fused chunks vs real pgvector+FTS | T1.2 | `test_hybrid_strategy_returns_fused_chunks` |
| 8 | Vector path unchanged (regression) | T1.2 | `test_vector_strategy_unchanged_regression` + existing test still green |
| 9 | Keyword no-match → empty 200 (not 501/500) | T1.2 | `test_keyword_no_match_returns_empty_200` |
| 10 | Concurrent mixed-strategy dispatch safe | T1.2 | `test_concurrent_mixed_strategy_dispatch` |
| 11 | OpenAPI no longer advertises 501 for retrievals | T1.2 | 501 response removed from route def |
| 12 | (EC-1) keyword + hybrid respect collection scoping (no cross-collection leak) | T1.2 | `test_keyword_and_hybrid_respect_collection_scoping` |

**Coverage: 12/12 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed: both T1.1 and T1.2 DoD checkboxes ticked.
- [ ] All tests passing: `pnpm --filter @usetheo/rag-api test` exits 0 AND `THEORAG_PG_URI=postgresql://therag:therag@localhost:5433/therag pnpm --filter @usetheo/rag-api test:integration` exits 0.
- [ ] Zero type errors: `pnpm -r typecheck` exits 0.
- [ ] Zero lint errors: `pnpm -r lint` exits 0 (pre-existing no-console warnings unaffected).
- [ ] File-size budget respected: `wc -l` on each changed file returns ≤ 500 (per `architecture.md`).
- [ ] CHANGELOG updated: `grep -q "r4-api-hybrid-retrieval" CHANGELOG.md` returns exit 0 (Unbreakable Rule 6).
- [ ] Backward compatibility preserved: existing `retrievals-pg.integration.test.ts` exits 0 (vector path unchanged; `options.retriever` override intact; answers API unchanged).
- [ ] No 501 remains: `grep -nE "501|strategy_not_implemented" packages/api/src/server/handlers/retrievals.ts` returns zero matches.
- [ ] Runtime-metric proof: `test_keyword_strategy_returns_scored_chunks` AND `test_hybrid_strategy_returns_fused_chunks` each assert `results.length >= 1` and pass against real pgvector.
- [ ] Plan archived after `/review` READY_TO_MERGE + PR merged: `test -f knowledge-base/plans/completed/r4-api-hybrid-retrieval-plan.md` returns exit 0.

## Failure scenarios (when I/O external)

This slice touches **Postgres** (the lib retrievers run SQL: pgvector cosine + FTS).

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `postgres` (keyword FTS) | query with no FTS match | seed corpus, query a nonsense term with `strategy:'keyword'` | 200 with `results: []` — NOT 501/500 (`test_keyword_no_match_returns_empty_200`) |
| `postgres` (hybrid) | keyword sub-query errors (e.g. transient) while vector succeeds | covered by lib design: `hybrid-retriever.ts:44` `keyword.retrieve(...).catch(() => [])` — hybrid degrades to vector-only | hybrid still returns vector results; no 500 (lib-tested invariant; API integration asserts hybrid returns ≥1) |
| `postgres` (any retriever) | connection/SQL error mid-retrieve | not force-injected here (lib wraps as `RetrieverError`); the handler's existing try/catch + `app.onError` map to 500 | 500 opaque error (existing behavior — out of scope to change) |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** validate keyword/hybrid/vector dispatch in a real pgvector+FTS workload.

### Execution
```
pnpm --filter @usetheo/rag-api test
THEORAG_PG_URI=postgresql://therag:therag@localhost:5433/therag pnpm --filter @usetheo/rag-api test:integration
pnpm -r typecheck
pnpm -r lint
```

### Acceptance Criteria
- [ ] All test suites green: `pnpm --filter @usetheo/rag-api test` AND `THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration` each exit 0.
- [ ] Coverage on changed branches: the keyword/hybrid/vector arms are each exercised by a passing test (the 6 strategy tests).
- [ ] Zero type errors: `pnpm -r typecheck` exits 0.
- [ ] Zero lint errors: `pnpm --filter @usetheo/rag-api lint` exits 0 (pre-existing no-console warnings excepted).
- [ ] Runtime-metric proof: keyword + hybrid each `returns` ≥1 chunk against real pgvector+FTS (asserted by the integration tests).
- [ ] Failure scenarios green: `test_keyword_no_match_returns_empty_200` asserts `results.length === 0` with status 200; hybrid keyword-degrade covered by the lib `catch(() => [])` invariant.

### If Validation Fails
1. Separate plan-caused failures from pre-existing.
2. Fix all plan-caused failures before declaring complete.
3. Re-run the chain.
4. Log pre-existing issues in the PR description; they do not block.
