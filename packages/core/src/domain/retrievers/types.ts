/**
 * Public retriever contract for `looprag-core/retrievers`.
 *
 * Per plan r1-4-retrievers v1.1 ADRs:
 *  - D1 (single `Retriever` interface + factory functions; mirror
 *       Loader<TIn> / Chunker<TIn> / Embedder pattern)
 *  - D2 (PRE-FILTER strategy — composer composes WHERE + ORDER BY
 *       in a single SQL pass)
 *  - D3 (cosine `<=>` only in v1; no public distance-metric configurability)
 *  - D4 (DI for `pg.Pool` + R1.3 `Embedder`; raw SQL via `pg`;
 *       `pgvector.toSql` for vector encoding)
 */


import type { ScoredChunk } from 'looprag-contract/chunk';
import type { RetrieveParams } from 'looprag-contract/retrieval';
import type { Pool } from 'pg';

import type { Embedder } from '../embedders/types.js';

/** Retriever — converts a `RetrieveParams` request into top-K
 * `ScoredChunk[]` ordered by cosine similarity (R1.4 v1 ships
 * `VectorRetriever` only; `KeywordRetriever` / `HybridRetriever` are
 * R2.1 territory and will return the SAME interface).
 *
 * v9-M2 review round (ADR 0009): the ROADMAP-v7 M5 observer parameter is GONE. Its only
 * two invocation sites were the dispatcher's `graph`/`global` -> vector fallback branches
 * (`retriever-selection.ts:150,153`), deleted in T1.1 — no retriever can transparently
 * fall back any more, so an observer for it advertised a behavior the system no longer
 * has. */
export interface Retriever {
  retrieve(params: RetrieveParams): Promise<ScoredChunk[]>;
  /** Optional cleanup hook. Idempotent. */
  dispose?(): void;
}

/** Construct-time options for `createVectorRetriever`. */
export interface VectorRetrieverOptions {
  /** node-pg connection pool (DI). Caller owns pool lifecycle. */
  pool: Pool;
  /** Query-embedding factory (R1.3 contract; DI). */
  embedder: Embedder;
  /**
   * M10 (ADR D1) — injectable clock for `recency_bias` decay. Returns epoch ms.
   * Defaults to `Date.now`. Unit/integration tests inject a fixed clock so the
   * recency ordering is deterministic (`rules/testing.md § 6`).
   */
  now?: () => number;
  /**
   * M10 (ADR D1) — recency decay knob in (0, 1); clamped. Higher ⇒ faster
   * falloff ⇒ stronger recency discrimination. Defaults to a ~7-day half-life
   * (`RECENCY_DECAY_DEFAULT`). Set at the composition root from
   * `LOOPRAG_RECENCY_DECAY`.
   */
  recencyDecay?: number;
  /** The largest scope, in passages, that is ranked whole. Default: `EXACT_SCOPE_MAX_CHUNKS`. */
  exactScopeMax?: number;
}

/** Domain error raised by retrievers for fail-fast scenarios
 * (Unbreakable Rule 8). Mirrors `LoaderError` + `ChunkerError` +
 * `EmbedderError` shape — message + cause + structured context — so
 * downstream observers can reconstruct what happened without re-running
 * the retriever.
 *
 * Raised by `createVectorRetriever` when:
 *  - `params.strategy !== 'vector'` (keyword/hybrid DEFERRED to R2.1)
 *  - `params.rerank === true` (DEFERRED to R2.2)
 *  - `params.max_chunks_per_document` is set (DEFERRED)
 *  - `params.recency_bias === true` (DEFERRED)
 *  - Query embedding dimensions do not match the schema width (R1.4 EC-3)
 *  - A returned DB row fails `ScoredChunkSchema.safeParse` (R1.4 EC-6)
 *  - The filter composer detects a depth >8 nested filter (R1.4 EC-9)
 */
export class RetrieverError extends Error {
  override readonly name = 'RetrieverError';

  constructor(
    message: string,
    public override readonly cause?: unknown,
    public readonly context?: Record<string, unknown>,
  ) {
    super(message);
  }
}
