---
slug: graphrag-strategy-e2e
milestone_id: M22
created_at: 2026-07-11
goal: Make strategy 'graph' selectable end-to-end (enum + dispatcher fail-closed + extraction + dogfood), proven by DOGFOOD_PASS
---

# Plan: M22 — GraphRAG end-to-end (make `strategy: 'graph'` user-selectable)

> **Version 1.0** — The GraphRAG engine shipped in M19/M20 (pgvector graph store, cheap extraction, `createGraphRetriever` bounded recursive-CTE retriever, eval GATE: GO) is unreachable in production: the strategy enum lacks `'graph'`, `createGraphRetriever` has no production caller, and ingest extraction is off. This plan wires it end-to-end — enum + OpenAPI, the dispatching retriever (with fail-closed-to-vector), ingest extraction, and a dogfood proof driving `strategy: 'graph'` via HTTP + SDK + MCP. Outcome: a user can select graph retrieval and get results, verified by `DOGFOOD_PASS`. Closes #99.

## Goal

> "Enable retrieval/answer consumers to select `strategy: 'graph'` end-to-end (HTTP + SDK + MCP) so that the shipped bounded graph retriever is actually usable, measured by `pnpm --filter @usetheo/rag-api dogfood-run` returning `DOGFOOD_PASS` with a new `s015-graph-strategy` scenario driving a graph-strategy retrieval + answer over a seeded corpus."

## Context

A post-release surface audit (2026-07-11) filed **#99**: GraphRAG (M19/M20, released rc.68, GATE GO on multi_hop) is built + gated but has zero user surface. `RetrievalStrategySchema` is `['vector','keyword','hybrid']`; `createGraphRetriever` is only called by the offline eval harness; ingest graph extraction is off by default. This is the same "built-but-no-surface" gap M21 closed for connectors (#97). This plan wires the shipped components into the production query path — no new engine, only surface + composition.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/contract/retrieval/strategy.ts` | ~10 | `rc.62-era` | `RetrievalStrategySchema = z.enum(['vector','keyword','hybrid'])` | existing 3 values unchanged; additive `'graph'` |
| `packages/core/src/contract/retrieval/strategy.test.ts` (NEW or existing) | 0 | — | strategy enum test | — |
| `packages/api/src/server/providers/retriever-selection.ts` | ~80 | `r4-hybrid` | `createDispatchingRetriever` builds `byStrategy: Record<RetrievalStrategy,Retriever> = {vector,keyword,hybrid}` and routes `params.strategy` | vector/keyword/hybrid routing unchanged; `overrides` test seam preserved; pool caller-owned |
| `packages/api/src/server/providers/retriever-selection.test.ts` | (exists) | `r4-hybrid` | dispatcher routing tests | — |
| `packages/api/src/server/handlers/retrievals.ts` | ~120 | `0abd74b` | `POST /v1/retrievals`; OpenAPI `strategy: oz.enum(['vector','keyword','hybrid'])` | request validation via `RetrievalStrategySchema`; OpenAPI enum must include graph |
| `packages/api/src/server/handlers/answers.ts` / `answers-stream.ts` | — | — | answer handlers reuse `RetrievalStrategySchema` | strategy default 'vector' preserved |
| `packages/api/src/worker.ts` | ~300 | — | the ingest worker — builds ingest deps + runs the pipeline | ingest byte-identical when graph flag off; extraction best-effort (never aborts ingest) |
| `packages/core/src/domain/retrievers/graph-retriever.ts` | ~120 | M20 | `createGraphRetriever({pool,hopBudget?})`; "no anchor → empty result (fail-closed)" | hop-budget clamp; RetrieverError on traversal failure; NOT open-ended multi-hop |
| `packages/api/dogfood/scenarios/s015-graph-strategy/scenario.ts` (NEW) | 0 | — | graph-strategy E2E proof | — |

### Current callers / dependents

- **Symbol:** `RetrievalStrategySchema` in `contract/retrieval/strategy.ts`
  - **Callers (production):** `retrievals.ts:72`, `answers/create-answer-params.ts:21`, `retriever-selection.ts` (`Record<RetrievalStrategy,...>`). Adding `'graph'` makes the `byStrategy` Record type REQUIRE a `graph` entry — the type-checker forces the dispatcher wiring (a compile error surfaces the gap).
  - **External:** yes — `strategy` is part of the public retrieve/answer request; adding an enum value is backward-compatible (existing callers unaffected).
