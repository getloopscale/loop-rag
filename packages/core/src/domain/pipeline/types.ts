/**
 * Public Pipeline contract for `looprag-core/pipeline`.
 *
 * Per plan r1-5-pipeline-orchestrator v1.1:
 *  - D1 (blueprint + plan inherited) — ONE `createAnswerPipeline(deps)`
 *    factory returns an object with bound `ingest`, `query`, `answer`
 *    methods. NO r2r-style service+workflow split.
 *  - D2 — LlmProvider is consumed via DIP (`PipelineDeps.llmProvider`)
 *    and lives in dedicated `looprag-core/llm-providers` subpath.
 *  - Mirrors R1.4 `createVectorRetriever({pool, embedder}): Retriever`
 *    factory precedent.
 */


import type { Answer, AnswerOutcome, Confidence, PreviousTurn } from 'looprag-contract/answer';
import type { ScoredChunk } from 'looprag-contract/chunk';
import type { RetrieveParams } from 'looprag-contract/retrieval';
import type { Pool } from 'pg';

import type { Chunker } from '../chunkers/types.js';
import type { Embedder } from '../embedders/types.js';
import type { Grader } from '../graders/types.js';
import type { LlmProvider } from '../llm-providers/types.js';
import type { Loader } from '../loaders/types.js';
import type { QueryRewriter } from '../query-rewriter/types.js';
import type { Reranker } from '../rerankers/types.js';
import type { Retriever } from '../retrievers/types.js';
import type { WebSearch } from '../web-search/types.js';

export const EVIDENCE_TRIALS = ['again', 'closest', 'parts', 'ordered', 'origins', 'joined', 'partial', 'results'] as const;
export type EvidenceTrial = (typeof EVIDENCE_TRIALS)[number];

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
  /** R2.2: optional reranker. When present AND QueryOptions.rerank is true,
   * runs post-retrieval reranking. When absent, reranking is skipped. */
  reranker?: Reranker;
  llmProvider: LlmProvider;
  /** The models of the two steps of an answer. Without one, the provider uses its default. */
  models?: { readonly choose?: string; readonly write?: string };
  /** Changes of the evidence that are being measured. None by default: one that does not pass goes away. */
  trials?: ReadonlySet<EvidenceTrial>;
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
 * per Unbreakable Rule 8.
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
  /** The name of the document. Its passages carry it when the text has no title. */
  name?: string;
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
   * retriever. v9-M2 (ADR 0009): the accepted set is vector | keyword | hybrid —
   * 'graph' and 'global' were removed and are now a typed 422 at the API boundary,
   * so this comment no longer advertises them. Default 'vector' preserves every
   * existing caller. Reuses the retrieve-params strategy type (no new import). */
  strategy?: RetrieveParams['strategy'];
  filter?: RetrieveParams['filter'];
  /** One collection, or several. Absent: every one of the workspace. */
  collection?: RetrieveParams['collection'];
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
}

/** Options for `pipeline.answer`. Extends QueryOptions and adds LLM-side
 * controls. */
export interface AnswerOptions extends QueryOptions {
  /** What was asked and answered before, the oldest first. The question is then searched as one that stands on its own. */
  previous_turns?: readonly PreviousTurn[];
  /** How to run the searches that the model asks for. Default: like the search of the question. */
  further_strategy?: RetrieveParams['strategy'];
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
  | { type: 'done'; id: string; trace_id: string; created_at: string; outcome: AnswerOutcome; has_sources: boolean; searched_question?: string; confidence?: Confidence };

export interface Pipeline {
  ingest(input: IngestInput): Promise<IngestResult>;
  query(question: string, opts?: QueryOptions): Promise<ScoredChunk[]>;
  answer(question: string, opts?: AnswerOptions): Promise<Answer>;
  /** R3.3: streaming answer — yields SSE-shaped deltas. */
  answerStream(question: string, opts?: AnswerOptions): AsyncIterable<AnswerDelta>;
}

/** Domain error raised by the pipeline orchestrator. Mirrors the
 * `LoaderError` / `ChunkerError` / `EmbedderError` / `RetrieverError` /
 * `LlmProviderError` shape: Unbreakable Rule 8 (typed errors). */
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
