---
slug: answers-honor-strategy
milestone_id: M23
created_at: 2026-07-11
goal: Make the answer/ask path honor `strategy` (vector/keyword/hybrid/graph) end-to-end (HTTP /v1/answers + /v1/answers/stream + SDK + MCP), proven by DOGFOOD_PASS
---

# Plan: M23 — Answers honor `strategy` (expose retriever selection on the ask path)

> **Version 1.0** — M22 made `strategy` selectable on `/v1/retrievals`, but the answer/ask path honors NO strategy for ANY strategy: `AnswerRequestSchema` has no `strategy` field and the pipeline's `queryImpl` **hardcodes** `strategy: 'vector'` (`packages/core/src/domain/pipeline/query.ts:29`). This plan threads `strategy` end-to-end through the answer path — core pipeline → HTTP (`/v1/answers` + `/v1/answers/stream`) → SDK → MCP `ask` — reusing the M22 dispatcher (`createDispatchingRetriever` + `graphWithVectorFallback`) already injected at the composition root, adding zero new runtime dependencies. Outcome: a caller can select graph (or keyword/hybrid) retrieval on the ask path and get a grounded answer over the chosen retriever, verified by `DOGFOOD_PASS`. Closes #100.

## Goal

> "Enable answer/ask consumers to select `strategy` (`vector` | `keyword` | `hybrid` | `graph`) end-to-end on `/v1/answers` + `/v1/answers/stream` (HTTP + SDK + MCP `ask`) so the answer pipeline honors the chosen retriever, measured by `pnpm --filter @usetheo/rag-api dogfood-run` returning `DOGFOOD_PASS` with a new `s016-answers-strategy` scenario driving a `strategy: 'graph'` answer over a seeded corpus via all three surfaces."

## Context

A post-release surface audit during the M22 `/review` (2026-07-11) proved the answer path ignores `strategy` and filed **#100**. M22 wired `strategy` on the retrieval read (`/v1/retrievals`) only; the answer surface stayed partial — the same "built-but-partial-surface" class M21/M22 closed for connectors and graph retrieval. The dispatcher that routes by strategy is ALREADY injected into the answer pipeline (`app.ts:391`), but `queryImpl` unconditionally calls it with `strategy: 'vector'` — so graph/keyword/hybrid are unreachable on the ask path. This plan wires the surface through an existing engine — no new engine, only threading + composition.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/domain/pipeline/types.ts` | ~150 | pre-M22 | `QueryOptions` / `AnswerOptions` (answer extends query) — the pipeline option shapes | existing fields unchanged; `strategy?` additive (default preserves vector) |
| `packages/core/src/domain/pipeline/query.ts` | 55 | pre-M22 | `queryImpl` — retrieve step; **hardcodes `strategy: 'vector'` at line 29** | validation + error layering unchanged; direct + corrective paths both route through here |
| `packages/core/src/domain/pipeline/query.test.ts` (co-located, NEW or existing) | — | — | queryImpl unit test | — |
| `packages/api/src/server/handlers/answers.ts` | ~360 | pre-M22 | `POST /v1/answers` handler + `AnswerRequestSchema` + `answersRouteDefs` (OpenAPI) | strict schema; default preserves today's behavior; cache fail-open; per-verb scope + Principal unchanged |
| `packages/api/src/server/handlers/answers.test.ts` (or `answers-strategy.test.ts` NEW) | — | — | answers handler tests | — |
| `packages/api/src/server/handlers/answers-stream.ts` | ~290 | pre-M22 | `POST /v1/answers/stream` (SSE) — reuses `AnswerRequestSchema`; `pumpAnswerStream` calls `pipeline.answerStream` | SSE contract; retrieval fully awaited before first token; cache fail-open |
| `packages/sdk/src/types.ts` | ~70 | M22 | `AnswerParams` (no strategy) vs `RetrievalParams` (has strategy) | `RetrievalStrategy` type reused; `strategy?` additive on `AnswerParams` |
| `packages/mcp/src/tools.ts` | ~200 | M22 | `ask` tool (no strategy) vs `retrieve` tool (has strategy) | `ask` forwarding unchanged except additive strategy |
| `packages/mcp/src/tools.test.ts` (or co-located) | — | — | MCP tool tests | — |
| `packages/api/dogfood/scenarios/s016-answers-strategy/scenario.ts` (NEW) | 0 | — | answer-path graph-strategy E2E proof | — |

Every file listed in a `#### Files to edit` block below appears in this table.

### Current callers / dependents

- **Symbol:** `queryImpl` in `pipeline/query.ts`
  - **Callers (production):** `pipeline/answer.ts:46` and `pipeline/answer-stream.ts:32` (both via `_internal/corrective-retrieve.ts:35,51` which calls `queryImpl(deps, question, opts)`). Threading `opts.strategy` into `queryImpl` covers **both** the direct and the corrective (rewrite → re-retrieve) paths automatically — `correctiveRetrieve` forwards the same `opts`.
  - **Invariant:** line 29 `strategy: 'vector'` must become `opts.strategy ?? 'vector'` (default preserves every existing caller).
