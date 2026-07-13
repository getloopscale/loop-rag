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
import type { ScoredChunk } from '@usetheo/rag/contract/chunk';
import type { RetrievalStrategy, RetrieveParams } from '@usetheo/rag/contract/retrieval';
import type { Embedder } from '@usetheo/rag/embedders';
import {
  createGlobalRetriever,
  createGraphRetriever,
  createHybridRetriever,
  createKeywordRetriever,
  createVectorRetriever,
} from '@usetheo/rag/retrievers';
import type { Retriever, RetrieverFallbackObserver as CoreRetrieverFallbackObserver } from '@usetheo/rag/retrievers';
import type { Pool } from 'pg';

/**
 * ROADMAP-v7 M5 — the reason a `graph`/`global` retrieval fell back to vector. `retriever_empty`: the
 * graph/global retrieval returned no rows (no anchor / unextracted collection). `retriever_error`: a
 * `RetrieverError` traversal failure. Distinct from the M0 `classifier_error` fallback.
 */
export type RetrieverFallbackReason = 'retriever_empty' | 'retriever_error';

/**
 * ROADMAP-v7 M5 — per-request observer, invoked EXACTLY once when the dispatcher's `graph`/`global`
 * retrieval fell back to vector. This is the SAME shape as the core `Retriever` port's observer
 * (`(from: string, reason: string) => void`) — reused, not redefined (Rule 9), so a
 * `DispatchingRetriever` stays assignable to the core `Retriever` port under strict function-param
 * checking. The dispatcher only ever calls it with `from ∈ {'graph','global'}` + a
 * `RetrieverFallbackReason`; the wider `string` param type is what keeps the ports compatible (a
 * sink accepting a wider input is always safe). Privacy-clean (no query text). Default: unobserved.
 */
export type RetrieverFallbackObserver = CoreRetrieverFallbackObserver;

/**
 * A `Retriever` whose `retrieve` accepts the optional fallback observer (ROADMAP-v7 M5). It reuses the
 * core `Retriever.retrieve(params, onFallback?)` signature verbatim (the core port already carries the
 * optional observer arg), so this alias is a documentation seam: the API handlers depend on
 * `DispatchingRetriever` to signal "this retriever DOES surface the fallback", while any plain
 * `Retriever` remains assignable (the observer is optional).
 */
export type DispatchingRetriever = Retriever;

/** Internal: the fallback wrapper reports only the REASON; the dispatcher adds the `from` strategy. */
type FallbackReasonObserver = (reason: RetrieverFallbackReason) => void;
interface FallbackWrappedRetriever {
  retrieve(params: RetrieveParams, onReason?: FallbackReasonObserver): Promise<ScoredChunk[]>;
  dispose(): void;
}

/**
 * M22 (D1) — wrap the bounded graph/global retriever so an empty result (no graph anchor /
 * unextracted collection) OR a `RetrieverError` traversal failure falls back to vector
 * retrieval, so `strategy:'graph'`/`'global'` is always at least as useful as vector — never a 500
 * or a silent empty. Only `RetrieverError` is swallowed (matches `answer.ts`/`query.ts`
 * name-check); any other error propagates. The graph primitive stays untouched (Rule 9).
 *
 * ROADMAP-v7 M5 — when the fallback path is taken, invoke the optional `onReason` observer EXACTLY once
 * (`retriever_empty` on an empty result, `retriever_error` on a caught `RetrieverError`) so the caller can
 * meter the previously-silent fallback. Default (no observer) → byte-identical behavior.
 */
function graphWithVectorFallback(graph: Retriever, vector: Retriever): FallbackWrappedRetriever {
  return {
    async retrieve(params: RetrieveParams, onReason?: FallbackReasonObserver): Promise<ScoredChunk[]> {
      let reason: RetrieverFallbackReason;
      try {
        const out = await graph.retrieve(params);
        if (out.length > 0) return out;
        reason = 'retriever_empty';
      } catch (e) {
        if (!(e instanceof Error) || e.name !== 'RetrieverError') throw e;
        reason = 'retriever_error';
      }
      onReason?.(reason);
      // Reset the strategy to 'vector' for the fallback: `createVectorRetriever` fail-fasts with
      // `RetrieverError('strategy not implemented')` on any `strategy !== 'vector'` (vector-retriever.ts).
      // Passing the original `graph`/`global` strategy through made the fail-closed fallback throw a 422
      // whenever it actually fired (empty graph anchor / no community reports) — the eval-harness never hit
      // it (entity-rich corpora always return graph/global results); dogfood s019 caught it.
      return vector.retrieve({ ...params, strategy: 'vector' });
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
export function createDispatchingRetriever(opts: RetrieverSelectionOptions): DispatchingRetriever {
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
  // vector/keyword/hybrid never fall back (they ARE the fallback target / self-contained), so only
  // graph + global carry the M5 observer; the dispatcher adds the `from` strategy to the reason.
  const nonFallback: Record<'vector' | 'keyword' | 'hybrid', Retriever> = { vector, keyword, hybrid };

  return {
    retrieve(params: RetrieveParams, onFallback?: RetrieverFallbackObserver): Promise<ScoredChunk[]> {
      const strategy = params.strategy ?? 'vector';
      if (strategy === 'graph') {
        return graph.retrieve(params, onFallback && ((reason) => onFallback('graph', reason)));
      }
      if (strategy === 'global') {
        return global.retrieve(params, onFallback && ((reason) => onFallback('global', reason)));
      }
      return nonFallback[strategy].retrieve(params);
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
