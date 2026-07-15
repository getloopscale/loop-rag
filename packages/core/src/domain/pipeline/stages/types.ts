/**
 * Shared envelopes that flow between the 4 per-stage closures
 * (`parseStage` → `chunkStage` → `embedStage` → `storeStage`).
 *
 * Per plan r4-api-worker-pipeline-wiring ADR D1 + D7: each stage is a
 * separately-callable pure function; `ingest.ts` is a thin orchestrator
 * over them. `createAnswerPipeline().ingest()` keeps its public surface
 * (R1.5 backward compat per Q5); only the internal composition changes.
 */

import type { ChunkedFragment } from '../../chunkers/types.js';
import type { LoadedChunk } from '../../loaders/types.js';

/**
 * Output of `parseStage`. Holds the AsyncIterable loader output PLUS the
 * resolved source URI so that downstream stages can preserve provenance.
 *
 * `loaded` is INTENTIONALLY NOT materialized here — we let `chunkStage`
 * consume it so backpressure semantics from R1.1 loaders flow naturally.
 */
export interface ParsedDoc {
  loaded: AsyncIterable<LoadedChunk>;
  sourceUri: string;
}

/**
 * Output of `chunkStage`. Fragments are materialized into a sized array
 * because the downstream `embedStage` calls `embedder.embedBatch(texts[])`
 * which needs a finite, indexable input.
 */
export interface ChunkedDoc {
  fragments: ChunkedFragment[];
  sourceUri: string;
}

/**
 * Output of `embedStage`. Pairs every fragment with its vector and records
 * the embedder identity (provider + model) so `storeStage` can persist
 * the embedder-identity columns honestly (R1.5.x F-arch-1 absorbed).
 */
export interface EmbeddedDoc {
  fragments: ChunkedFragment[];
  vectors: number[][];
  provider: string;
  model: string;
}

/**
 * Output of `storeStage`. EC-3 absorbed: `aborted=true` is the sentinel
 * the orchestrator reads to skip the final `status='ready'` transition
 * when storeStage caught a 23503 FK violation from a concurrent DELETE.
 */
export interface StoreResult {
  chunk_count: number;
  embedding_dim: number;
  aborted?: boolean;
}

/**
 * Output of `extractStage` (ROADMAP.md M19 — GraphRAG Stage 1). Counts are upsert
 * operations, not distinct rows — the observable signal that extraction ran.
 */
export interface ExtractResult {
  entity_count: number;
  edge_count: number;
  /** ROADMAP-v6 M1 (LLM cache path) — chunks extracted via a new LLM call. */
  generated?: number;
  /** ROADMAP-v6 M1 — chunks served from the extraction cache (zero LLM). */
  reused?: number;
  /** ROADMAP-v6 M1 — cumulative extraction tokens this run. */
  tokensUsed?: number;
  /** ROADMAP-v6 M1 — true when the per-run token ceiling halted extraction (fail-closed). */
  halted?: boolean;
  /**
   * ROADMAP-v8 M4 — the extraction sha-cache hit-rate this run: `reused / (generated + reused)`.
   * `undefined` when no chunks were processed (generated + reused === 0) — never NaN.
   */
  cache_hit_rate?: number;
}

/**
 * Minimal `TokenBucket` interface consumed by `embedStage` (Q3). Lib MUST
 * NOT import from api (DIP — `architecture.md § 2`); declaring the role
 * shape here is the canonical resolution. The api package's
 * `packages/api/src/server/lib/token-bucket.ts` structurally satisfies
 * this shape — duck-typed assignment at the composition root.
 *
 * `consume(key, n)` blocks until N tokens are available for the given key
 * and then deducts them. Used by `embedStage` to throttle OpenAI HTTP
 * calls at 1 RPM tick per `embedder.embedBatch()` invocation (the unit
 * that matches OpenAI tier-1 ceilings).
 */
export interface TokenBucket {
  consume(key: string, n: number): Promise<void>;
}
