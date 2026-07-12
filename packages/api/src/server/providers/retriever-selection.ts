/**
 * r4-api-hybrid-retrieval T1.1 — strategy-dispatching retriever (selection provider).
 *
 * Mirrors the `embedder-selection.ts` / `llm-provider-selection.ts` idiom: a pure
 * composition helper that resolves a concrete dependency for `createApp`. Here it
 * builds the three lib retrievers (`@usetheo/rag/retrievers` — already implemented +
 * tested: vector pgvector cosine, keyword Postgres FTS, hybrid RRF k=60) and returns
 * ONE `Retriever` that routes `.retrieve(params)` to the one named by `params.strategy`.
 *
 * Why a dispatcher and not handler branching (ADR D1): keeps the retrievals handler
 * dumb (it already calls `retriever.retrieve({...})`), keeps the lib untouched
 * (R2.1 is done — Unbreakable Rule 9), and preserves the existing single-`Retriever`
 * injection seam in `createApp`. Routing matters because `createVectorRetriever`
 * raises `RetrieverError` on `strategy !== 'vector'`: each lib retriever only accepts
 * its own strategy, so dispatch (not a shared retriever) is required.
 */
import type { RetrievalStrategy } from '@usetheo/rag/contract/retrieval';
import type { Embedder } from '@usetheo/rag/embedders';
import {
  createGlobalRetriever,
  createGraphRetriever,
  createHybridRetriever,
  createKeywordRetriever,
  createVectorRetriever,
} from '@usetheo/rag/retrievers';
import type { Retriever } from '@usetheo/rag/retrievers';
import type { Pool } from 'pg';

/**
 * M22 (D1) — wrap the bounded graph retriever so an empty result (no graph anchor /
 * unextracted collection) OR a `RetrieverError` traversal failure falls back to vector
 * retrieval, so `strategy:'graph'` is always at least as useful as vector — never a 500
 * or a silent empty. Only `RetrieverError` is swallowed (matches `answer.ts`/`query.ts`
 * name-check); any other error propagates. The graph primitive stays untouched (Rule 9).
 */
function graphWithVectorFallback(graph: Retriever, vector: Retriever): Retriever {
  return {
    async retrieve(params) {
      try {
        const out = await graph.retrieve(params);
        if (out.length > 0) return out;
      } catch (e) {
        if (!(e instanceof Error) || e.name !== 'RetrieverError') throw e;
      }
      return vector.retrieve(params);
    },
    dispose() {
      graph.dispose?.();
    },
  };
}

export interface RetrieverSelectionOptions {
  /** node-pg pool (DI). Caller owns lifecycle. */
  readonly pool: Pool;
  /** Query-embedding factory (DI) — used by vector + hybrid. */
  readonly embedder: Embedder;
  /**
   * Test seam: inject stub sub-retrievers per strategy, bypassing the lib
   * builders (so unit tests can prove routing without a real pool).
   */
  readonly overrides?: Partial<Record<RetrievalStrategy, Retriever>>;
}

/**
 * Build a `Retriever` that dispatches by `params.strategy` across the three lib
 * retrievers. `dispose()` forwards to each sub-retriever's optional cleanup hook;
 * it never closes the pool (the pool is caller-owned, per the createApp ADR).
 */
export function createDispatchingRetriever(opts: RetrieverSelectionOptions): Retriever {
  const { pool, embedder, overrides } = opts;
  // M10 (ADR D1, /review ARCH-M10-03) — honor THEORAG_RECENCY_DECAY at the
  // composition root so the documented env override is live (else the decay knob
  // was always the default). Invalid/absent → undefined → RECENCY_DECAY_DEFAULT.
  const envDecay = Number.parseFloat(process.env['THEORAG_RECENCY_DECAY'] ?? '');
  const recencyDecay = Number.isFinite(envDecay) ? envDecay : undefined;
  const vector =
    overrides?.vector ??
    createVectorRetriever({
      pool,
      embedder,
      ...(recencyDecay !== undefined ? { recencyDecay } : {}),
    });
  const keyword = overrides?.keyword ?? createKeywordRetriever({ pool });
  const hybrid = overrides?.hybrid ?? createHybridRetriever({ pool, embedder });
  // M22 (D1): the bounded graph retriever, wrapped to fail-closed to vector. The override
  // seam supplies the graph behavior in tests; the wrapper always adds the fallback.
  const graphBase = overrides?.graph ?? createGraphRetriever({ pool });
  const graph = graphWithVectorFallback(graphBase, vector);
  // ROADMAP-v5 M2 (D1/D2): strategy:'global' — cosine over community reports. Wrapped to
  // fail-closed to vector (an empty/failed global retrieval falls back), mirroring graph.
  const globalBase = overrides?.global ?? createGlobalRetriever({ pool, embedder });
  const global = graphWithVectorFallback(globalBase, vector);
  const byStrategy: Record<RetrievalStrategy, Retriever> = { vector, keyword, hybrid, graph, global };

  return {
    retrieve(params) {
      return byStrategy[params.strategy ?? 'vector'].retrieve(params);
    },
    dispose() {
      vector.dispose?.();
      keyword.dispose?.();
      hybrid.dispose?.();
      graphBase.dispose?.();
      globalBase.dispose?.();
    },
  };
}