- **Symbol:** `createDispatchingRetriever` in `retriever-selection.ts`
  - **Callers (production):** `app.ts:354` (single retriever injected into both retrievals + the answer pipeline via `buildPipelineDeps`).
- **Symbol:** `createGraphRetriever` in `retrievers/graph-retriever.ts`
  - **Callers (production):** NONE today (only `eval/run-graphrag-baseline.ts`). This plan adds the first production caller (the dispatcher).

### Domain glossary

- **strategy** — the retrieval algorithm selector on a retrieve/answer request: `vector` (pgvector cosine), `keyword` (Postgres FTS), `hybrid` (RRF k=60), and (this plan) `graph` (bounded entity-graph traversal).
- **graph retriever** — matches query 1-2-grams against `graph_entities`, expands 1-2 hops over `graph_edges` (recursive CTE, config-capped), returns chunks by summed edge weight. No anchor → empty.
- **fail-closed to vector** — when graph retrieval yields nothing (empty graph store / no anchor) or errors, fall back to vector retrieval so the user still gets results — never a 500 or silent empty.
- **cheap extraction** — LLM-free entity/edge extraction wired into ingest, flag-gated, best-effort.

### Architecture boundaries affected

- `rules/architecture.md § 2` (DIP): the dispatcher composes concrete retrievers behind the `Retriever` port; `createGraphRetriever` implements that port (like vector/keyword/hybrid). No new boundary — the graph retriever plugs into the existing seam.
- `rules/architecture.md § 6` (bounded scope): the graph retriever is bounded-hop (1-2, config-capped) — NOT the open-ended multi-hop Agent orchestration reserved in `## Out of scope`. The hop cap is enforced in `graph-retriever.ts` (M20).

## Prior Art & Related Work

- **Internal blueprint:** `.claude/knowledge-base/discoveries/blueprints/graphrag-sota-blueprint.md` (M19/M20 discovery — pgvector-native, no Neo4j, bounded recursive-CTE traversal). Discovery is DONE; M22 is surface-wiring of the shipped engine, needs no new external discovery (`cycle-discover § Do NOT trigger DISCOVER for questions answered by reading your own code`).
- **In-repo pattern (dispatcher):** `packages/api/src/server/providers/retriever-selection.ts` — the strategy-dispatch idiom (`Record<RetrievalStrategy,Retriever>` + route by `params.strategy`) the graph entry extends.
- **In-repo pattern (multi-surface dogfood):** `packages/api/dogfood/scenarios/s010-connectors/scenario.ts` (M21) — the `ctx.fetch`+`ctx.sdk`+`ctx.mcp` parity-proof shape s015 copies.
- **Eval reference:** `packages/core/eval/run-graphrag-baseline.ts` — the canonical construction of the graph store + retriever for the gate re-run.
- **Patterns skills:** (none — `ls .claude/skills/*-patterns/` returns no matches).

## Objective

- [ ] Sub-goal 1 — `'graph'` added to `RetrievalStrategySchema` + the OpenAPI `strategy` enums (retrievals + answers).
- [ ] Sub-goal 2 — the dispatcher routes `strategy: 'graph'` to `createGraphRetriever`, wrapped to fail-closed to vector on empty/error.
- [ ] Sub-goal 3 — ingest graph extraction reachable (worker wires `extractor`+`graphStore`+`graphExtraction`, flag-controlled) so the graph store populates.
- [ ] Sub-goal 4 — a dogfood scenario `s015-graph-strategy` drives a graph-strategy retrieval + answer via HTTP + SDK + MCP over a seeded corpus; `DOGFOOD_PASS`.
- [ ] Sub-goal 5 — the M19 eval re-run against a real seeded corpus, numbers recorded.

## ADRs

### D1 — Fail-closed to vector via a dispatcher-level wrapper, not inside the graph retriever

- **Decision:** wrap the graph retriever in the dispatcher so that when `graph.retrieve()` returns an empty result OR throws `RetrieverError`, the dispatcher delegates the same params to the vector retriever.
- **Rationale:** the graph retriever (M20) is a pure bounded-traversal primitive that returns empty on no-anchor (correct for the eval). "Usable in production" needs a graceful fallback so `strategy:'graph'` on a collection with no extracted graph still returns results. Keeping the fallback in the dispatcher (composition root) leaves the M20 primitive untouched (Rule 9) and keeps the fallback policy in one place.
- **Alternatives considered:** (a) bake the fallback into `createGraphRetriever` — rejected: pollutes the pure primitive + breaks the eval's "no anchor → empty" contract the gate relies on. (b) return an empty result to the user — rejected: a worse UX than vector results; violates "never silent empty".
- **Consequences:** the graph strategy is always at least as useful as vector; a dedicated test asserts the fallback fires on an empty graph store.

