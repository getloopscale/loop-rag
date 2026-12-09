/**
 * Public barrel for `looprag-core/embedders`.
 *
 * Per plan r1-3-embedders v1.1 T4.1. Ships R1.3 MVP: stub embedder
 * (deterministic, no external dep) + OpenAI embedder (direct openai-node
 * client, no proxy wrapper). `createLocalEmbedder` is DEFERRED to the
 * R1.3.x follow-up plan per Blueprint EC-7 path (c).
 */

// Core contract
export type {
  Embedder,
  EmbedOptions,
  ChunkedEmbedding,
  ChunkedEmbeddingMeta,
} from './types.js';
export { EmbedderError } from './types.js';

// Stub provider (CI / tests / R1.4 retrieval gate)
export type { StubEmbedderOptions } from './stub-embedder.js';
export { STUB_DIM, createStubEmbedder, stubEmbed } from './stub-embedder.js';

// OpenAI provider (production)
export type {
  OpenAIClientOptions,
  OpenAIEmbedClient,
  OpenAIEmbedderOptions,
} from './openai-embedder.js';
export { createOpenAIEmbedder } from './openai-embedder.js';

// Cohere provider (production) — M7 multi-provider
export type { CohereEmbedderOptions, CohereEmbedClient } from './cohere-embedder.js';
export { createCohereEmbedder } from './cohere-embedder.js';

// Advanced — surface model-specific constants for consumers that need
// to validate dimensions or pick a model at runtime without hitting the
// _internal path.
export type { OpenAIEmbeddingModel } from './openai-tables.js';
export {
  MODEL_TO_DIMENSIONS,
  MODEL_TO_TOKENIZER,
  MODEL_TO_MAX_INPUT_TOKENS,
} from './openai-tables.js';

// ADR 0007 — a caller of this subpath must be able to `instanceof` the typed
// failure this subpath can throw, without reaching into `_internal/`.
export { OptionalDependencyMissingError } from '../_internal/load-optional-module.js';
