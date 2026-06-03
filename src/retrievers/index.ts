/**
 * Public barrel for `@usetheo/rag/retrievers`.
 *
 * Per plan r1-4-retrievers v1.1 T3.1. Ships R1.4 MVP: vector retriever
 * (cosine `<=>` over R0.2 HNSW + PRE-FILTER metadata via the Mongo →
 * SQL composer). `createKeywordRetriever` + `createHybridRetriever`
 * (R2.1) will return the SAME `Retriever` interface — substitutable
 * downstream without R1.5 pipeline orchestrator changes.
 */

// Core contract
export type { Retriever, VectorRetrieverOptions } from './types.js';
export { RetrieverError } from './types.js';

// Vector provider (production)
export { createVectorRetriever, EMBEDDINGS_DIM } from './vector-retriever.js';

// Advanced — surface the SQL filter composer for consumers that need to
// emit WHERE fragments without bringing in the whole retriever.
export type { ComposedFilter } from './_internal/filter-composer.js';
export {
  composeFilter,
  FILTER_DEPTH_CAP,
} from './_internal/filter-composer.js';