- **Symbol:** `AnswerRequestSchema` in `handlers/answers.ts`
  - **Callers (production):** `answers.ts` (POST /v1/answers) + `answers-stream.ts:37` (imported, reused for the SSE route). Adding `strategy` covers both routes with one schema edit.
- **Symbol:** `answerCacheKey` in `core/src/domain/caches/answer-cache.ts:72`
  - **Fact:** `AnswerCacheKeyInput` ALREADY declares `strategy?` (line 43) and `answerCacheKey` ALREADY hashes it into the canonical key (line 78). The two call sites in `answers.ts` (lines 194, 258) simply never PASS it. Threading `strategy: req.strategy` into those calls is a one-line-per-site change — the cache infra is already strategy-aware (no core cache change). NOTE: `answers-stream.ts` does NOT cache (the SSE route has no `answerCacheKey` call — streaming responses are not cached), so there is nothing to thread there; only the non-streaming path needs the cache-key discrimination.
- **Symbol:** `createDispatchingRetriever` in `providers/retriever-selection.ts`
  - **Callers (production):** `app.ts:354` — the single dispatching retriever is injected into BOTH `/v1/retrievals` AND `createAnswerPipeline` (`app.ts:391`). The answer pipeline already holds the strategy-aware retriever; only the hardcode in `query.ts:29` blocks it.
- **Symbol:** `RetrievalStrategy` / `RetrievalStrategySchema` in `contract/retrieval/strategy.ts:8`
  - **State (post-M22):** `z.enum(['vector','keyword','hybrid','graph'])` — already complete. Reused, not modified.

### Domain glossary

- **strategy** — retrieval algorithm selector on a retrieve/answer request: `vector` (pgvector cosine), `keyword` (Postgres FTS), `hybrid` (RRF k=60), `graph` (bounded entity-graph traversal, M20).
- **answer/ask path** — `pipeline.answer` / `pipeline.answerStream` (core) exposed as `POST /v1/answers` + `/v1/answers/stream` (API), `answers.create`/`answers.stream` (SDK), and the `ask` MCP tool.
- **fail-closed to vector** — when graph retrieval yields nothing (empty graph store / no anchor) or raises `RetrieverError`, the dispatcher's `graphWithVectorFallback` delegates to vector — never a 500 or silent empty. Already implemented (M22); the answer path inherits it by threading `strategy` into the same dispatcher.
- **answer cache key discrimination** — the exact-answer cache key MUST include `strategy` so a `graph` answer is never served for a `vector` request over the same corpus (M9-class correctness hazard).

### Architecture boundaries affected

- `rules/architecture.md § 2` (DIP): the answer pipeline depends on the `Retriever` port; the dispatcher is injected at the composition root (`app.ts`). Threading `strategy` through `QueryOptions` respects the boundary — the pipeline passes the selector to the injected port, it does not construct retrievers. No new boundary.
- `rules/architecture.md § 6` (bounded scope): this threads the EXISTING bounded retrievers into the answer path — NOT the open-ended multi-hop Agent orchestration the `## Out of scope` reserves for the consuming Agent. The M20 hop cap stands.

## Prior Art & Related Work

- **In-repo pattern (M22 retrieval strategy wiring):** `packages/api/src/server/handlers/retrievals.ts:72` (`strategy: RetrievalStrategySchema.default('vector')`), `retrievals.ts:115` (OpenAPI `oz.enum([...])`), `retrievals.ts:230` (`strategy: req.strategy` passed to the retriever), and `retrievals-strategy.test.ts` (the `retrievalsRouteDefs` OpenAPI drift-guard). M23 mirrors this exact shape on the answer path.
- **In-repo pattern (M22 dispatcher, reused verbatim):** `packages/api/src/server/providers/retriever-selection.ts` — `createDispatchingRetriever` + `graphWithVectorFallback`. The answer pipeline already receives this dispatcher (`app.ts:391`); M23 only needs to stop hardcoding `'vector'` when calling it.
- **In-repo pattern (multi-surface dogfood):** `packages/api/dogfood/scenarios/s015-graph-strategy/scenario.ts` (M22) — the `ctx.fetch` + `ctx.sdk` + `ctx.mcp` parity-proof shape; s016 copies it for the **ask** path (`ask` MCP tool + SDK `answers` resource).
- **Discovery decision (honest):** external `/discover` is intentionally SKIPPED. Per `cycle-discover § Do NOT trigger DISCOVER for questions answered by reading your own code`, the prior art for M23 is 100% internal and freshly established by M22 (the dispatcher + the strategy contract). Running a WebSearch RAG-projects discovery would be discovery theatre (the `cycle-discover § Anti-patterns` "Discovery that turns into implementation"). The deep-research phase for M23 was an internal baseline sweep (2 parallel Explore agents + direct file reads) producing the exact `file:line` map in `## Baseline Context`.
- **Patterns skills:** (none — `ls .claude/skills/*-patterns/` returns no matches).

