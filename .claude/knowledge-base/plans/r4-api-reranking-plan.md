---
slug: r4-api-reranking
created_at: 2026-06-22
goal: Expose the lib's R2.2 cross-encoder reranker on the API so rerank=true reorders results by query relevance across /v1/answers, /v1/answers/stream and /v1/retrievals, measured by integration tests asserting a reordering stub reranker changes result order + populates rerank_score when rerank=true and leaves order unchanged when rerank=false.
---

# Plan: cross-encoder reranking on the API (`r4-api-reranking`)

> **Version 1.0** — The lib (`@usetheo/rag`) already ships R2.2: a `Reranker` DIP interface + `createStubReranker()` + `createLocalReranker()` (cross-encoder `ms-marco-MiniLM-L-6-v2` via dynamic-imported `@huggingface/transformers`, an optionalDependency). `PipelineDeps.reranker?` is optional and `pipeline.query/answer/answerStream` rerank post-retrieval when `opts.rerank && deps.reranker` (`query.ts:37`). `ScoredChunk.rerank_score` already exists. The API does NOT use it: `createApp` has no reranker, `buildPipelineDeps` builds the pipeline WITHOUT a reranker, and `/v1/retrievals` hardcodes `rerank: false` (`retrievals.ts:205`). This slice adds a `selectReranker` provider (mirroring `embedder-selection.ts`), injects the reranker into the answer pipeline + the retrievals deps, and threads `rerank`/`rerank_top_n` from the request across all three retrieval-bearing endpoints. Reranking is the top RAG quality lever after hybrid retrieval. **Zero new dependency** (`@huggingface/transformers` already an optionalDependency; stub default needs nothing).

## Goal

> Enable `@usetheo/rag-api` callers to rerank results by query relevance so that `rerank=true` reorders + `rerank_score`-annotates results across `/v1/answers`, `/v1/answers/stream`, and `/v1/retrievals`, measured by integration tests asserting a reordering stub reranker changes result order + populates `rerank_score` when `rerank=true` and leaves order unchanged when `rerank=false`.

## Context

