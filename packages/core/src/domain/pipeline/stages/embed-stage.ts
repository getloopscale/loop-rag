/**
 * `embedStage` — third stage of the per-stage closures.
 *
 * Calls `deps.tokenBucket.consume(deps.embedKey, 1)` BEFORE
 * `deps.embedder.embedBatch(texts, {signal})` (Q3 — 1 RPM tick per
 * OpenAI HTTP call). Propagates the optional `AbortSignal` through to
 * the embedder so the worker's per-job AbortController (T3.2) can
 * cancel in-flight OpenAI batches when the document transitions to
 * `status='deleting'` (F-dom-8 absorbed; ADR D3).
 *
 * EC-6 (negative parity) absorbed: throws when `vectors.length` does
 * NOT equal `fragments.length`. Without this, a truncated OpenAI
 * response would silently corrupt downstream `storeStage` pairing
 * (chunks would be inserted but only some would get embeddings, OR
 * embeddings would land on the wrong chunk IDs).
 *
 * Per plan r4-api-worker-pipeline-wiring v1.1 ADR D1 + Q3.
 *
 * @see EmbeddedDoc envelope at `./types.ts`
 */

import type { Embedder } from '../../embedders/types.js';

import type { ChunkedDoc, EmbeddedDoc, TokenBucket } from './types.js';

export interface EmbedStageDeps {
  readonly embedder: Embedder;
  /** Q3 — bucket consumed inside embedStage, BEFORE embedBatch. Optional
   * for back-compat (tests inject undefined; production always wires). */
  readonly tokenBucket?: TokenBucket;
  /** Required when tokenBucket is set (provider:model key for the
   * per-tier bucket). */
  readonly embedKey?: string;
}

export interface EmbedStageOptions {
  /** Forwarded to `embedder.embedBatch(texts, {signal})` — Embedder
   * interface already declares `EmbedOptions.signal` (R1.3). */
  readonly signal?: AbortSignal;
}

export async function embedStage(
  deps: EmbedStageDeps,
  chunked: ChunkedDoc,
  opts?: EmbedStageOptions,
): Promise<EmbeddedDoc> {
  if (deps.tokenBucket !== undefined && deps.embedKey !== undefined) {
    await deps.tokenBucket.consume(deps.embedKey, 1);
  }

  const texts = chunked.fragments.map((f) => f.text);
  const vectors =
    opts?.signal !== undefined
      ? await deps.embedder.embedBatch(texts, { signal: opts.signal })
      : await deps.embedder.embedBatch(texts);

  if (vectors.length !== chunked.fragments.length) {
    throw new Error(
      `embedStage parity invariant violated: vectors.length=${vectors.length} fragments.length=${chunked.fragments.length}`,
    );
  }

  return {
    fragments: chunked.fragments,
    vectors,
    provider: deps.embedder.provider,
    model: deps.embedder.model,
  };
}