## Objective

- [ ] Sub-goal 1 — the core pipeline threads `strategy` from `QueryOptions` into the injected dispatcher (`query.ts` stops hardcoding `'vector'`); default preserves vector for existing callers.
- [ ] Sub-goal 2 — `POST /v1/answers` + `POST /v1/answers/stream` accept `strategy` (schema + OpenAPI), pass it to the pipeline, and discriminate the answer cache key by it.
- [ ] Sub-goal 3 — the streaming path resolves the retriever (incl. graph→vector fallback) BEFORE the first SSE token, proven by a test — a fallback never corrupts the stream.
- [ ] Sub-goal 4 — SDK `AnswerParams` + MCP `ask` tool expose `strategy`; a parity test asserts the answer-path enum == the retrieval-path enum.
- [ ] Sub-goal 5 — a dogfood scenario `s016-answers-strategy` drives a `strategy:'graph'` answer via HTTP + SDK + MCP over a seeded corpus; `DOGFOOD_PASS`.

## ADRs

### D1 — Thread `strategy` through `QueryOptions` and remove the `query.ts` hardcode (single load-bearing change)

- **Decision:** add `strategy?: RetrievalStrategy` to `QueryOptions` (which `AnswerOptions` extends) and change `query.ts:29` from `strategy: 'vector'` to `strategy: opts.strategy ?? 'vector'`.
- **Rationale:** `queryImpl` is the single retrieve chokepoint for BOTH the direct and corrective answer paths (`correctiveRetrieve` calls `queryImpl` with the same `opts`). Threading the selector here — and defaulting to `'vector'` — makes every answer path honor `strategy` with one core change while keeping every existing caller byte-identical. The dispatcher is already injected; this unblocks it.
- **Alternatives considered:** (a) resolve the retriever in each handler and inject a per-request retriever — rejected: duplicates the M22 composition-root wiring, violates DIP (the handler would construct retrievers), and diverges the two answer routes. (b) add strategy only to `AnswerOptions`, not `QueryOptions` — rejected: `queryImpl` reads `QueryOptions`; the field must live where the retrieve call reads it. (c) a second dispatcher for answers — rejected (Rule 9, reuse the M22 one).
- **Consequences:** graph/keyword/hybrid become reachable on the ask path; the fail-closed-to-vector behavior is inherited from the M22 `graphWithVectorFallback` with no new code.

### D2 — Discriminate the answer cache key by `strategy` (correctness, not new infra)

- **Decision:** pass `strategy: req.strategy` into the `answerCacheKey({...})` calls in `answers.ts` (2 sites) and `answers-stream.ts` (1 site).
- **Rationale:** a `graph`-strategy answer differs from a `vector`-strategy answer for the same question/corpus. Without strategy in the key, a cached vector answer would be served for a graph request (M9-class hazard). `AnswerCacheKeyInput.strategy` + the canonical hash ALREADY exist (`answer-cache.ts:43,78`) — only the call sites omit it.
- **Alternatives considered:** (a) leave the key as-is — rejected: silent wrong-strategy answers, a correctness bug. (b) add strategy to the cache-key hash function — unnecessary: it is already there.
- **Consequences:** a test asserts two requests differing only by `strategy` produce different cache keys (no cross-strategy cache collision).

### D3 — Streaming resolves the retriever before the first token (fail-closed never corrupts the stream)

- **Decision:** rely on the existing ordering — `answerStreamImpl` awaits `correctiveRetrieve` (→ `queryImpl` → dispatcher → `graphWithVectorFallback`) at `answer-stream.ts:32` BEFORE yielding the first `AnswerDelta`. Add a streaming test proving that under a graph strategy with an empty graph store, the fallback completes and a clean, uncorrupted stream is produced.
- **Rationale:** the risk (Q4 grill) is a mid-stream fallback corrupting the SSE token stream. By construction the retrieval (and its fallback) is fully awaited before generation starts, so the fallback cannot interleave with token emission. The test locks this invariant so a future refactor can't regress it.
- **Alternatives considered:** (a) pre-resolve the retriever in the handler before opening the SSE stream — rejected: the retrieval already completes before the first token inside the generator; adding a second resolution duplicates work. (b) no streaming test — rejected: the invariant is exactly the declared risk and must be proven (Rule: negative/edge case coverage).
- **Consequences:** the streaming path is proven fail-closed-clean; no change to the SSE contract.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Streaming fail-closed (graph→vector) corrupts the SSE token stream | High | D3: retrieval fully awaited before first token (existing ordering) + a streaming test asserting a clean stream under the empty-graph fallback | eng |
| Wrong-strategy answer served from cache (graph request → vector cached answer) | High | D2: thread `strategy` into the answer cache key (infra already strategy-aware); test asserts distinct keys per strategy | eng |
| New partial-surface gap (strategy on HTTP but not SDK/MCP `ask`) | Medium | parity test asserting answer-path enum == retrieval-path enum across HTTP + SDK + MCP; dogfood drives all three | eng |
| OpenAPI `answersRouteDefs` enum drifts from `AnswerRequestSchema` | Low | drift-guard test on `answersRouteDefs` (the M22 `retrievalsRouteDefs` pattern) | eng |
| `graph` on a non-extracted collection returns thin/empty results | Low | inherited fail-closed-to-vector (M22 `graphWithVectorFallback`) — never empty/500; asserted by the dogfood fallback sub-case | eng |