### D2 — Ingest graph extraction stays flag-gated (default decided by measurement), enabled in the worker

- **Decision:** wire `extractor` + `graphStore` + `graphExtraction` into the worker's ingest deps; keep it behind the existing `graphExtraction` flag (env-controlled), default evaluated against latency.
- **Rationale:** the extractor is LLM-free but adds per-ingest work; enabling it globally must not regress ingest latency unacceptably. The M19 shape (best-effort, never aborts ingest) is preserved; the flag lets us turn it on for the dogfood + measure before defaulting on.
- **Alternatives considered:** (a) default-on unconditionally — rejected until latency is measured. (b) per-collection opt-in via a new column — rejected as scope creep for M22 (YAGNI); a follow-up if product needs it.
- **Consequences:** the dogfood run sets the flag on to populate the graph store; the default remains an ops decision documented in the release.

### D3 — Add `'graph'` to the enum first; let the type-checker drive the wiring

- **Decision:** add `'graph'` to `RetrievalStrategySchema` before wiring the dispatcher.
- **Rationale:** `byStrategy: Record<RetrievalStrategy, Retriever>` becomes a compile error until `graph` is added — the type system enforces that the dispatcher (and any other exhaustive strategy switch) handles graph. No silent gap.
- **Alternatives considered:** wire the dispatcher first — rejected: no compile-time forcing function; risk of a half-wired strategy.
- **Consequences:** a clean, type-enforced sequence; the OpenAPI enums (hand-written string arrays) still need manual updates — covered by T0.3.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| `strategy:'graph'` on an empty/sparse graph store returns nothing | High | D1 fail-closed-to-vector wrapper + a test asserting the fallback fires | eng |
| Ingest extraction default-on regresses ingest latency | Medium | D2: flag-gated, best-effort; measure before defaulting; dogfood sets it on explicitly | eng |
| Real-data eval shows NO-GO on some strata | Medium | Treated as valid evidence (graph stays optional alongside vector/hybrid); recorded, not hidden | eng |
| OpenAPI enum drifts from `RetrievalStrategySchema` (hand-written string array) | Low | T0.3 updates both; a test asserts the OpenAPI enum equals the schema options | eng |
| Recursive-CTE traversal latency on a dense graph | Low | hop budget 1-2 (M20, config-capped) + index on `graph_edges(src)` (M19) | eng |

## Unresolved Questions

- Q1 — Should `strategy:'graph'` default the ingest extraction on for the collection being queried, or require it to have been extracted at ingest time? (Assumption: extraction happens at ingest (flag on); querying graph on a non-extracted collection fail-closes to vector. `/edge-case-plan` to confirm.)
- Q2 — Is the fallback "empty result → vector" or "empty AND no-anchor → vector"? (Assumption: any empty graph result → vector, the simplest correct policy.)

## Dependency Graph

```
Phase 0 (expose + dispatch + fail-closed) ──▶ Phase 1 (ingest extraction reachable)
                                                    │
                                                    ▼
                                              Phase 2 (dogfood E2E + eval re-run)
                                                    ▼
                                          Final Phase (integration validation)
```

Phase 0 → 1 → 2 sequential. Phase 2 depends on 0 (strategy selectable) + 1 (graph populated).

---

## Phase 0: Expose `strategy: 'graph'` + dispatch with fail-closed-to-vector

**Objective:** a graph-strategy request reaches the graph retriever and falls back to vector when the graph is empty.

### T0.1 — Add `'graph'` to `RetrievalStrategySchema`

#### Objective
Extend the strategy enum with `'graph'`.

#### Why this step (action + reasoning)
1. **What:** add `'graph'` to `RetrievalStrategySchema`.
2. **Why now:** D3 — this makes `Record<RetrievalStrategy,Retriever>` a compile error until the dispatcher handles graph, forcing complete wiring. It is the first step (Baseline: enum is `['vector','keyword','hybrid']`).

