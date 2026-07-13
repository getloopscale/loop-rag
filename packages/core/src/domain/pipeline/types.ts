/**
 * Public Pipeline contract for `@usetheo/rag/pipeline`.
 *
 * Per plan r1-5-pipeline-orchestrator v1.1:
 *  - D1 (blueprint + plan inherited) — ONE `createAnswerPipeline(deps)`
 *    factory returns an object with bound `ingest`, `query`, `answer`
 *    methods. NO r2r-style service+workflow split.
 *  - D2 — LlmProvider is consumed via DIP (`PipelineDeps.llmProvider`)
 *    and lives in dedicated `@usetheo/rag/llm-providers` subpath.
 *  - Mirrors R1.4 `createVectorRetriever({pool, embedder}): Retriever`
 *    factory precedent.
 */

import type { Pool } from 'pg';

import type { Answer, Confidence } from '../../contract/answer/answer.js';
import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';
import type { RetrieveParams } from '../../contract/retrieval/retrieve-params.js';
import type { Chunker } from '../chunkers/types.js';
import type { Embedder } from '../embedders/types.js';
import type { GraphExtractor } from '../extraction/index.js';
import type { Grader } from '../graders/types.js';
import type { GraphStore } from '../graph-store/index.js';
import type { LlmProvider } from '../llm-providers/types.js';
import type { Loader } from '../loaders/types.js';
import type { QueryRewriter } from '../query-rewriter/types.js';
import type { Reranker } from '../rerankers/types.js';
import type { Retriever, RetrieverFallbackObserver } from '../retrievers/types.js';
import type { WebSearch } from '../web-search/types.js';

/** Dependencies injected by the consumer. Pool + 4 R1.x impls + LlmProvider.
 *
 * R1.5.x F-arch-11 (ADR D3): `loader: Loader<unknown>` + `chunker:
 * Chunker<unknown>` are intentionally type-erased at the pipeline boundary.
 * The CONCRETE loader validates `IngestInput.source` shape at runtime per
 * R1.1 ADR D1; threading a TIn generic through `PipelineDeps<TIn>` would
 * leak per-consumer type variance into the factory signature without
 * runtime benefit (Rule 11 YAGNI). */
export interface PipelineDeps {
  pool: Pool;
  loader: Loader<unknown>;
  chunker: Chunker<unknown>;
  embedder: Embedder;
  retriever: Retriever;
  /** ROADMAP.md M19 (GraphRAG Stage 1): cheap graph extractor. When present AND
   * `graphExtraction` is true, ingest extracts entities/edges into the graph store
   * after chunks are committed (best-effort — a failure never aborts ingest). */
  extractor?: GraphExtractor;
  /** M19: the pgvector graph store the extractor upserts into. Paired with `extractor`. */
  graphStore?: GraphStore;
  /** M19: flag gating graph extraction. Off by default → ingest byte-identical to today. */
  graphExtraction?: boolean;
  /** R2.2: optional reranker. When present AND QueryOptions.rerank is true,
   * runs post-retrieval reranking. When absent, reranking is skipped. */
  reranker?: Reranker;
  llmProvider: LlmProvider;
  /** M0 self-rag-self-check: optional groundedness grader. When present AND
   * AnswerOptions.self_check is true, answer()/answerStream() grade groundedness
   * and populate Answer.confidence. When absent, self_check is a no-op.
   * M1 crag-corrective also uses it for the relevance gate. */
  grader?: Grader;
  /** M1 crag-corrective: optional query rewriter. When present (with a grader) AND
   * AnswerOptions.corrective is true, an irrelevant retrieval triggers one
   * rewrite + re-retrieve. When absent, corrective is a no-op. */
  rewriter?: QueryRewriter;
  /** M3 crag-web-fallback: optional web search. When present AND
   * AnswerOptions.corrective_web_fallback is true, a genuine corpus-miss (the
   * corrective rewrite + re-retrieve returns zero chunks) falls back to a web
   * search. When absent, the web fallback is a no-op (fail-closed to corpus). */
  webSearch?: WebSearch;
}

/** Input shape for `pipeline.ingest`. Source can be raw bytes, a path, or
 * a streaming buffer source — concrete loader handles the variants.
 *
 * R1.5.x F-arch-2 fix (ADR D2): `collection_id` is REQUIRED. The previous
 * baseline used `'col_default'` sentinel which (a) does not conform to
 * R0.1 IdSchema('col') shape (cuid2 body required) and (b) would FK-fail
 * in production without a pre-seeded row. Fail-fast at the type system
 * per Inquebrável Rule 8.
 *
 * **r4-api-worker-pipeline-wiring v1.1 Q7 + ADR D4 (CONTROLLED BREAKING)**:
 * `doc_id` is REQUIRED. Lib stages no longer `INSERT documents` —
 * document row creation is 100% owned by the api handler (which
 * pre-INSERTs at POST /raw time per R4.1.3). Non-api consumers must
 * pre-INSERT the documents row before calling `ingest()`. EC-4 absorbed:
 * runtime guard rejects whitespace-only strings via `trim().length === 0`. */
