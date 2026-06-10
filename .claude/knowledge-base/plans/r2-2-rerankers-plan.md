# Plan: r2-2-rerankers — Reranker DIP interface + local cross-encoder impl

> **Version 1.0** — adds `Reranker` interface at `@usetheo/rag/rerankers` (new subpath, mirrors Embedder/LlmProvider DIP pattern) + `createStubReranker` (CI) + `createLocalReranker` via `@huggingface/transformers` cross-encoder (`cross-encoder/ms-marco-MiniLM-L-6-v2`). Wires optional reranker into `pipeline.query()` when `rerank: true`. Resolves question #5.

## Goal

> "Enable `@usetheo/rag` consumers to optionally rerank retrieval results via a local cross-encoder so that `top-1 rerank_score > top-1 original_score` in ≥ 80% of test queries, measured by `packages/rag/src/rerankers/__tests__/reranker.test.ts` returning GREEN with ≥ 8 assertions covering: stub passthrough, local reranker reorders, rerank_score populated, empty input, top_n truncation, pipeline integration."

## Context

`ScoredChunk` already has `rerank_score: z.number().optional()`. `RetrieveParams` has `rerank: boolean` (currently throws `RetrieverError` when true). Pipeline `query.ts` hardcodes `rerank: false`. This slice adds the reranker layer between retriever output and pipeline return.

## ADRs

### D1 — Local cross-encoder via `@huggingface/transformers`

**Decision:** `createLocalReranker({model?})` uses `@huggingface/transformers` (already in CLAUDE.md stack as replacement for legacy `@xenova/transformers`) with `cross-encoder/ms-marco-MiniLM-L-6-v2` (22M params, fast, well-validated for reranking). Model auto-downloads on first call.

**Alternatives rejected:**
- Cohere API: rejected — user chose local, no external provider
- OpenAI: rejected — no reranking endpoint exists
- LLM-based rerank: rejected — expensive, slow, overkill

### D2 — Reranker is optional in PipelineDeps

**Decision:** `PipelineDeps.reranker?: Reranker` is optional. When absent, `pipeline.query()` skips reranking (backward compatible). When present AND `QueryOptions.rerank` is true, reranker runs post-retrieval.

### D3 — Wiring triad pillar (c) DEFERRED

Consistent with prior slices.

## Dependency Graph

```
T1.1 (Reranker interface + types + RerankerError)
  ↓
T1.2 (createStubReranker)
  ↓
T1.3 (createLocalReranker — @huggingface/transformers)
  ↓
T2.1 (wire into pipeline.query + PipelineDeps)
  ↓
T2.2 (subpath export + package.json + tests + CHANGELOG)
```

## Phases

### Phase 1 — Reranker module

#### T1.1 — Interface + types

- `packages/rag/src/rerankers/types.ts` (NEW)

```ts
interface Reranker {
  readonly provider: string;
  readonly model: string;
  rerank(query: string, chunks: ScoredChunk[], opts?: RerankOptions): Promise<ScoredChunk[]>;
  dispose?(): void;
}
interface RerankOptions { top_n?: number; signal?: AbortSignal; }
class RerankerError extends Error { ... }
```

#### T1.2 — Stub reranker

- `packages/rag/src/rerankers/stub-reranker.ts` (NEW)
- Returns input chunks unchanged, sets `rerank_score = score`.

#### T1.3 — Local cross-encoder reranker

- `packages/rag/src/rerankers/local-reranker.ts` (NEW)
- `@huggingface/transformers` in `optionalDependencies`
- Lazy model load on first `rerank()` call
- Scores each (query, chunk.text) pair via cross-encoder, sorts desc, truncates to `top_n`

### Phase 2 — Pipeline wiring + exports

#### T2.1 — Wire into pipeline

- `packages/rag/src/pipeline/types.ts` — add `reranker?: Reranker` to PipelineDeps
- `packages/rag/src/pipeline/query.ts` — after retriever.retrieve(), if reranker present AND rerank requested, call reranker.rerank()

#### T2.2 — Exports + tests + CHANGELOG

- `packages/rag/src/rerankers/index.ts` (NEW)
- `packages/rag/package.json` — add `./rerankers` subpath
- Tests + CHANGELOG

## Coverage Matrix

| # | Requirement | Mapped to |
|---|---|---|
| 1 | Reranker DIP interface | T1.1 |
| 2 | Stub reranker (CI) | T1.2 |
| 3 | Local cross-encoder | T1.3 |
| 4 | Pipeline integration | T2.1 |
| 5 | Subpath export | T2.2 |
| 6 | rerank_score populated | T1.3, T2.1 |
| 7 | Backward compat (reranker optional) | T2.1 |

**Coverage: 7/7 (100%).**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation |
|---|---|---|---|
| 1 | First call downloads model (~25MB) | LOW | Lazy load; subsequent calls use cache |
| 2 | Cross-encoder is slow on large result sets | MEDIUM | Default top_n=10; truncate input to retriever's top_k |

## Unresolved Questions

(none)
