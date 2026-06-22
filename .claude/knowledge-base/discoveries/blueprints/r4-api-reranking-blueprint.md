# Blueprint: cross-encoder reranking on the API (`r4-api-reranking`)

**Date:** 2026-06-22
**Method:** in-repo investigation (prior art = the lib's own R2.2 reranker + our existing selection-provider pattern; no web research — per `cycle-discover` "do NOT trigger DISCOVER for own-code").

## Q1 — Is the lib ready? (gating question)

**YES — R2.2 shipped + tested.** `looprag/rerankers`:
- `Reranker` interface (`rerankers/types.ts`): `rerank(query, chunks: ScoredChunk[], opts?: {top_n?, signal?}): Promise<ScoredChunk[]>` — re-scores + reorders by relevance; populates `rerank_score`. `provider`/`model` readonly fields; optional `dispose()`. `RerankerError` for fail-fast.
- `createStubReranker()` — passthrough identity (CI/test).
- `createLocalReranker({model?})` — local cross-encoder `cross-encoder/ms-marco-MiniLM-L-6-v2` via **dynamic import** of `@huggingface/transformers` (in `packages/core` `optionalDependencies` — NOT a hard dep).
- `ScoredChunk` already has `rerank_score: z.number().optional()` (`contract/chunk/scored-chunk.ts:14`).

Pipeline integration (already wired in the lib):
- `PipelineDeps.reranker?` is OPTIONAL (NOT in `REQUIRED_DEPS = [pool, loader, chunker, embedder, retriever, llmProvider]`, `pipeline/index.ts:22`).
- `QueryOptions.rerank?: boolean` + `rerank_top_n?: number` (`pipeline/types.ts:83-85`); `AnswerOptions extends QueryOptions`.
- `query.ts:37` applies rerank: `if (opts.rerank && deps.reranker) return deps.reranker.rerank(question, chunks, {top_n: rerank_top_n ?? top_k})`. The bare retriever stays `rerank:false` (retriever-level rerank is rejected; the **pipeline** owns reranking).
- `answer.ts:40` + `answer-stream.ts` both call `queryImpl(deps, question, opts)` → so **both sync answers AND streaming answers rerank natively** when `opts.rerank` + `deps.reranker`.

⇒ API-wiring slice. The ONLY net-new mechanism is the **retrievals** path (it calls `retriever.retrieve` directly, not `pipeline.query`), which needs a handler-level rerank step.

## Q2 — The three API surfaces

| Surface | Path to rerank | Mechanism |
|---|---|---|
| `POST /v1/answers` | `pipeline.answer(q, {rerank, rerank_top_n})` → queryImpl reranks | NATIVE — thread opts |
| `POST /v1/answers/stream` | `pipeline.answerStream(q, {rerank, rerank_top_n})` → queryImpl reranks | NATIVE — thread opts via `pumpAnswerStream` |
| `POST /v1/retrievals` | handler calls `retriever.retrieve` directly (NOT pipeline) | HANDLER STEP — after retrieve, if `req.rerank` + reranker present: `scored = await reranker.rerank(req.query, scored, {top_n})` |

The Reranker is a standalone re-scorer (`rerank(query, chunks, opts)`), so the retrievals handler step is clean + honest — NOT a re-architecture.

## Q3 — Reranker injection (selection-provider pattern)

Mirror `embedder-selection.ts` / `llm-provider-selection.ts`:
- New `providers/reranker-selection.ts` → `selectReranker({explicit?, env?}): Reranker`.
- Rule: explicit injection wins → else `LOOPKNOWLEDGE_RERANKER=local` env → `createLocalReranker()` → else `createStubReranker()` (default, CI-cheap; never downloads a model unless opted in).
- `createApp` gains `reranker?: Reranker`; `buildPipelineDeps` passes `reranker: selectReranker(...)` to `createAnswerPipeline` AND threads the same reranker into `RetrievalsDeps`.

## Q4 — Design decisions (→ plan ADRs)

| # | Decision | Rationale | Rejected |
|---|---|---|---|
| D1 | Expose rerank on ALL three retrieval-bearing endpoints (answers, answers/stream, retrievals) | The request schemas already accept `rerank`; shipping it on only one leaves dead/ignored fields elsewhere (dishonest contract). One feature, complete. | answers-only → `/v1/retrievals` keeps a dead `rerank:false` hardcode. |
| D2 | `selectReranker` provider; stub default, local opt-in via env | Mirrors embedder/llm selection (consistency); stub keeps CI/dev cheap; `createLocalReranker` downloads a HF model so it MUST be opt-in. | default-local → every dev/CI run downloads a cross-encoder model (slow, surprising). |
| D3 | answers + stream rerank NATIVELY (thread opts to pipeline); retrievals reranks via a handler step (`reranker.rerank` post-retrieve) | The pipeline owns rerank for answers (queryImpl); the bare retriever rejects rerank — so the retrievals handler applies the standalone Reranker after retrieve. Each path uses the mechanism it actually has. | route retrievals through `pipeline.query` → re-architects a working handler for no gain. |
| D4 | Keep `rerank: false` in the retrievals→retriever call; apply rerank AFTER | The vector/keyword/hybrid retrievers raise `RetrieverError` on `rerank:true` (retriever-level rerank deferred); reranking is a post-retrieval re-scoring step. | pass `rerank:true` to retriever → RetrieverError. |
| D5 | `reranker` injected into `RetrievalsDeps` + `AnswersRoutesDeps` (via createApp) | DIP — handlers depend on the `Reranker` port; test seam injects a reordering stub. | construct reranker inside the handler → not testable, not DIP. |

## Q5 — Failure scenarios (external I/O = LLM, Postgres, + reranker model)

| Failure | Behavior |
|---|---|
| `rerank:true` but no reranker injected | lib skips rerank silently (`opts.rerank && deps.reranker` — both required); retrievals handler guards `if (req.rerank && reranker)`. Result: normal (un-reranked) results. Acceptable — reranker is always injected by createApp (stub default), so this is the never-configured edge. |
| reranker throws (`RerankerError`, e.g. model load fail) | answers: surfaces via `mapDomainErrorToResponse` (add RerankerError → 503/422 classification) OR for stream → `event: error`. retrievals: caught → 503 `rerank_infra_error`. |
| local model download slow (first call) | opt-in only (env); stub default has zero latency. |

## Q6 — Testability

- **Provider unit test:** `selectReranker` — explicit wins; env=local path (mock-safe — just assert the returned provider/model, don't download); stub default.
- **Reranking proof:** inject a **reordering stub reranker** (e.g. reverses order or sorts by text length + sets `rerank_score`) so tests assert (a) order changed vs no-rerank, (b) `rerank_score` populated, (c) `rerank_top_n` truncates. Stub passthrough alone can't prove reranking ran.
- **Surfaces:** contract tests (in-memory stub pipeline/reranker) for answers + retrievals rerank; integration (real pgvector + reordering stub reranker) proving the real `pipeline.answer`/`answerStream` rerank path + the retrievals handler step.

## Verdict

SHIPPABLE_WITH_CAVEATS — fully grounded in in-repo R2.2 + the established selection-provider + DIP-handler patterns. Net-new surface is the retrievals handler rerank step + the `selectReranker` provider; everything else is threading existing options. No new dependency (`@huggingface/transformers` already an optionalDependency; stub default needs nothing).
