/**
 * Public retriever contract for `looprag/retrievers`.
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

import type { Pool } from 'pg';

import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';
import type { RetrieveParams } from '../../contract/retrieval/retrieve-params.js';
import type { Embedder } from '../embedders/types.js';

/**
 * ROADMAP-v7 M5 — optional per-request observer invoked EXACTLY once when a retriever
 * transparently falls back to another retriever (e.g. the API dispatcher's
 * `graph`/`global` → vector fallback). `from` names the strategy that fell back and
 * `reason` says why — both are generic strings so core stays agnostic (no graph/global
 * or reason-enum semantics leak into the domain). Privacy-clean (never the query text).
 * Default (unobserved) → byte-identical behavior for every existing caller.
 */
export type RetrieverFallbackObserver = (from: string, reason: string) => void;

/** Retriever — converts a `RetrieveParams` request into top-K
 * `ScoredChunk[]` ordered by cosine similarity (R1.4 v1 ships
 * `VectorRetriever` only; `KeywordRetriever` / `HybridRetriever` are
 * R2.1 territory and will return the SAME interface).
 *
 * ROADMAP-v7 M5 — `retrieve` accepts an OPTIONAL 2nd `onFallback` observer. It is
 * optional so every existing 1-arg impl stays valid AND assignable to this port
 * (a function ignoring the extra arg satisfies the wider signature — TS param
 * bivariance); a retriever that never falls back simply ignores it. The public
 * contract is backward-compatible. */
export interface Retriever {
  retrieve(params: RetrieveParams, onFallback?: RetrieverFallbackObserver): Promise<ScoredChunk[]>;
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
   * `LOOPKNOWLEDGE_RECENCY_DECAY`.
   */
  recencyDecay?: number;
}

/** Domain error raised by retrievers for fail-fast scenarios
 * (Inquebrável Rule 8). Mirrors `LoaderError` + `ChunkerError` +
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
