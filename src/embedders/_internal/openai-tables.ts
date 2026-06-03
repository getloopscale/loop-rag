/**
 * Static lookup tables for `createOpenAIEmbedder` per ADR D3 (Matryoshka
 * discrete dimensions) + Blueprint Q5 evidence.
 *
 * Citation: r2r `py/core/providers/embeddings/openai.py:22-31` —
 * MODEL_TO_DIMENSIONS values mirrored verbatim. cl100k_base is shared
 * across all `text-embedding-3-*` models per OpenAI docs (Blueprint Q5 EC-6).
 *
 * EC-2 absorbed: MODEL_TO_MAX_INPUT_TOKENS is declared HERE (and not in T3.2)
 * to keep all openai model-specific constants colocated. Plan v1.0 referenced
 * the constant from T3.2 truncation without declaring it in T1.3; v1.1 fixes
 * the sequencing defect.
 *
 * `text-embedding-ada-002` deliberately omitted per ADR D3 — deprecated by
 * OpenAI; new embeddings should use `text-embedding-3-*`.
 */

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
 * `cl100k_base` (verified in OpenAI docs and r2r openai.py). */
export const MODEL_TO_TOKENIZER = {
  'text-embedding-3-small': 'cl100k_base',
  'text-embedding-3-large': 'cl100k_base',
} as const satisfies Record<OpenAIEmbeddingModel, string>;

/** Maximum input tokens per model per OpenAI API contract (EC-2 absorbed).
 * `text-embedding-3-*` and `text-embedding-ada-002` all share the 8191 limit.
 * `createOpenAIEmbedder` truncates input via the injected tokenizer when the
 * encoded length exceeds this value. */
export const MODEL_TO_MAX_INPUT_TOKENS = {
  'text-embedding-3-small': 8191,
  'text-embedding-3-large': 8191,
} as const satisfies Record<OpenAIEmbeddingModel, number>;