## Unresolved Questions

- Q1 — Should the non-streaming and streaming answer cache share the same key space (both discriminated by strategy)? (Assumption: yes — both call `answerCacheKey` with the same inputs incl. strategy; a shared, strategy-discriminated key is correct. `/edge-case-plan` to confirm no stream/non-stream collision.)
- Q2 — Pre-existing observation (out of M23 scope): `recency_bias` / `max_chunks_per_document` ARE threaded to the retriever but are already in the cache key (`answer-cache.ts:81,82`) — so no gap there. `strategy` is the only retrieval-affecting field currently missing from the passed inputs. (No action beyond D2.)

## Dependency Graph

```
Phase 0 (core: thread strategy through queryImpl) ──▶ Phase 1 (API: /v1/answers + /stream honor strategy + cache key + streaming test)
                                                              │
                                                              ▼
                                                        Phase 2 (SDK AnswerParams + MCP ask + parity test)
                                                              │
                                                              ▼
                                                        Phase 3 (dogfood s016 E2E via HTTP+SDK+MCP)
                                                              ▼
                                                     Final Phase (integration validation)
```

Phase 0 → 1 → 2 → 3 sequential. Phase 1 depends on 0 (pipeline honors strategy); Phase 3 depends on 0-2 (all surfaces expose it).

---

## Phase 0: Core pipeline threads `strategy` (remove the `query.ts` hardcode)

**Objective:** `queryImpl` passes the caller's `strategy` to the injected dispatcher; default `'vector'` keeps every existing caller unchanged.

### T0.1 — Add `strategy?` to `QueryOptions` and thread it in `queryImpl`

#### Objective
Add `strategy?: RetrievalStrategy` to `QueryOptions` and replace the `query.ts:29` hardcode with `opts.strategy ?? 'vector'`.

#### Why this step (action + reasoning)
1. **What:** widen `QueryOptions` with `strategy?` and thread it into the `deps.retriever.retrieve({...})` call.
2. **Why now:** D1 — this is the single load-bearing change; the dispatcher is already injected (`app.ts:391`) but `query.ts:29` hardcodes `'vector'`. `AnswerOptions extends QueryOptions`, and `correctiveRetrieve` forwards `opts` to `queryImpl`, so this one edit covers direct + corrective + streaming.

#### Evidence
`packages/core/src/domain/pipeline/query.ts:29` — `strategy: 'vector',` (the hardcode). `types.ts:104-120` — `QueryOptions` (no strategy). `_internal/corrective-retrieve.ts:35,51` — both call `queryImpl(deps, ..., opts)`.

#### Files to edit
```
packages/core/src/domain/pipeline/types.ts — add strategy?: RetrievalStrategy to QueryOptions
packages/core/src/domain/pipeline/query.ts — strategy: opts.strategy ?? 'vector'
packages/core/src/domain/pipeline/query.test.ts — RED tests (co-located; create if absent)
```

#### Deep file dependency analysis
- `QueryOptions` is extended by `AnswerOptions`; adding an optional field is backward-compatible. `query.ts` imports the `RetrievalStrategy` type from the contract (already a dependency of the retriever params). The retrieve call already accepts `strategy` in `RetrieveParams` (M22).

#### Deep Dives
- `QueryOptions.strategy?: RetrievalStrategy`. `queryImpl`: `strategy: opts.strategy ?? 'vector'`. No other line changes.

#### Tasks
1. Add `strategy?` to `QueryOptions`.
2. Thread `opts.strategy ?? 'vector'` in `queryImpl`.

#### TDD
```
RED:  query_passes_strategy_to_retriever() — stub retriever records params; queryImpl(deps, q, {strategy:'graph'}) → retriever.retrieve called with strategy:'graph'
RED:  query_defaults_strategy_to_vector() — queryImpl(deps, q, {}) → retriever.retrieve called with strategy:'vector'
GREEN: add field + thread opts.strategy ?? 'vector'
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag test
```

#### Concurrency tests

(none — single-threaded). `queryImpl` is a pure async call over an injected retriever; no shared mutable state.

