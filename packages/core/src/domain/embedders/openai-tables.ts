/**
 * Static lookup tables for `createOpenAIEmbedder` per ADR D3 (Matryoshka
 * discrete dimensions) + Blueprint Q5 evidence.
 *
 * R1.4 T0.3 (R1.3 review F-arch-6 + F-wire-1): file promoted from
 * `_internal/` to the public layer. These constants are part of the
 * `looprag-core/embedders` advanced surface — consumers may validate
 * dimensions or pick a model at runtime without reaching into _internal/.
 *
 * R1.4 EC-7 (SHOULD TEST absorbed): `MODEL_TO_TOKENIZER` satisfies clause
 * is refined to `Record<OpenAIEmbeddingModel, TiktokenEncoding>` so the
 * value narrows to the tiktoken-named encoding literal union at the type
 * level. Consumed by `createOpenAIEmbedder` to pick the encoding without
 * a cast or hardcoded `'cl100k_base'` literal.
 *
 * Citation: r2r `py/core/providers/embeddings/openai.py:22-31` —
 * MODEL_TO_DIMENSIONS values mirrored verbatim. cl100k_base is shared
 * across all `text-embedding-3-*` models per OpenAI docs (Blueprint Q5 EC-6).
 *
 * `text-embedding-ada-002` deliberately omitted per ADR D3 — deprecated by
 * OpenAI; new embeddings should use `text-embedding-3-*`.
 */

import type { TiktokenEncoding } from 'tiktoken';

/** OpenAI embedding model identifiers supported by `createOpenAIEmbedder`. */
export type OpenAIEmbeddingModel =
  | 'text-embedding-3-small'
  | 'text-embedding-3-large';

/** Matryoshka discrete dimensions per model. Caller MUST pick from this list;
 * `createOpenAIEmbedder` rejects any other value at construct time. Defaults
 * to the largest (last) value per ADR D3. */
export const MODEL_TO_DIMENSIONS = {
  'text-embedding-3-small': [512, 1536],
  'text-embedding-3-large': [256, 1024, 3072],
} as const satisfies Record<OpenAIEmbeddingModel, readonly number[]>;

/** Tokenizer encoding for each model. All `text-embedding-3-*` models share
 * `cl100k_base` (verified in OpenAI docs and r2r openai.py). R1.4 EC-7:
 * satisfies clause refined to `TiktokenEncoding` so the value is a
 * narrowed literal of tiktoken's named-encoding union (no cast needed at
 * the call site). */
export const MODEL_TO_TOKENIZER = {
  'text-embedding-3-small': 'cl100k_base',
  'text-embedding-3-large': 'cl100k_base',
} as const satisfies Record<OpenAIEmbeddingModel, TiktokenEncoding>;

/** Maximum input tokens per model per OpenAI API contract.
 * `text-embedding-3-*` and `text-embedding-ada-002` all share the 8191 limit.
 * `createOpenAIEmbedder` truncates input via the injected tokenizer when the
 * encoded length exceeds this value. */
export const MODEL_TO_MAX_INPUT_TOKENS = {
  'text-embedding-3-small': 8191,
  'text-embedding-3-large': 8191,
} as const satisfies Record<OpenAIEmbeddingModel, number>;

/** What one request to `/v1/embeddings` may carry, for every model. Above either limit the answer is 400. */
export const MAX_INPUTS_PER_REQUEST = 2048;
export const MAX_TOKENS_PER_REQUEST = 300_000;
