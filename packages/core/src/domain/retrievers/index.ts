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
export type { Retriever, RetrieverFallbackObserver, VectorRetrieverOptions } from './types.js';
export { RetrieverError } from './types.js';

// Vector provider (production)
export { createVectorRetriever, EMBEDDINGS_DIM } from './vector-retriever.js';

// R2.1: Keyword (FTS) + Hybrid (RRF) retrievers
export { createKeywordRetriever } from './keyword-retriever.js';
export type { KeywordRetrieverOptions } from './keyword-retriever.js';
export { createHybridRetriever } from './hybrid-retriever.js';
export { createGraphRetriever, queryAnchors, type GraphRetrieverOptions } from './graph-retriever.js';
export { createGlobalRetriever, type GlobalRetrieverOptions } from './global-retriever.js';
export type { HybridRetrieverOptions } from './hybrid-retriever.js';

// Advanced — surface the SQL filter composer + ParamBuilder for consumers
// that need to emit WHERE fragments and thread placeholder numbering
// alongside their own SQL composition. R1.4.x.1 T2.1 (ADR D1 BREAKING):
// composeFilter signature changed to `(filter, builder)`; see file JSDoc.
export type { ComposedFilter } from './filter-composer.js';
export {
  composeFilter,
  FILTER_DEPTH_CAP,
  SUPPORTED_OPERATORS,
} from './filter-composer.js';
export { ParamBuilder } from './_internal/param-builder.js';