#### Acceptance Criteria
- [ ] `query.test.ts` asserts `queryImpl` forwards `opts.strategy` to `retriever.retrieve` and defaults to `'vector'` when absent
- [ ] Pass: coverage ≥ 90% on changed files; lint — `pnpm --filter @usetheo/rag lint` exits 0; file ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` green for `query.test.ts`; `pnpm --filter @usetheo/rag typecheck` exits 0; `CHANGELOG.md [Unreleased]` has the answers-strategy entry

---

## Phase 1: API — `/v1/answers` + `/v1/answers/stream` honor `strategy`

**Objective:** both answer routes accept `strategy`, pass it to the pipeline, discriminate the cache key by it, and the streaming path resolves the retriever (incl. fallback) before the first token.

### T1.1 — `AnswerRequestSchema` + `answersRouteDefs` accept `strategy`; handler passes it to `pipeline.answer` + cache key

#### Objective
Add `strategy: RetrievalStrategySchema.default('vector')` to `AnswerRequestSchema` and the `answersRouteDefs` OpenAPI enum; pass `strategy: req.strategy` to `pipeline.answer(...)` and to both `answerCacheKey({...})` calls in `answers.ts`.

#### Why this step
1. **What:** expose `strategy` on `POST /v1/answers` + thread it to the pipeline and the cache key.
2. **Why now:** T0.1 made the pipeline honor `strategy`, but the HTTP schema drops it (Baseline: `AnswerRequestSchema` has no strategy). D2 requires the cache-key discrimination. `answers-stream.ts` reuses `AnswerRequestSchema`, so this one schema edit covers both routes' validation.

#### Evidence
`answers.ts:61-87` (`AnswerRequestSchema`, no strategy), `answers.ts:130-142` (`answersRouteDefs`), `answers.ts:312-327` (`pipeline.answer(...)` call, no strategy), `answers.ts:194,258` (`answerCacheKey({...})` calls, no strategy). `retrievals.ts:72,115,230` — the proven M22 shape to mirror.

#### Files to edit
```
packages/api/src/server/handlers/answers.ts — add strategy to schema + OpenAPI enum + pipeline.answer call + 2 cache-key calls
packages/api/src/server/handlers/answers-strategy.test.ts (NEW) — RED tests (schema accepts graph, OpenAPI drift, cache-key discrimination)
```

#### Deep file dependency analysis
- `RetrievalStrategySchema` is already imported by retrievals; import it into answers (same `@usetheo/rag/contract/retrieval`). `answersRouteDefs` inline OpenAPI enum mirrors `retrievalsRouteDefs`. `answerCacheKey` already accepts `strategy` — pass `strategy: req.strategy`.

#### Deep Dives
- `AnswerRequestSchema`: `strategy: RetrievalStrategySchema.default('vector')`.
- `answersRouteDefs`: `strategy: oz.enum(['vector','keyword','hybrid','graph']).optional()`.
- `pipeline.answer(req.question, { ..., strategy: req.strategy })` and both `answerCacheKey({ ..., strategy: req.strategy })`.

#### Tasks
1. Add strategy to `AnswerRequestSchema` + `answersRouteDefs`.
2. Pass `strategy: req.strategy` to `pipeline.answer` + both cache-key calls.

#### TDD
```
RED:  answer_schema_accepts_graph() — AnswerRequestSchema.safeParse({question,collection_id,strategy:'graph'}).success === true; strategy:'ftp' === false
RED:  answers_openapi_enum_accepts_graph_no_drift() — answersRouteDefs body schema accepts strategy:'graph', rejects 'ftp' (M22 retrievalsRouteDefs drift-guard pattern)
RED:  answer_cache_key_discriminates_strategy() — answerCacheKey(base+{strategy:'graph'}).key !== answerCacheKey(base+{strategy:'vector'}).key
GREEN: add strategy to schema/OpenAPI + pass to pipeline + cache key
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests

(none — single-threaded). Request-schema validation + pure cache-key hashing.

