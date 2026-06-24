/**
 * Public barrel for `looprag/caches`.
 *
 * Per plan cache-layer (M9) T1.1–T5.1. Ships: the `Cache` port + `CacheError`
 * (DIP seam), the in-memory + no-op backends, the transparent caching
 * embedder decorator, the answer/retrieval cache key helpers, and the opt-in
 * semantic-cache helpers. The Postgres-backed backend + the selection helper
 * live in the API composition layer (infrastructure), not here.
 */

// Core contract (T1.1)
export type { Cache, Clock } from './types.js';
export { CacheError } from './types.js';

// Backends (T1.2 in-memory default + T1.3 no-op for LOOPKNOWLEDGE_CACHE=off)
export type { MemoryCacheOptions } from './memory-cache.js';
export { createMemoryCache } from './memory-cache.js';
export { createNoopCache } from './noop-cache.js';

// Embedding cache — transparent Embedder decorator (T2.1)
export { createCachingEmbedder } from './caching-embedder.js';

// Answer / retrieval cache key helpers (T4.1)
export type { AnswerCacheKeyInput, RetrievalCacheKeyInput } from './answer-cache.js';
export {
  answerCacheKey,
  retrievalCacheKey,
  normalizeQuery,
  stableStringify,
} from './answer-cache.js';

// Opt-in semantic cache — OFF by default; gated by the M2 faithfulness test (T5.1)
export type { SemanticEntry } from './semantic-cache.js';
export {
  cosineSimilarity,
  semanticLookup,
  semanticStore,
  semanticNamespace,
} from './semantic-cache.js';
