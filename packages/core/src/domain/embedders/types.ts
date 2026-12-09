/**
 * Public embedder contract for `looprag-core/embedders`.
 *
 * Per plan r1-3-embedders v1.1 ADRs:
 *  - D1 (single `Embedder` interface + 2 MVP factory functions; local DEFERRED)
 *  - D2 (REJECT universal-proxy abstraction; native impls per provider)
 *  - D3 (Matryoshka discrete dimensions for OpenAI; defaults to largest)
 *  - D4 (eager validation at construct time; custom retry-with-jitter via
 *       the vendor SDK's own retry policy; no in-call retry layer, v9-M3 ADR D5)
 */

/** Caller-controlled options shared by `embed` and `embedBatch`. Single
 * forward-compatible field today (`signal`). R1.4 retrieval threads a
 * request-scope `AbortSignal` through this same shape. */
export interface EmbedOptions {
  /** Optional cancellation signal. When the signal aborts mid-flight, the
   * underlying vendor client throws an error with `name === 'AbortError'`,
   * which the adapters propagate UNWRAPPED and which the shared failure
   * classifier treats as terminal — so a cancellation is never retried and
   * never counts toward opening a circuit (v9-M3). The stub embedder is
   * synchronous and ignores the signal. */
  signal?: AbortSignal;
}

/** Text-to-vector embedder. Implementations are produced by `createStubEmbedder`,
 * `createOpenAIEmbedder` (R1.3 MVP) and — DEFERRED to R1.3.x follow-up plan —
 * `createLocalEmbedder` (schema dimension mismatch per Blueprint EC-7 path c).
 *
 * R1.5.x F-arch-1 fix (ADR D1): exposes `provider` and `model` as required
 * readonly fields so the R1.5 pipeline can persist real embedder identity
 * into the R0.2 `embeddings.provider` + `embeddings.model` columns (unique
 * index `(chunk_id, provider, model)`). Without these fields the pipeline
 * was forced to hardcode `'stub'/'pipeline'` literals — schema-honesty
 * defect that broke under any non-stub Embedder injection. */
export interface Embedder {
  /** Provider tag mapping 1-to-1 to the R0.2 `embeddings.provider` column.
   * Future R1.3.x `createLocalEmbedder` (EC-6 absorbed) will extend the
   * union to add `'local'`. M7 added `'cohere'`. */
  readonly provider: 'stub' | 'openai' | 'cohere';
  /** Provider-specific model identifier mapping to `embeddings.model`. For
   * the stub embedder the value is `'stub'` (no underlying model). For
   * OpenAI the value is the resolved model name (e.g. `'text-embedding-3-small'`). */
  readonly model: string;
  /** Convert a single text into a numeric vector. */
  embed(text: string, opts?: EmbedOptions): Promise<number[]>;
  /** Convert N texts into N vectors via the provider's batch API. */
  embedBatch(texts: string[], opts?: EmbedOptions): Promise<number[][]>;
  /** Optional cleanup (tokenizer WASM heap, native handles). Idempotent.
   *
   * R1.4.x T0.1 ownership contract: releases resources OWNED by the
   * embedder (default-constructed tokenizer, native handles). Resources
   * INJECTED by the caller (e.g. `opts.tokenizer` passed to
   * `createOpenAIEmbedder`) are NEVER auto-disposed — the caller owns
   * their lifecycle. This is required by the R1.5 multi-consumer pattern
   * where N embedders may share a single tiktoken instance. */
  dispose?(): void;
}

/** Per-embedding metadata. R1.5 pipeline orchestrator promotes
 * `ChunkedEmbedding` to an R0.2 `embeddings` table row by adding
 * `id`/`chunk_id`/`created_at` (the embedder cannot supply those without
 * knowledge of pipeline state). The `(provider, model, dimensions)` tuple
 * maps 1-to-1 to the schema's unique `(chunk_id, provider, model)` index. */
export interface ChunkedEmbeddingMeta {
  /** Optional source URI propagated from upstream `ChunkedFragment.meta.sourceUri`. */
  sourceUri?: string;
  /** Optional 0-based chunk index propagated from upstream `ChunkedFragment.meta.chunkIndex`. */
  chunkIndex?: number;
  /** Provider tag — kept narrow at the type level so downstream consumers
   * (R1.5 pipeline, R0.2 schema write) get exhaustiveness checks. M7 added `'cohere'`. */
  provider: 'stub' | 'openai' | 'cohere';
  /** Provider-specific model identifier (e.g., `text-embedding-3-small`). */
  model: string;
  /** Vector dimensionality. Mirrors R0.2 `embeddings.dimensions integer NOT NULL`. */
  dimensions: number;
}

/** Intermediate embedder output, paired with upstream `ChunkedFragment.text`.
 * R1.5 pipeline orchestrator zips `ChunkedFragment` + `ChunkedEmbedding` into
 * a persisted `embeddings` row. */
export interface ChunkedEmbedding {
  vector: number[];
  meta: ChunkedEmbeddingMeta;
}

/** Domain error raised by embedders for fail-fast scenarios (Inquebrável Rule 8).
 *
 * Mirrors `LoaderError` + `ChunkerError` shape — message + cause + structured
 * context — so downstream observers can reconstruct what happened without
 * re-running the embedder. Construct-time validations (env var presence, model
 * whitelist, dimension whitelist) and runtime failures (tokenizer dispose,
 * truncation tokenizer error) all throw this class per ADR D4. */
export class EmbedderError extends Error {
  override readonly name = 'EmbedderError';

  constructor(
    message: string,
    public override readonly cause?: unknown,
    public readonly context?: Record<string, unknown>,
  ) {
    super(message);
  }
}