#### Evidence
`packages/core/src/contract/retrieval/strategy.ts:7` — `z.enum(['vector', 'keyword', 'hybrid'])` today.

#### Files to edit
```
packages/core/src/contract/retrieval/strategy.ts — add 'graph'
packages/core/src/contract/retrieval/strategy.test.ts — RED test (co-located; create if absent)
```

#### Deep file dependency analysis
- Adding `'graph'` widens `RetrievalStrategy`; every exhaustive consumer (the dispatcher's `Record`) must now cover it — enforced by tsc.

#### Deep Dives
- `z.enum(['vector', 'keyword', 'hybrid', 'graph'])`; `RetrievalStrategy` gains `'graph'`.

#### Tasks
1. Add `'graph'` to the enum.

#### TDD
```
RED:  strategy_schema_accepts_graph() — expect(RetrievalStrategySchema.safeParse('graph').success).toBe(true)
RED:  strategy_schema_still_rejects_unknown() — expect(RetrievalStrategySchema.safeParse('ftp').success).toBe(false)
GREEN: add 'graph'
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag test
```

#### Concurrency tests

(none — single-threaded). Pure schema enum, no shared state.

#### Acceptance Criteria
- [ ] `strategy.test.ts` asserts `RetrievalStrategySchema.safeParse('graph').success === true` AND `safeParse('ftp').success === false`
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` exits 0
- [ ] Pass: size — file ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` green for `strategy.test.ts`; `pnpm --filter @usetheo/rag typecheck` exits 0

### T0.2 — Dispatcher routes `graph` with fail-closed-to-vector

#### Objective
Add a `graph` entry to `createDispatchingRetriever` that delegates to `createGraphRetriever`, wrapped so empty/error falls back to the vector retriever (D1).

#### Why this step
1. **What:** wire graph into `byStrategy` with a fallback wrapper.
2. **Why now:** T0.1 made this a compile error; D1 requires the fallback so graph is production-usable. This is the first production caller of `createGraphRetriever` (Baseline: none today).

#### Evidence
`retriever-selection.ts` builds `byStrategy = {vector,keyword,hybrid}` and routes `params.strategy`. `graph-retriever.ts:9` — "no anchor → empty result (fail-closed)"; the wrapper turns empty into a vector fallback.

#### Files to edit
```
packages/api/src/server/providers/retriever-selection.ts — add graph + vector-fallback wrapper
packages/api/src/server/providers/retriever-selection.test.ts — RED tests (routing + fallback)
```

#### Deep file dependency analysis
- `createDispatchingRetriever` gets `graph` from `overrides?.graph ?? wrapFallback(createGraphRetriever({pool, hopBudget?}), vector)`. The `overrides` test seam already types `Partial<Record<RetrievalStrategy,Retriever>>` — adding graph is automatic once the enum widens.

#### Deep Dives
- `wrapFallback(graph, vector): Retriever` — `retrieve(params)`: `const r = await tryGraph(params); return (r.length > 0) ? r : vector.retrieve(params)` where `tryGraph` catches `RetrieverError` → returns `[]` → triggers the vector fallback.
- Route: `byStrategy['graph'] = wrapped`. Existing vector/keyword/hybrid untouched.

#### Pseudo-code / Signatures
```pseudocode
function graphWithVectorFallback(graph, vector): Retriever
  retrieve(params):
    try { const out = await graph.retrieve(params); if (out.length > 0) return out }
    catch (e) { if (e.name !== 'RetrieverError') throw e }  -- only swallow graph traversal failure
    return vector.retrieve(params)   -- fail-closed
```

#### Tasks
1. Build the fallback wrapper.
2. Add `graph` to `byStrategy`.

#### TDD
```
RED:  dispatcher_routes_graph_to_graph_retriever() — override graph stub returns [chunk]; strategy:'graph' → graph stub called, returns its result
RED:  dispatcher_graph_empty_falls_back_to_vector() — graph stub returns []; assert vector stub is called and its result returned
RED:  dispatcher_graph_error_falls_back_to_vector() — graph stub throws RetrieverError; assert vector fallback result
RED:  dispatcher_vector_keyword_hybrid_unchanged() — the three existing strategies still route to their own retriever
GREEN: implement wrapper + wiring
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests

(none — single-threaded). The dispatcher is a pure routing function; each `retrieve` is an isolated async call with no shared mutable state.

#### Acceptance Criteria
- [ ] `retriever-selection.test.ts` asserts `strategy:'graph'` calls the graph stub, and on empty-result OR thrown `RetrieverError` the vector stub is called and its result returned
- [ ] `retriever-selection.test.ts` asserts `strategy:'vector'|'keyword'|'hybrid'` each still call their own sub-retriever (unchanged routing)
- [ ] Pass: coverage ≥ 90% on changed files; lint exits 0; file ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` green for `retriever-selection.test.ts`; `pnpm --filter @usetheo/rag-api typecheck` exits 0

### T0.3 — OpenAPI `strategy` enum accepts `graph` (retrievals + answers)

#### Objective
Add `'graph'` to the hand-written OpenAPI `strategy` enums so the documented contract + request validation accept it.

#### Why this step
1. **What:** update the OpenAPI `oz.enum([...])` string arrays in the retrievals + answers handlers.
2. **Why now:** the request-body validation uses `RetrievalStrategySchema` (already widened by T0.1), but the OpenAPI spec enum is a separate hand-written array — it must match or the docs/spec drift (Baseline: `retrievals.ts:115` lists `['vector','keyword','hybrid']`).

#### Evidence
`retrievals.ts:115` — `strategy: oz.enum(['vector', 'keyword', 'hybrid']).optional()`.

#### Files to edit
```
packages/api/src/server/handlers/retrievals.ts — add 'graph' to the OpenAPI strategy enum
packages/api/src/server/handlers/answers-stream.ts — same (if it declares a strategy enum)
packages/api/src/server/handlers/retrievals.test.ts (or a contract test) — assert graph accepted (200, not 422)
```

#### Deep file dependency analysis
- The OpenAPI enum is documentation + a second validation gate; keeping it in sync with `RetrievalStrategySchema` prevents a 422 on a schema-valid request.

#### Deep Dives
- Add `'graph'` to each `oz.enum([...])` for `strategy`. A test asserts a `strategy:'graph'` retrieval returns non-422.

#### Tasks
1. Update the enums in both handlers.

#### TDD
```
RED:  retrievals_accepts_graph_strategy() — POST /v1/retrievals {collection_id, query, strategy:'graph'} → NOT 422 (200 over a seeded collection, or 404 for unknown collection — never 422 invalid strategy)
GREEN: add 'graph' to the OpenAPI enums
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-api test:integration -- retrievals
```

#### Concurrency tests

(none — single-threaded). Request-schema validation only.

#### Acceptance Criteria
- [ ] an integration test asserts `POST /v1/retrievals {strategy:'graph'}` returns status ≠ 422 (200 over a seeded collection / 404 unknown collection — never invalid-strategy 422)
- [ ] a test asserts the OpenAPI `strategy` enum array deep-equals `RetrievalStrategySchema.options` (no drift)
- [ ] Pass: lint exits 0

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api typecheck` exits 0; `CHANGELOG.md [Unreleased]` has the graph-strategy entry

---

## Phase 1: Ingest graph extraction reachable

**Objective:** the graph store populates on ingest (flag-controlled) so a graph query has data.

### T1.1 — Wire `extractor` + `graphStore` + `graphExtraction` into the worker ingest deps

#### Objective
Enable the ingest pipeline's graph extraction (D2) by constructing the extractor + graph store in the worker and passing them (with the `graphExtraction` flag) into the ingest deps.

#### Why this step
1. **What:** build `createGraphStore(pool)` + the extractor in the worker; pass `{extractor, graphStore, graphExtraction: <flag>}` into the ingest deps.
2. **Why now:** without this the graph store is empty in production → `strategy:'graph'` always fail-closes to vector, and Phase 2 cannot prove a real graph retrieval. The ingest deps already type these fields (Baseline: `pipeline/types.ts:46-52`); they are simply never populated at the composition root.

#### Evidence
`pipeline/ingest.ts:131` — `if (deps.graphExtraction === true && deps.extractor !== undefined && deps.graphStore !== undefined)`. `worker.ts` is the ingest driver. `graph-store/index.ts` exports `createGraphStore`; `extraction/index.ts` exports the extractor factory.

#### Files to edit
```
packages/api/src/worker.ts — construct graph store + extractor; pass into ingest deps behind the graphExtraction flag
packages/api/tests/integration/graphrag-ingest-*.integration.test.ts (NEW) — RED: ingest with flag on populates graph_entities
```

#### Deep file dependency analysis
- The worker builds the ingest deps object; add the three fields. The flag reads an env (e.g. `THEORAG_GRAPH_EXTRACTION`) so it is off by default (D2) and on for the dogfood run. Best-effort is preserved by the existing `ingest.ts` guard (a failure never aborts ingest).

#### Deep Dives
- `const graphStore = createGraphStore(pool); const extractor = createGraphExtractor(...)`; `graphExtraction: process.env['THEORAG_GRAPH_EXTRACTION'] === 'true'`.
- Idempotent: re-ingest UPDATES entities by name (M19 `ON CONFLICT DO UPDATE`) — no duplicates.

#### Tasks
1. Construct store + extractor in the worker.
2. Pass them + the flag into the ingest deps.

#### TDD
```
RED:  ingest_with_graph_flag_populates_entities() — real-PG: ingest a doc with the flag on → graph_entities has ≥ 1 row for the workspace/collection
RED:  ingest_with_graph_flag_off_writes_no_entities() — flag off → 0 graph rows (ingest byte-identical)
RED:  ingest_extraction_failure_does_not_abort() — stub extractor throws → document still reaches 'ready' (best-effort)
GREEN: wire the worker
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-api test:integration -- graphrag-ingest
```

#### Concurrency tests

(none — single-threaded). Extraction runs after chunks commit within one ingest job; no shared mutable state across jobs (each is workspace/doc-scoped and idempotent via `ON CONFLICT DO UPDATE`).

#### Failure scenarios (external I/O) — see the plan-level § Failure scenarios

#### Acceptance Criteria
- [ ] a real-PG integration test asserts ingest with `THEORAG_GRAPH_EXTRACTION=true` leaves `graph_entities` with ≥ 1 row for the workspace/collection
- [ ] the same test with the flag off asserts `graph_entities` has 0 rows (ingest byte-identical)
- [ ] a stub-extractor-throws test asserts the document still reaches `status='ready'` (best-effort, never aborts)
- [ ] Pass: coverage ≥ 90% on changed files; lint exits 0

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api typecheck` exits 0; `CHANGELOG.md [Unreleased]` has the graph-strategy entry

---

## Phase 2: Prove graph strategy end-to-end + eval re-run

**Objective:** `strategy:'graph'` returns real graph results over a seeded corpus via HTTP + SDK + MCP; the eval gate is re-run on real data.

### T2.1 — Dogfood `s015-graph-strategy` (HTTP+SDK+MCP) + eval re-run

#### Objective
Add a dogfood scenario that seeds a corpus (flag on → graph populated), then drives a graph-strategy retrieval + answer via `ctx.fetch`, `ctx.sdk`, and `ctx.mcp`; re-run the M19 eval and record the numbers.

#### Why this step
1. **What:** the E2E proof (Goal metric) + the real-data gate re-run.
2. **Why now:** last, depends on Phase 0 (selectable) + Phase 1 (populated). This is the "eat your own cooking" gate.

#### Evidence
`s010-connectors/scenario.ts` (M21) is the multi-surface proof shape. `eval/run-graphrag-baseline.ts` is the gate harness. The dogfood runner sets `THEORAG_GRAPH_EXTRACTION=true` for the harness.

#### Files to edit
```
packages/api/dogfood/scenarios/s015-graph-strategy/scenario.ts (NEW)
packages/api/dogfood/runner.ts — set THEORAG_GRAPH_EXTRACTION=true for the harness (when unset), like the connectorVaultKey/rateLimitRpm pattern
```

#### Deep file dependency analysis
- The runner enables graph extraction for the harness so the seeded doc extracts a graph. s015 seeds via `seedReadyDoc`, then:
  - HTTP: `POST /v1/retrievals {strategy:'graph', ...}` → 200 with results.
  - SDK: `ctx.sdk.retrievals.create({strategy:'graph', ...})` → results.
  - MCP: `ctx.mcp.callTool('retrieve', {strategy:'graph', ...})` → not isError.
- Fail-closed proof: a query with no graph anchor still returns results (via the vector fallback) — asserted.

#### Deep Dives
- Assert a graph-strategy retrieval returns a results array (fail-closed guarantees non-empty over a real corpus). Also drive `ask` with the seeded corpus to prove the answer pipeline honors graph.

#### Pseudo-code / Signatures
```pseudocode
seed = seedReadyDoc(ctx, "<entity-rich text>")
http = POST /v1/retrievals {collection_id: seed.collectionId, query, strategy:'graph'}  -> assert 200 && results array
sdk  = ctx.sdk.retrievals.create({collection_id, query, strategy:'graph'})               -> assert Array.isArray(results)
mcp  = ctx.mcp.callTool('retrieve', {collection_id, query, strategy:'graph'})             -> assert !isError
```

#### Tasks
1. Enable the graph flag in the runner.
2. Write s015.
3. Re-run the eval; record numbers in the release/audit.

#### TDD (dogfood scenarios are executable evidence)
```
RED:  dogfood-run BEFORE Phase 0/1 → s015 graph sub-cases fail (422 / strategy absent)
GREEN: with Phases 0-1 → s015 passes (graph strategy returns results via all 3 surfaces)
REFACTOR: None expected
VERIFY: THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api dogfood-run  (expect DOGFOOD_PASS)
```

#### Concurrency tests

(none — single-threaded). Sequential dogfood scenarios.

#### Failure scenarios (external I/O) — see the plan-level § Failure scenarios

#### Acceptance Criteria
- [ ] `s015-graph-strategy` asserts a `strategy:'graph'` retrieval returns a results array via `ctx.fetch` (200), `ctx.sdk.retrievals.create` (Array), and `ctx.mcp.callTool('retrieve')` (isError false)
- [ ] `run-graphrag-baseline.ts` re-run over the seeded corpus writes recall/mrr numbers per stratum to an audit file under `.claude/knowledge-base/audits/`
- [ ] `dogfood-run` → `DOGFOOD_PASS`
- [ ] Pass: lint exits 0

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api dogfood-run` prints `DOGFOOD_PASS`; the eval numbers file exists; `CHANGELOG.md [Unreleased]` updated

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | `strategy:'graph'` rejected (enum lacks it) | T0.1, T0.3 | enum + OpenAPI accept graph |
| 2 | `createGraphRetriever` has no production caller | T0.2 | dispatcher routes graph |
| 3 | graph empty → user gets nothing | T0.2 | fail-closed-to-vector wrapper (D1) |
| 4 | ingest extraction off → graph store empty | T1.1 | worker wires extractor+store, flag-controlled |
| 5 | no E2E proof of graph strategy | T2.1 | s015 via HTTP+SDK+MCP; DOGFOOD_PASS |
| 6 | gate GO only on synthetic set | T2.1 | eval re-run on real seeded corpus, recorded |

**Coverage: 6/6 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected (per `rules/architecture.md`)
- [ ] CHANGELOG.md updated under `[Unreleased]`
- [ ] Backward compatibility preserved — `strategy` gains a value additively; vector/keyword/hybrid unchanged
- [ ] Plan-specific: `DOGFOOD_PASS` with `s015-graph-strategy` (HTTP+SDK+MCP); eval numbers recorded
- [ ] Runtime-metric proof — the dogfood run is the integration workload proving a graph-strategy retrieval round-trips the graph store
- [ ] Plan archived after `/review` = READY_TO_MERGE + PR merged

## Failure scenarios (external I/O)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `postgres:graph_entities` (DB) | empty graph store (no extraction) | query `strategy:'graph'` on a non-extracted collection | fail-closed to vector (D1) — results returned, never 500/empty |
| `postgres` recursive-CTE (DB) | traversal raises `RetrieverError` | stub graph retriever throws in the dispatcher test | dispatcher swallows `RetrieverError` only → vector fallback; other errors propagate |
| `graph extractor` (ingest) | extractor throws mid-ingest | stub extractor throws in the ingest test | best-effort — document still reaches `ready`; graph skipped, logged |
| `OpenAI embeddings` (ingest/query) | timeout during seed | dogfood tolerates the existing retry; s015 gates the happy path on the doc reaching `ready` | seed sub-case fails loudly if never ready; graph sub-cases only assert when ready |

## Final Phase: Integration Validation (MANDATORY)

Runs after all phases. NOT done until:

- [ ] `pnpm -r test` + `pnpm -r typecheck` + `pnpm -r lint` all green
- [ ] `THEORAG_PG_URI=… THEORAG_GRAPH_EXTRACTION=true pnpm --filter @usetheo/rag-api dogfood-run` → `DOGFOOD_PASS` (s015 green)
- [ ] `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}
- [ ] eval re-run numbers recorded in the audit/release
- [ ] `/review` = READY_TO_MERGE