#### Acceptance Criteria
- [ ] `answers-strategy.test.ts` asserts `AnswerRequestSchema` + `answersRouteDefs` accept `strategy:'graph'` and reject `'ftp'`
- [ ] asserts `answerCacheKey` produces distinct keys for `strategy:'graph'` vs `'vector'` (all else equal)
- [ ] Pass: coverage ≥ 90% on changed files; lint exits 0; file ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` green for `answers-strategy.test.ts`; `pnpm --filter @usetheo/rag-api typecheck` exits 0

### T1.2 — `answers-stream.ts` passes `strategy` to `answerStream` + cache key; streaming fail-closed test

#### Objective
Pass `strategy: req.strategy` to `pipeline.answerStream(...)`; add a streaming test proving the graph→vector fallback completes before the first SSE token (D3). (The SSE route has NO answer cache — streaming responses are not cached — so there is no cache-key call to thread here; the D3 ordering is proven at the core in `answer-stream.test.ts` and at the pump in `answers-stream-strategy.test.ts`.)

#### Why this step
1. **What:** thread strategy through the SSE route and prove the fallback never corrupts the stream.
2. **Why now:** `answers-stream.ts` reuses `AnswerRequestSchema` (strategy added in T1.1) but the `answerStream` call + its cache-key call still omit strategy (Baseline: `answers-stream.ts:168`). D3 is the declared High risk and must be proven.

#### Evidence
`answers-stream.ts:168` (`pipeline.answerStream(...)` call, no strategy). `answer-stream.ts:32` (core) — `await correctiveRetrieve(...)` completes before the first `AnswerDelta`. (No `answerCacheKey` call exists in `answers-stream.ts` — the SSE route does not cache.)

#### Files to edit
```
packages/api/src/server/handlers/answers-stream.ts — pass strategy: req.strategy to answerStream + cache key
packages/api/src/server/handlers/answers-stream-strategy.test.ts (NEW) — RED: strategy forwarded; fail-closed-before-first-token clean stream
```

#### Deep file dependency analysis
- `pumpAnswerStream` builds the `answerStream` options object; add `strategy: req.strategy`. The retrieval (with `graphWithVectorFallback`) is awaited inside the generator before the first delta — the test injects a graph override that returns `[]` (empty graph) and asserts the stream still yields a valid `delta`→`done` sequence (vector fallback), with no error frame and no partial/duplicated tokens.

#### Deep Dives
- `pipeline.answerStream(req.question, { ..., strategy: req.strategy })` + `answerCacheKey({ ..., strategy: req.strategy })`.
- Streaming test: stub pipeline/dispatcher so `strategy:'graph'` over an empty graph falls back to vector; collect the emitted deltas; assert an ordered `delta*`→`citations?`→`done` sequence, no error, first token emitted only after retrieval resolved.

#### Tasks
1. Thread strategy into the answerStream call + cache-key call.
2. Write the streaming fail-closed test.

#### TDD
```
RED:  stream_forwards_strategy() — POST /v1/answers/stream {strategy:'graph'} → pipeline.answerStream called with strategy:'graph'
RED:  stream_fail_closed_before_first_token_clean() — graph override returns [] (empty store); assert the SSE sequence is a clean delta*→done (vector fallback), no error frame, no duplicated/partial tokens
GREEN: pass strategy to answerStream + cache key
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests

(none — single-threaded). SSE is a single async generator per request; the streaming test asserts ordering, not cross-request concurrency. No shared mutable state.

#### Failure scenarios (external I/O) — see the plan-level § Failure scenarios