`packages/api/ROADMAP.md` notes `rerank`/`recency_bias`/`max_chunks_per_document` are "accepted-but-deferred by the default vector retriever" (CHANGELOG code-review-2026-06-13 F#1/F#3/F#5), and the retrievals handler hardcodes `rerank: false` (`retrievals.ts:205`). The lib resolved "question #5" with R2.2 (CHANGELOG: *"R2.2 @usetheo/rag/rerankers — Reranker DIP interface + local cross-encoder impl … Pipeline query() optionally reranks post-retrieval when rerank: true + reranker injected"*). Cross-encoder reranking is the single biggest retrieval-quality lever after hybrid: it re-scores the top-K candidates with a model that sees the (query, chunk) pair jointly, fixing the recall/precision gap of pure vector/keyword similarity. With hybrid (rc.32) + streaming (rc.33) shipped, reranking is the next highest user-visible quality feature. Investigation: `knowledge-base/discoveries/blueprints/r4-api-reranking-blueprint.md`.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/api/src/server/providers/reranker-selection.ts` (NEW) | 0 | — | (NEW) `selectReranker` — explicit > env-local > stub | — |
| `packages/api/src/server/providers/reranker-selection.test.ts` (NEW) | 0 | — | (NEW) unit test — selection rule | — |
| `packages/api/src/server/providers/embedder-selection.ts` | 36 | `6bde6c4` (2026-06-19) | selection-provider pattern reference | read-only reference (mirror) |
| `packages/api/src/server/app.ts` | 422 | `c2ba0a0` (2026-06-22) | composition root; `buildPipelineDeps` builds the pipeline (`app.ts:250-272`) WITHOUT a reranker; registers retrievals + answers (+ stream) | add `reranker?` option; inject into `createAnswerPipeline` + retrievals + answers (+ stream) deps; no other behavior change |
| `packages/api/src/server/handlers/answers.ts` | 131 | `c2ba0a0` (2026-06-22) | `POST /v1/answers`; `AnswerRequestSchema` (exported); `AnswersRoutesDeps` | add `rerank`/`rerank_top_n` to schema; thread to `pipeline.answer`; reuse for stream |
| `packages/api/src/server/handlers/answers-stream.ts` | 188 | `4992cd8` (2026-06-22) | `POST /v1/answers/stream`; `pumpAnswerStream` reuses `AnswerRequestSchema` | thread `rerank`/`rerank_top_n` into `pumpAnswerStream` → `answerStream` opts |
| `packages/api/src/server/handlers/retrievals.ts` | 217 | `03f088b` (2026-06-22) | `POST /v1/retrievals`; `RetrievalRequestSchema`; hardcodes `rerank: false` (`:205`) | add `rerank`/`rerank_top_n` to schema; inject reranker into `RetrievalsDeps`; apply `reranker.rerank` AFTER `retriever.retrieve`; keep retriever call `rerank: false` |
| `packages/api/src/server/handlers/_internal/helpers.ts` | ~145 | `dcf5ee2` (2026-06-20) | `mapDomainErrorToResponse` (Embedder/Retriever/Llm/Pipeline) | add `RerankerError` → 503 `rerank_infra_error` classification |
| `packages/api/tests/contract/{answers,retrievals}-rerank.contract.test.ts` (NEW) | 0 | — | (NEW) stub-reranker contract tests | — |
| `packages/api/tests/integration/reranking.integration.test.ts` (NEW) | 0 | — | (NEW) real-pgvector + reordering stub reranker, all 3 surfaces | — |
| `CHANGELOG.md` | — | `ebafd0e` | public contract | `[Unreleased] § Added` entry |
| `packages/api/ROADMAP.md` | — | `1aa6649` | roadmap | post-merge: note reranking DONE |

### Current callers / dependents

- **Symbol:** `buildPipelineDeps` (`app.ts:248`) — private to `createApp`. Adds `reranker` to the `createAnswerPipeline` call + returns it for handler injection.
- **Symbol:** `createAnswerPipeline(deps)` (`@usetheo/rag/pipeline`) — `PipelineDeps.reranker?` is OPTIONAL (not in `REQUIRED_DEPS`, `pipeline/index.ts:22`). Adding it is backward-compatible.
- **Symbol:** `Reranker` / `createStubReranker` / `createLocalReranker` / `RerankerError` (`@usetheo/rag/rerankers`, `rerankers/index.ts`) — production callers today: none in the API. This slice adds the first.
- **Symbol:** `AnswerRequestSchema` (`answers.ts`, exported `c2ba0a0`) — consumed by `answers.ts` + `answers-stream.ts`; adding `rerank`/`rerank_top_n` flows to BOTH endpoints.
- **Symbol:** `RetrievalsDeps.retriever` (`retrievals.ts:97`) — gains a sibling `reranker?`.
- **Symbol:** `mapDomainErrorToResponse` (`_internal/helpers.ts:109`) — handles 4 domain errors; gains `RerankerError`.
- **External (other repos):** none.

### Domain glossary

- **reranker** — a cross-encoder that re-scores `(query, chunk)` pairs jointly and reorders the candidate list by true relevance (more accurate than the bi-encoder cosine used at retrieval). Interface: `rerank(query, chunks, {top_n?, signal?}) → ScoredChunk[]` with `rerank_score` populated.
- **rerank_top_n** — max results to keep after reranking (defaults to `top_k`).
- **cross-encoder** — `ms-marco-MiniLM-L-6-v2`; the `createLocalReranker` model (dynamic-imported, opt-in).
- **selection provider** — the API idiom (`embedder-selection.ts`, `llm-provider-selection.ts`) resolving a concrete dep from options/env behind a pure function.
- **stub reranker** — `createStubReranker()` identity passthrough (CI default); a *reordering* stub is used in tests to PROVE reranking ran.

### Architecture boundaries affected

- **interface layer only:** new `reranker-selection.ts` lives in API `providers/`, consuming the lib `Reranker` port — same inward dependency as embedder/llm selection (`architecture.md § 1`). No new boundary crossed.
- **DIP:** handlers + pipeline depend on the `Reranker` abstraction (test seam: reordering stub), never on the concrete cross-encoder.

## Prior Art & Related Work

- **In-repo lib (design source):** `packages/core/src/domain/rerankers/{types,stub-reranker,local-reranker,index}.ts` (R2.2, tested); `pipeline/query.ts:30-40` (rerank application); `pipeline/types.ts:40-42,83-85` (`PipelineDeps.reranker?`, `QueryOptions.rerank`/`rerank_top_n`); `contract/chunk/scored-chunk.ts:14` (`rerank_score`).
- **In-repo blueprint:** `knowledge-base/discoveries/blueprints/r4-api-reranking-blueprint.md` (Q1 lib-ready, Q2 surfaces, Q3 injection, Q4 ADRs, Q5 failures, Q6 testability).
- **In-repo pattern (selection provider):** `providers/embedder-selection.ts`, `providers/llm-provider-selection.ts` — the exact idiom mirrored for `reranker-selection.ts`.
- **In-repo pattern (DIP handler dep + domain-error mapping):** `handlers/_internal/helpers.ts:mapDomainErrorToResponse`.
- **In-repo test harness:** `tests/integration/answers-pg.integration.test.ts` + `retrievals-pg.integration.test.ts` + `_helpers/seed-corpus.ts` — reused.

## Objective

- [ ] Sub-goal 1 — `selectReranker` resolves explicit > env-local > stub.
- [ ] Sub-goal 2 — `createApp` injects a reranker into the answer pipeline + retrievals + answers deps.
- [ ] Sub-goal 3 — `rerank`/`rerank_top_n` thread from `/v1/answers` + `/v1/answers/stream` to `pipeline.answer`/`answerStream`.
- [ ] Sub-goal 4 — `/v1/retrievals` applies `reranker.rerank` post-retrieve when `rerank=true` (retriever call stays `rerank:false`).
- [ ] Sub-goal 5 — `rerank=true` reorders + populates `rerank_score`; `rerank=false` leaves order unchanged (integration-proven on all 3 surfaces).
- [ ] Sub-goal 6 — `RerankerError` maps to a typed response (503 / `event: error`).

## ADRs

### D1 — Expose rerank on all three retrieval-bearing endpoints

- **Decision:** thread `rerank`/`rerank_top_n` into `/v1/answers`, `/v1/answers/stream`, and `/v1/retrievals`.
- **Rationale:** the request schemas accept the field; shipping on only one leaves dead/ignored fields elsewhere (dishonest contract). One feature, complete surface.
- **Alternatives considered:** answers-only — rejected: `/v1/retrievals` would keep a dead `rerank:false` hardcode while advertising the param.
- **Consequences:** one coherent feature across the retrieval surface; the retrievals path needs a handler-level rerank step (D3).

### D2 — `selectReranker` provider; stub default, local opt-in via env

- **Decision:** `selectReranker({explicit?, env?})` → explicit wins → `THEORAG_RERANKER=local` → `createLocalReranker()` → else `createStubReranker()`.
- **Rationale:** mirrors `selectEmbedder`/`selectLlmProvider` (consistency); stub keeps CI/dev cheap; `createLocalReranker` downloads a HF model so it MUST be opt-in.
- **Alternatives considered:** default-local — rejected: every CI/dev run would download a cross-encoder (slow, surprising).
- **Consequences:** reranker is ALWAYS present (stub default), so `deps.reranker` is never undefined in production; rerank fires whenever `rerank=true`.

### D3 — answers/stream rerank NATIVELY (pipeline); retrievals reranks via a handler step

- **Decision:** answers + stream pass `rerank`/`rerank_top_n` to `pipeline.answer`/`answerStream` (queryImpl reranks). Retrievals applies `reranker.rerank(query, scored, {top_n})` in the handler AFTER `retriever.retrieve`, keeping the retriever call `rerank: false`.
- **Rationale:** the pipeline owns rerank for answers; the bare vector/keyword/hybrid retriever raises `RetrieverError` on `rerank:true` (retriever-level rerank deferred) — so the retrievals handler applies the standalone `Reranker` (designed for exactly `rerank(query, chunks, opts)`) post-retrieve.
- **Alternatives considered:** route retrievals through `pipeline.query` — rejected: re-architects a working handler for no gain.
- **Consequences:** two mechanisms, each matching the surface it has; retrievals handler gains a small guarded rerank step.

### D4 — `RerankerError` → typed response

- **Decision:** extend `mapDomainErrorToResponse` with `RerankerError` → 503 `rerank_infra_error` + `Retry-After`. In the stream path it surfaces via the existing `classifyStreamError` default/branch as `rerank_infra_error`.
- **Rationale:** fail-fast typed errors (Unbreakable Rule 8); a model-load failure is infra, retryable.
- **Alternatives considered:** let it fall to 500 — rejected: loses the typed, retryable signal.
- **Consequences:** consistent error envelope across the retrieval surface.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| `createLocalReranker` downloads a HF model on first use (latency/disk) | Medium | Opt-in via `THEORAG_RERANKER=local` only; stub is the default — zero cost unless configured | API |
| Reranking adds latency (extra model pass over top-K) | Low | Bounded by `top_k`; opt-in per request (`rerank=true`); `rerank_top_n` caps output | API |
| Two rerank mechanisms (pipeline-native vs handler-step) could drift | Low | Both call the same injected `Reranker`; integration tests cover all 3 surfaces with the same reordering stub | API |
| `rerank=true` with reranker somehow absent → silent no-op | Low | createApp always injects (stub default); handler guards `if (req.rerank && reranker)`; documented | API |

## Unresolved Questions

- Q1 — Should `rerank` default to `true` once a real cross-encoder is the production default? Deferred: defaulting on would change latency/cost for every caller; keep opt-in (`default false`) until a production reranker is configured + benchmarked. Flagged for `/edge-case-plan`.
- Q2 — Should `recency_bias` / `max_chunks_per_document` (the other two deferred retriever flags) be exposed in the same slice? No — out of scope; they are retriever-level features the lib still defers (the retriever rejects them), unlike rerank which the lib fully supports. Separate future slice.

## Dependencies

**(none — no new runtime dependency.)** `@usetheo/rag/rerankers` is an existing export of the already-present `@usetheo/rag` workspace dep. `@huggingface/transformers` is already in `packages/core` `optionalDependencies` and is dynamic-imported only by `createLocalReranker` (opt-in); the stub default needs nothing. No `package.json` change. Per Unbreakable Rule 9, nothing is reinvented.

## Dependency Graph

```
Phase 1 ──▶ T1.1 (selectReranker provider + createApp injection)
                │
                ├──▶ T1.2 (answers + answers/stream rerank threading)
                │
                └──▶ T1.3 (retrievals handler rerank step)
                              │
                              ▼
                  Final Phase: Integration Validation
```

T1.1 blocks T1.2 and T1.3 (both need the injected reranker). T1.2 and T1.3 are independent after T1.1.

---

## Phase 1: Reranking across the retrieval surface

**Objective:** inject a reranker and thread `rerank` through answers, stream, and retrievals.

### T1.1 — `selectReranker` provider + createApp injection

#### Objective
Add `selectReranker` and wire a reranker into the answer pipeline + retrievals/answers deps.

#### Why this step (action + reasoning)

1. **What this step does** — create `providers/reranker-selection.ts` (`selectReranker`), add `reranker?: Reranker` to `CreateAppOptions`, pass `reranker: selectReranker(...)` to `createAnswerPipeline` in `buildPipelineDeps`, and thread the same reranker into the retrievals + answers (+ stream) handler deps. Unit-test the selection rule.

2. **Why it is necessary now** — every downstream surface (T1.2, T1.3) needs the injected reranker; building the injection first (with a unit test for the selection rule) is the foundation, mirroring how `selectEmbedder`/`selectLlmProvider` are the base of the pipeline wiring (ADR D2).

#### Evidence
- Selection pattern: `providers/embedder-selection.ts:1-36`.
- Reranker exports: `rerankers/index.ts`; optional dep: `pipeline/index.ts:22` (`REQUIRED_DEPS` excludes reranker).
- Pipeline build site: `app.ts:250-272`.

#### Files to edit
```
packages/api/src/server/providers/reranker-selection.ts — (NEW) selectReranker
packages/api/src/server/providers/reranker-selection.test.ts — (NEW) RED unit test
packages/api/src/server/app.ts — reranker? option + inject into createAnswerPipeline + handler deps
```

#### Deep file dependency analysis
- `reranker-selection.ts` (NEW): imports `createStubReranker`, `createLocalReranker`, `type Reranker` from `@usetheo/rag/rerankers`. No downstream until app.ts wires it.
- `app.ts`: `CreateAppOptions.reranker?`; `buildPipelineDeps` returns `reranker` + passes it to `createAnswerPipeline`; `createApp` injects `reranker` into `RetrievalsDeps` + `AnswersRoutesDeps` (+ stream).

#### Deep Dives
- Selection rule: `opts.explicit ?? (env.THEORAG_RERANKER==='local' ? createLocalReranker() : createStubReranker())`.
- Invariant: reranker is ALWAYS resolved (stub default) → `deps.reranker` never undefined in production.
- Edge cases: explicit injection (test seam) wins; unknown env value → stub.

#### Pseudo-code / Signatures
```pseudocode
export interface SelectRerankerOptions { explicit?: Reranker; env?: NodeJS.ProcessEnv }
function selectReranker(opts = {}): Reranker
  if opts.explicit: return opts.explicit
  env = opts.env ?? process.env
  return env['THEORAG_RERANKER'] === 'local' ? createLocalReranker({}) : createStubReranker()
```

#### Tasks
1. Write `reranker-selection.test.ts` (RED).
2. Implement `selectReranker` (GREEN).
3. Wire into `app.ts` (option + pipeline + handler deps).

#### TDD
```
RED:     test_select_reranker_explicit_wins() — explicit reranker returned as-is
RED:     test_select_reranker_env_local_returns_local() — THEORAG_RERANKER=local → provider !== 'stub'
RED:     test_select_reranker_defaults_to_stub() — no env → provider === 'stub'
GREEN:   Implement selectReranker + wire app.ts
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -- reranker-selection
```

#### Concurrency tests (only when applicable)
(none — single-threaded)

#### Acceptance Criteria
- [ ] All 3 RED tests pass: `pnpm --filter @usetheo/rag-api test -- reranker-selection` exits 0.
- [ ] Complexity ≤ 10: `pnpm --filter @usetheo/rag-api lint` reports zero `complexity` errors on `reranker-selection.ts`.
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0 with zero errors on changed files.
- [ ] Size ≤ 500: `wc -l packages/api/src/server/providers/reranker-selection.ts` returns ≤ 500.
- [ ] Types clean: `pnpm -r typecheck` exits 0.

#### DoD
- [ ] Unit tests green: `pnpm --filter @usetheo/rag-api test -- reranker-selection` exits 0.
- [ ] Types clean: `pnpm -r typecheck` exits 0.
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0.
- [ ] Size budget respected: `wc -l` on the new file returns ≤ 500.

### T1.2 — rerank on `/v1/answers` + `/v1/answers/stream`

#### Objective
Thread `rerank`/`rerank_top_n` from the answers request (shared schema) to `pipeline.answer` (sync) and `answerStream` (SSE).

#### Why this step (action + reasoning)

1. **What this step does** — add `rerank` (default false) + `rerank_top_n` (optional) to `AnswerRequestSchema` (shared by both answer endpoints); pass them to `pipeline.answer(question, {..., rerank, rerank_top_n})` and through `pumpAnswerStream` → `answerStream(question, {..., rerank, rerank_top_n})`; extend `mapDomainErrorToResponse` with `RerankerError`.

2. **Why it is necessary now** — answers is the highest-value surface (final answer quality); both endpoints rerank natively via `queryImpl` (ADR D3), so threading the opts is the whole change. Requires T1.1's injected reranker.

#### Evidence
- `answer.ts:40` + `answer-stream.ts` call `queryImpl(deps, question, opts)`; `query.ts:37` reranks on `opts.rerank && deps.reranker`.
- `AnswerRequestSchema` (`answers.ts`, exported); `pumpAnswerStream` (`answers-stream.ts`).
- `mapDomainErrorToResponse` (`_internal/helpers.ts:109`).

#### Files to edit
```
packages/api/src/server/handlers/answers.ts — add rerank/rerank_top_n to AnswerRequestSchema; thread to pipeline.answer
packages/api/src/server/handlers/answers-stream.ts — thread rerank/rerank_top_n into pumpAnswerStream → answerStream
packages/api/src/server/handlers/_internal/helpers.ts — RerankerError → 503 rerank_infra_error
packages/api/tests/contract/answers-rerank.contract.test.ts — (NEW) stub-reranker contract tests
```

#### Deep file dependency analysis
- `answers.ts`: `AnswerRequestSchema` gains `rerank: z.boolean().default(false)` + `rerank_top_n: z.number().int().min(1).max(50).optional()`; the `pipeline.answer(...)` call passes both. The stream handler reuses the schema automatically; `pumpAnswerStream`'s `AnswerStreamRequest` + call site gains the two fields.
- `helpers.ts`: add `if (err instanceof RerankerError) return c.json({error:'rerank_infra_error', detail}, 503, {'Retry-After':'5'})`.

#### Deep Dives
- Invariant: `rerank` default false → existing callers unchanged (no rerank unless opted in).
- Edge cases: `rerank=true` but stub passthrough reranker → order unchanged but `rerank_score` populated (contract test uses a REORDERING stub to prove reordering).
- `rerank_top_n` caps output length.

#### Pseudo-code / Signatures
```pseudocode
AnswerRequestSchema = z.object({ question, collection_id, top_k,
  rerank: z.boolean().default(false), rerank_top_n: z.number().int().min(1).max(50).optional() }).strict()

# sync: pipeline.answer(req.question, { top_k, collection, rerank: req.rerank, rerank_top_n: req.rerank_top_n })
# stream: pumpAnswerStream(stream, pipeline, { ...req, rerank, rerank_top_n }) → answerStream(q, {rerank, rerank_top_n})
```

#### Tasks
1. Write `answers-rerank.contract.test.ts` (RED).
2. Add fields to `AnswerRequestSchema`; thread to `pipeline.answer`.
3. Thread through `pumpAnswerStream` → `answerStream`.
4. Add `RerankerError` to `mapDomainErrorToResponse`.

#### TDD
```
RED:     test_answers_rerank_threads_to_pipeline() — rerank:true + rerank_top_n → stub pipeline.answer receives {rerank:true, rerank_top_n} (captured opts)
RED:     test_answers_rerank_false_not_threaded() — rerank omitted → pipeline.answer receives rerank:false
RED:     test_answers_stream_rerank_threads_to_answerstream() — stream rerank:true → stub answerStream receives rerank:true (captured opts)
RED:     test_answers_reranker_error_maps_503() — stub pipeline.answer throws RerankerError → 503 rerank_infra_error (sync)
NOTE:    actual reordering proven end-to-end in reranking.integration.test.ts (real pipeline + reordering reranker)
GREEN:   Add schema fields + thread opts + RerankerError mapping
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -- answers-rerank
```

#### Concurrency tests (only when applicable)
(none — single-threaded)

#### Acceptance Criteria
- [ ] All 4 RED tests pass: `pnpm --filter @usetheo/rag-api test -- answers-rerank` exits 0.
- [ ] Non-streaming + stream regression: `pnpm --filter @usetheo/rag-api test -- answers` exits 0 (existing answers + answers-stream tests unchanged).
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0 with zero errors on changed files.
- [ ] Size ≤ 500: `wc -l packages/api/src/server/handlers/answers.ts packages/api/src/server/handlers/answers-stream.ts` returns each ≤ 500.
- [ ] Types clean: `pnpm -r typecheck` exits 0.

#### DoD
- [ ] Contract tests green: `pnpm --filter @usetheo/rag-api test -- answers-rerank` exits 0.
- [ ] Types clean: `pnpm -r typecheck` exits 0.
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0.
- [ ] Size budget respected: `wc -l` on changed files returns each ≤ 500.

### T1.3 — rerank on `/v1/retrievals` (handler step)

#### Objective
Apply `reranker.rerank` after `retriever.retrieve` when `rerank=true`.

#### Why this step (action + reasoning)

1. **What this step does** — add `rerank`/`rerank_top_n` to `RetrievalRequestSchema`; inject `reranker` into `RetrievalsDeps`; after `retriever.retrieve` (which keeps `rerank: false`), if `req.rerank` apply `scored = await reranker.rerank(req.query, scored, {top_n: req.rerank_top_n})`.

2. **Why it is necessary now** — completes the feature surface (ADR D1). The retrievals handler calls the retriever directly (not the pipeline), so the standalone `Reranker` is applied as a post-retrieve step (ADR D3/D4). Requires T1.1's injected reranker.

#### Evidence
- `retrievals.ts:205` hardcodes `rerank: false`; `RetrievalRequestSchema` (`retrievals.ts:83`); `RetrievalsDeps.retriever` (`:97`).
- `Reranker.rerank(query, chunks, {top_n})` (`rerankers/types.ts`).

#### Files to edit
```
packages/api/src/server/handlers/retrievals.ts — schema fields + reranker dep + post-retrieve rerank step
packages/api/src/server/app.ts — pass reranker into registerRetrievalsRoutes deps
packages/api/tests/contract/retrievals-rerank.contract.test.ts — (NEW) stub-reranker contract tests
```

#### Deep file dependency analysis
- `retrievals.ts`: `RetrievalRequestSchema` gains `rerank`/`rerank_top_n`; `RetrievalsDeps` gains `reranker?: Reranker`; after retrieve, guarded rerank step; wrap in the existing try/catch so `RerankerError` flows to `mapDomainErrorToResponse`.
- `app.ts`: `registerRetrievalsRoutes(app, { collectionsRepo, retriever, reranker })`.

#### Deep Dives
- Keep the retriever call `rerank: false` (the retriever rejects `rerank:true` — ADR D4).
- Invariant: `rerank=false` (default) → no reranker call → byte-identical to current behavior.
- Edge cases: empty results → rerank of `[]` returns `[]`; `rerank_top_n` truncates; `rerank_top_n > len` returns all (EC-2); rerank composes with any strategy (EC-1 — it re-scores whatever the dispatching retriever returned).
- (EC-3) OpenAPI note: add to the 200 description that when `rerank=true` the array order is authoritative (sorted by `rerank_score`); the `score` field remains the pre-rerank retrieval score.

#### Pseudo-code / Signatures
```pseudocode
RetrievalRequestSchema += { rerank: z.boolean().default(false), rerank_top_n: z.number().int().min(1).max(50).optional() }
# after: let scored = await retriever.retrieve({...})
if (req.rerank && deps.reranker) scored = await deps.reranker.rerank(req.query, scored, { top_n: req.rerank_top_n })
return c.json({ trace_id, results: scored })
```

#### Tasks
1. Write `retrievals-rerank.contract.test.ts` (RED).
2. Add schema fields + `reranker` dep + post-retrieve step.
3. Wire reranker into `registerRetrievalsRoutes` in app.ts.

#### TDD
```
RED:     test_retrievals_rerank_reorders_results() — reordering stub + rerank:true → results order changed + rerank_score set
RED:     test_retrievals_rerank_false_unchanged() — rerank:false → reranker NOT invoked, order identical
RED:     test_retrievals_rerank_top_n_truncates() — rerank_top_n:2 → results.length === 2
RED:     test_retrievals_reranker_error_maps_503() — reranker throws → 503 rerank_infra_error
RED:     test_retrievals_rerank_composes_with_hybrid() — (EC-1) strategy:hybrid + rerank:true → order changed + rerank_score set
RED:     test_retrievals_rerank_top_n_larger_than_results_returns_all() — (EC-2) rerank_top_n:50 over 5 → length 5, no error
GREEN:   Add schema + dep + post-retrieve rerank step
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -- retrievals-rerank
```

#### Concurrency tests (only when applicable)
(none — single-threaded)

#### Acceptance Criteria
- [ ] All 6 RED tests pass (incl. EC-1 hybrid-compose + EC-2 top_n-overflow): `pnpm --filter @usetheo/rag-api test -- retrievals-rerank` exits 0.
- [ ] Retrievals regression: `pnpm --filter @usetheo/rag-api test -- retrievals.contract` exits 0 (vector/keyword/hybrid unchanged).
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0 with zero errors on changed files.
- [ ] Size ≤ 500: `wc -l packages/api/src/server/handlers/retrievals.ts` returns ≤ 500.
- [ ] Types clean: `pnpm -r typecheck` exits 0.

#### DoD
- [ ] Contract tests green: `pnpm --filter @usetheo/rag-api test -- retrievals-rerank` exits 0.
- [ ] Types clean: `pnpm -r typecheck` exits 0.
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0.
- [ ] Size budget respected: `wc -l` on the changed file returns ≤ 500.

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | selectReranker explicit > env-local > stub | T1.1 | 3 unit tests |
| 2 | reranker injected into pipeline + handler deps | T1.1 | app.ts wiring (verified via downstream tests) |
| 3 | /v1/answers threads rerank to pipeline when rerank=true | T1.2 | `test_answers_rerank_threads_to_pipeline` (+ integration reordering) |
| 4 | /v1/answers rerank=false not threaded | T1.2 | `test_answers_rerank_false_not_threaded` |
| 5 | /v1/answers/stream threads rerank | T1.2 | `test_answers_stream_rerank_threads_to_answerstream` |
| 6 | RerankerError → 503 | T1.2 | `test_answers_reranker_error_maps_503` |
| 7 | /v1/retrievals reranks when rerank=true | T1.3 | `test_retrievals_rerank_reorders_results` |
| 8 | /v1/retrievals rerank=false unchanged | T1.3 | `test_retrievals_rerank_false_unchanged` |
| 9 | rerank_top_n truncates | T1.3 | `test_retrievals_rerank_top_n_truncates` |
| 10 | retrievals RerankerError → 503 | T1.3 | `test_retrievals_reranker_error_maps_503` |
| 11 | All 3 surfaces rerank end-to-end vs real pgvector | T1.2, T1.3 | `reranking.integration.test.ts` (Final Phase) validates the T1.2 answers/stream + T1.3 retrievals rerank paths end-to-end |
| 12 | (EC-1) rerank composes with hybrid/keyword strategy | T1.3 | `test_retrievals_rerank_composes_with_hybrid` |
| 13 | (EC-2) rerank_top_n > result count returns all | T1.3 | `test_retrievals_rerank_top_n_larger_than_results_returns_all` |

**Coverage: 13/13 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed: T1.1/T1.2/T1.3 DoD ticked.
- [ ] All tests passing: `pnpm --filter @usetheo/rag-api test` exits 0 AND `THEORAG_PG_URI=postgresql://therag:therag@localhost:5433/therag pnpm --filter @usetheo/rag-api test:integration` exits 0.
- [ ] Zero type errors: `pnpm -r typecheck` exits 0.
- [ ] Zero lint errors: `pnpm -r lint` exits 0 (pre-existing no-console warnings unaffected).
- [ ] File-size budget respected: `wc -l` on each changed file returns ≤ 500.
- [ ] CHANGELOG updated: `grep -q "r4-api-reranking" CHANGELOG.md` returns exit 0 (Unbreakable Rule 6).
- [ ] Backward compatibility preserved: `rerank` defaults false → existing answers/retrievals callers byte-identical — `pnpm --filter @usetheo/rag-api test -- answers.contract retrievals.contract` exits 0.
- [ ] Runtime-metric proof: a reordering stub reranker observably changes result order + sets `rerank_score` in the integration workload (`reranking.integration.test.ts`).
- [ ] Plan archived after `/review` READY_TO_MERGE + PR merged: `test -f knowledge-base/plans/completed/r4-api-reranking-plan.md` returns exit 0.

## Failure scenarios (when I/O external)

External I/O = reranker model (local cross-encoder) + Postgres (retrieval) + LLM (answers).

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| reranker (local model) | model load / inference failure | inject a stub reranker that throws `RerankerError` | sync answers + retrievals → 503 `rerank_infra_error` (`test_*_reranker_error_maps_503`); stream → `event: error` `rerank_infra_error` |
| reranker | `rerank=true` but reranker absent (never-configured edge) | construct deps without a reranker (guarded path) | no rerank applied; un-reranked results returned (no crash) |
| Postgres (retrieval) | retrieval error before rerank | existing retrieval error path (unchanged) | existing 503/422 mapping; rerank step never reached |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** validate reranking end-to-end across all three surfaces against real pgvector.

### Execution
```
pnpm --filter @usetheo/rag-api test
THEORAG_PG_URI=postgresql://therag:therag@localhost:5433/therag pnpm --filter @usetheo/rag-api test:integration
pnpm -r typecheck
pnpm -r lint
```

`reranking.integration.test.ts` seeds a corpus, injects a REORDERING stub reranker, and asserts on all three surfaces: `rerank=true` changes order + sets `rerank_score`; `rerank=false` leaves order unchanged.

### Acceptance Criteria
- [ ] All suites green: `pnpm --filter @usetheo/rag-api test` AND `THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration` each exit 0.
- [ ] Coverage on changed branches: the rerank-on and rerank-off branches are each exercised by a passing test on each surface.
- [ ] Zero type errors: `pnpm -r typecheck` exits 0.
- [ ] Zero lint errors: `pnpm -r lint` exits 0 (pre-existing no-console warnings excepted).
- [ ] Runtime-metric proof: the reordering stub reranker observably changes order + sets `rerank_score` (`reranking.integration.test.ts`).
- [ ] Failure scenarios green: the `RerankerError → 503` tests pass.

### If Validation Fails
1. Separate plan-caused failures from pre-existing.
2. Fix all plan-caused failures before declaring complete.
3. Re-run the chain.
4. Log pre-existing issues in the PR description; they do not block.