export interface IngestInput {
  source: string | Buffer | AsyncIterable<Buffer>;
  sourceUri?: string;
  doc_id: string;
  collection_id: string;
  metadata?: Record<string, unknown>;
}

/** Result shape returned by `pipeline.ingest`. */
export interface IngestResult {
  doc_id: string;
  chunk_count: number;
  embedding_dim: number;
}

/** Options for `pipeline.query`. */
export interface QueryOptions {
  /** Default 5. */
  top_k?: number;
  /** M23: retrieval algorithm selector threaded to the injected dispatching
   * retriever (vector/keyword/hybrid/graph). Default 'vector' preserves every
   * existing caller. Reuses the retrieve-params strategy type (no new import). */
  strategy?: RetrieveParams['strategy'];
  filter?: RetrieveParams['filter'];
  collection?: string;
  /** issue #61 — tenant isolation 2nd layer; threaded to the retriever's chunk SELECT.
   * Set by the API layer from the resolved Principal (never the client body). */
  workspaceId?: string;
  /** R2.2: when true AND deps.reranker is present, rerank results. Default false. */
  rerank?: boolean;
  /** R2.2: max results to return after reranking. Defaults to top_k. */
  rerank_top_n?: number;
  /** M10: bias scores toward recently-ingested chunks (threaded to the retriever). */
  recency_bias?: boolean;
  /** M10: cap chunks per document (threaded to the retriever). */
  max_chunks_per_document?: number;
  /**
   * ROADMAP-v7 M5 — optional per-request observer forwarded to the retriever's `retrieve`
   * so a transparent `graph`/`global` → vector fallback is visible to the pipeline caller
   * (the `/v1/answers` + stream handlers meter it). Threaded through `correctiveRetrieve`
   * → `queryImpl` so both the direct AND the corrective re-retrieve paths are covered.
   * Default (absent) → byte-identical behavior. Privacy-clean (no query text).
   */
  onRetrieverFallback?: RetrieverFallbackObserver;
}

/** Options for `pipeline.answer`. Extends QueryOptions and adds LLM-side
 * controls. */
export interface AnswerOptions extends QueryOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /** M0 self-rag-self-check (EC-2: answer-level, NOT QueryOptions): when true
   * AND deps.grader is present, grade answer groundedness and populate
   * Answer.confidence; the sync path regenerates once when ungrounded. Default
   * false → existing callers unchanged. */
  self_check?: boolean;
  /** M1 crag-corrective: when true AND deps.grader + deps.rewriter are present,
   * grade retrieval relevance before generation and, if not relevant, rewrite the
   * query + re-retrieve once. Default false → existing callers unchanged. */
  corrective?: boolean;
  /** M3 crag-web-fallback: when true AND `corrective` is true AND deps.webSearch
   * is present, a genuine corpus-miss (rewrite + re-retrieve → zero chunks) falls
   * back to a web search. Requires `corrective: true` — it is the corpus-miss
   * branch of the corrective flow; a no-op otherwise. Default false. */
  corrective_web_fallback?: boolean;
}

/** R3.3: SSE delta event emitted by answerStream(). */
export type AnswerDelta =
  | { type: 'delta'; text: string }
  | { type: 'citations'; citations: Answer['citations']; retrieved_chunks: ScoredChunk[] }
  | { type: 'done'; id: string; trace_id: string; created_at: string; confidence?: Confidence };

export interface Pipeline {
  ingest(input: IngestInput): Promise<IngestResult>;
  query(question: string, opts?: QueryOptions): Promise<ScoredChunk[]>;
  answer(question: string, opts?: AnswerOptions): Promise<Answer>;
  /** R3.3: streaming answer — yields SSE-shaped deltas. */
  answerStream(question: string, opts?: AnswerOptions): AsyncIterable<AnswerDelta>;
}

/** Domain error raised by the pipeline orchestrator. Mirrors the
 * `LoaderError` / `ChunkerError` / `EmbedderError` / `RetrieverError` /
 * `LlmProviderError` shape — Inquebrável Rule 8 (typed errors). */
export class PipelineError extends Error {
  override readonly name = 'PipelineError';

  constructor(
    message: string,
    public override readonly cause?: unknown,
    public readonly context?: Record<string, unknown>,
  ) {
    super(message);
  }
}