#### Acceptance Criteria
- [ ] a test asserts `POST /v1/answers/stream {strategy:'graph'}` forwards `strategy:'graph'` to `pipeline.answerStream`
- [ ] a streaming test asserts that under a graph strategy over an EMPTY graph store the fallback yields a clean ordered `delta*→done` SSE sequence (no error frame, no partial/duplicated tokens) — the D3 invariant
- [ ] Pass: coverage ≥ 90% on changed files; lint exits 0; file ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` green; `pnpm --filter @usetheo/rag-api typecheck` exits 0; `CHANGELOG.md [Unreleased]` updated

---

## Phase 2: SDK + MCP `ask` parity

**Objective:** the SDK `AnswerParams` and the MCP `ask` tool expose `strategy`; a parity test asserts no surface drift.

### T2.1 — SDK `AnswerParams.strategy` + MCP `ask` tool `strategy` + parity test

#### Objective
Add `strategy?: RetrievalStrategy` to the SDK `AnswerParams` and a `strategy` input to the MCP `ask` tool (forwarded to `client.answers.create`); add a parity test asserting the answer-path strategy enum equals the retrieval-path enum.

#### Why this step
1. **What:** close the SDK + MCP ask surfaces so all three answer surfaces expose `strategy`.
2. **Why now:** without this, HTTP would expose strategy but SDK/MCP would not — the exact partial-surface gap M23 closes (Medium risk). The `ask` tool + SDK `answers` are the answer-path analogues of the M22 `retrieve` tool + SDK `retrievals`.

#### Evidence
`packages/sdk/src/types.ts` — `AnswerParams` (no strategy) vs `RetrievalParams` (has `strategy?: RetrievalStrategy` at line 36). `packages/mcp/src/tools.ts:126,136` — `retrieve` tool exposes + forwards strategy; the `ask` tool (below it) does not.

#### Files to edit
```
packages/sdk/src/types.ts — add strategy?: RetrievalStrategy to AnswerParams
packages/mcp/src/tools.ts — add strategy to the ask tool inputSchema + forward to client.answers.create
packages/mcp/src/tools.test.ts (or co-located) — RED: ask tool exposes + forwards strategy
packages/sdk/src/resources/answers.test.ts (or route-name test) — RED: answers.create forwards strategy body
```

#### Deep file dependency analysis
- `RetrievalStrategy` type is already exported from the SDK `types.ts` (M22). `AnswerParams` gains an optional field (backward-compatible). The `ask` tool mirrors the `retrieve` tool: `strategy: z.enum(['vector','keyword','hybrid','graph']).optional()` + `...(strategy !== undefined ? { strategy } : {})` into `client.answers.create`. Per memory `feedback-sdk-review-against-live-handlers`: the SDK is typed against the HTTP handlers — the route-name/body-forwarding test proves the path, not lib contracts.

#### Deep Dives
- SDK: `AnswerParams.strategy?: RetrievalStrategy`.
- MCP `ask`: add `strategy` to inputSchema + spread into the `client.answers.create({...})` call, exactly like the `retrieve` tool at `tools.ts:136`.
- Parity: a test importing both the answer-path enum source and the retrieval-path enum source asserts they are equal (`['vector','keyword','hybrid','graph']`).

#### Tasks
1. Add strategy to SDK `AnswerParams`.
2. Add strategy to the MCP `ask` tool + forward.
3. Parity test (answer enum == retrieval enum).

#### TDD
```
RED:  sdk_answers_create_forwards_strategy() — answers.create({...,strategy:'graph'}) issues POST /v1/answers with strategy:'graph' in the body (route/body assertion, not lib contract)
RED:  mcp_ask_exposes_and_forwards_strategy() — the ask tool inputSchema accepts strategy; a strategy:'graph' call forwards it to client.answers.create
RED:  answer_retrieval_strategy_parity() — the answer-path strategy enum deep-equals the retrieval-path strategy enum
GREEN: add the SDK field + MCP input + forward
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-sdk test && pnpm --filter @usetheo/rag-mcp test
```

#### Concurrency tests

(none — single-threaded). Type/schema + forwarding assertions.

#### Acceptance Criteria
- [ ] a SDK test asserts `answers.create`/`stream` forward `strategy` in the `POST /v1/answers` body
- [ ] a MCP test asserts the `ask` tool exposes `strategy` and forwards it to `client.answers.create`
- [ ] a parity test asserts the answer-path strategy enum == the retrieval-path strategy enum (no drift across surfaces)
- [ ] Pass: coverage ≥ 90% on changed files; lint exits 0

#### DoD
- [ ] `pnpm --filter @usetheo/rag-sdk test` + `pnpm --filter @usetheo/rag-mcp test` green; `pnpm -r typecheck` exits 0; `CHANGELOG.md [Unreleased]` updated

---

## Phase 3: Prove the ask path honors `strategy: 'graph'` end-to-end

**Objective:** a graph-strategy ANSWER round-trips the graph store over a seeded corpus via HTTP + SDK + MCP.

### T3.1 — Dogfood `s016-answers-strategy` (ask via HTTP + SDK + MCP)

#### Objective
Add a dogfood scenario that seeds an entity-rich corpus (graph extraction on), then drives a `strategy:'graph'` ANSWER via `ctx.fetch` (`POST /v1/answers`), `ctx.sdk.answers.create`, and `ctx.mcp` (`ask` tool) — asserting a grounded answer is produced.

#### Why this step
1. **What:** the E2E proof (Goal metric) for the ask path.
2. **Why now:** last; depends on Phases 0-2 (all answer surfaces expose + honor strategy). The "eat your own cooking" gate.

#### Evidence
`packages/api/dogfood/scenarios/s015-graph-strategy/scenario.ts` (M22) is the multi-surface proof shape (entity-rich seed "Ada Lovelace…Charles Babbage…Analytical Engine", scoped graph-entity assertion, HTTP+SDK+MCP). The runner already sets `THEORAG_GRAPH_EXTRACTION=true` (M22). s016 copies the shape for the ANSWER path.

#### Files to edit
```
packages/api/dogfood/scenarios/s016-answers-strategy/scenario.ts (NEW)
```

#### Deep file dependency analysis
- s016 seeds the entity-rich doc (reuses the s015 seed helper/corpus), waits for `ready` (extraction populates the graph for the seeded collection), then:
  - HTTP: `POST /v1/answers {collection_id, question, strategy:'graph'}` → 200 with an `answer` string + citations.
  - SDK: `ctx.sdk.answers.create({collection_id, question, strategy:'graph'})` → answer produced.
  - MCP: `ctx.mcp.callTool('ask', {collection_id, question, strategy:'graph'})` → not isError.
- Fail-closed proof: a graph-strategy answer over the seeded corpus produces a grounded answer (graph populated); the M22 fallback guarantees non-empty even if the anchor is thin.

#### Deep Dives
- Assert the HTTP/SDK/MCP ask responses each yield a non-empty answer for the seeded question under `strategy:'graph'`. Reuse the s015 seed corpus + the scoped-collection assurance that the graph is populated for THIS collection.

#### Pseudo-code / Signatures
```pseudocode
seed = seedReadyDoc(ctx, "<Ada Lovelace / Charles Babbage / Analytical Engine text>")
assert graph_entities WHERE collection_id = seed.collectionId > 0   -- graph populated for this collection
http = POST /v1/answers {collection_id: seed.collectionId, question, strategy:'graph'} -> assert 200 && answer non-empty
sdk  = ctx.sdk.answers.create({collection_id, question, strategy:'graph'})              -> assert answer non-empty
mcp  = ctx.mcp.callTool('ask', {collection_id, question, strategy:'graph'})             -> assert !isError
```

#### Tasks
1. Write s016 (seed + 3-surface ask under strategy:'graph'), following the s015 scenario-only convention (no companion doc).

#### TDD (dogfood scenarios are executable evidence)
```
RED:  dogfood-run BEFORE Phases 0-2 → s016 ask sub-cases fail (strategy dropped → 422 or vector answer, graph not honored)
GREEN: with Phases 0-2 → s016 passes (graph-strategy answer via all 3 surfaces)
REFACTOR: None expected
VERIFY: THEORAG_PG_URI=... THEORAG_GRAPH_EXTRACTION=true pnpm --filter @usetheo/rag-api dogfood-run  (expect DOGFOOD_PASS)
```

#### Concurrency tests

(none — single-threaded). Sequential dogfood scenarios.

#### Failure scenarios (external I/O) — see the plan-level § Failure scenarios

#### Acceptance Criteria
- [ ] `s016-answers-strategy` asserts a `strategy:'graph'` ANSWER is produced (non-empty) via `ctx.fetch` (`POST /v1/answers`, 200), `ctx.sdk.answers.create`, and `ctx.mcp.callTool('ask')` (isError false), over a seeded entity-rich corpus whose `graph_entities` (scoped to the seed collection) is populated
- [ ] `dogfood-run` → `DOGFOOD_PASS` (full suite, 0 regressions)
- [ ] Pass: lint exits 0

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api dogfood-run` prints `DOGFOOD_PASS`; `CHANGELOG.md [Unreleased]` updated

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | pipeline hardcodes `strategy:'vector'` (`query.ts:29`) | T0.1 | thread `opts.strategy ?? 'vector'` through `queryImpl` (covers direct + corrective) |
| 2 | `/v1/answers` drops strategy (no schema field) | T1.1 | `AnswerRequestSchema` + `answersRouteDefs` accept strategy; passed to `pipeline.answer` |
| 3 | wrong-strategy answer served from cache | T1.1 (D2) | thread `strategy` into `answerCacheKey` (2 sites) — distinct keys per strategy |
| 4 | `/v1/answers/stream` drops strategy | T1.2 | thread strategy into `answerStream` (the SSE route has no answer cache — nothing to thread there) |
| 5 | streaming fallback could corrupt the token stream | T1.2 (D3) | retrieval awaited before first token — proven by the core ordering test (`answer-stream.test.ts`) + the pump clean-sequence test (`answers-stream-strategy.test.ts`) |
| 6 | SDK `AnswerParams` lacks strategy | T2.1 | add `strategy?` to `AnswerParams` + forwarding test |
| 7 | MCP `ask` tool lacks strategy | T2.1 | add strategy input + forward to `client.answers.create` |
| 8 | surface drift (answer enum ≠ retrieval enum) | T2.1 | parity test asserting the two enums are equal |
| 9 | no E2E proof the ask path honors graph | T3.1 | s016 via HTTP+SDK+MCP `ask`; DOGFOOD_PASS |

**Coverage: 9/9 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected (per `rules/architecture.md`)
- [ ] CHANGELOG.md updated under `[Unreleased]`
- [ ] Backward compatibility preserved — `strategy` gains a value additively on the answer path; default `'vector'` keeps every existing caller unchanged
- [ ] Plan-specific: `DOGFOOD_PASS` with `s016-answers-strategy` (HTTP+SDK+MCP `ask`)
- [ ] Runtime-metric proof — the dogfood run is the integration workload proving a graph-strategy ANSWER round-trips the graph store via all three surfaces
- [ ] Plan archived after `/review` = READY_TO_MERGE + PR merged

## Failure scenarios (external I/O)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `postgres:graph_entities` (DB) | empty graph store (no anchor) under `strategy:'graph'` | streaming test: graph override returns `[]` | fail-closed to vector (inherited M22 `graphWithVectorFallback`) — a clean answer, never 500/empty |
| `postgres` recursive-CTE (DB) | traversal raises `RetrieverError` | dispatcher already swallows `RetrieverError` → vector (M22, retained) | vector fallback answer; other errors propagate (unchanged) |
| SSE stream (`/v1/answers/stream`) | fallback mid-stream corrupting tokens | streaming test asserts retrieval resolved before first delta | clean ordered `delta*→done`; no error frame, no duplicated/partial tokens (D3) |
| `OpenAI` (answer generation / seed embed) | timeout during seed/answer | dogfood tolerates the existing retry; s016 gates on the doc reaching `ready` | seed sub-case fails loudly if never ready; ask sub-cases only assert when ready |

## Final Phase: Integration Validation (MANDATORY)

Runs after all phases. NOT done until:

- [ ] `pnpm -r test` + `pnpm -r typecheck` + `pnpm -r lint` all green
- [ ] `THEORAG_PG_URI=… THEORAG_GRAPH_EXTRACTION=true pnpm --filter @usetheo/rag-api dogfood-run` → `DOGFOOD_PASS` (s016 green, 0 regressions)
- [ ] `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}
- [ ] `/review` = READY_TO_MERGE
