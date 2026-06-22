/**
 * SDK-facing types for `@usetheo/rag-sdk` that are NOT in the `@usetheo/rag`
 * contract package (retrieval request/result, members, api-keys, webhook
 * deliveries, list query). Request/response shapes mirror the `/v1` API.
 *
 * All `import type` from the contract is erased at build → zero runtime deps.
 */
import type { Citation } from '@usetheo/rag/contract/answer';

/**
 * Common cursor-pagination query for list endpoints.
 * MUST be a `type` (not `interface`): a type-alias object literal carries an
 * implicit index signature, making it assignable to the client's `QueryParams`
 * (`Record<string, QueryValue>`). A named interface lacks that and fails to
 * compile at every `getPage(path, query)` call site.
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type ListQuery = {
  readonly cursor?: string;
  readonly limit?: number;
};

/** Retrieval strategy (rc.32: vector / keyword / hybrid). */
export type RetrievalStrategy = 'vector' | 'keyword' | 'hybrid';

/** `POST /v1/retrievals` request body. */
export interface RetrievalParams {
  readonly query: string;
  readonly collection_id?: string;
  readonly strategy?: RetrievalStrategy;
  readonly top_k?: number;
  /** rc.34: cross-encoder reranking, opt-in. */
  readonly rerank?: boolean;
  readonly rerank_top_n?: number;
  readonly filter?: Record<string, unknown>;
}

/** One scored chunk returned by a retrieval. */
export interface ScoredChunk {
  readonly chunk_id: string;
  readonly document_id: string;
  readonly content: string;
  readonly score: number;
  readonly rerank_score?: number;
  readonly metadata?: Record<string, unknown>;
}

/** `POST /v1/retrievals` response. */
export interface RetrievalResult {
  readonly strategy: RetrievalStrategy;
  readonly chunks: readonly ScoredChunk[];
}

/** `GET /v1/documents/:id/content` response. */
export interface DocumentContent {
  readonly document_id: string;
  readonly content: string;
}

/** Citation re-exported for SDK consumers. */
export type { Citation };

/**
 * Streaming answer delta — the discriminated union emitted by `answers.stream()`
 * over SSE. Mirrors `@usetheo/rag`'s `AnswerDelta` (defined locally to keep the
 * SDK self-contained; the `event:` name equals `type`).
 */
export type AnswerDelta =
  | { readonly type: 'delta'; readonly text: string }
  | {
      readonly type: 'citations';
      readonly citations: readonly Citation[];
      readonly retrieved_chunks: readonly ScoredChunk[];
    }
  | { readonly type: 'done'; readonly id: string; readonly trace_id: string; readonly created_at: string };

/** Workspace member (`/v1/members`). */
export interface Member {
  readonly user_id: string;
  readonly role: string;
}
export interface AddMemberParams {
  readonly user_id: string;
  readonly role: string;
}
export interface UpdateMemberParams {
  readonly role: string;
}

/** API key (`/v1/api_keys`). */
export interface ApiKey {
  readonly id: string;
  readonly name: string;
  readonly created_at: string;
  readonly last_used_at?: string | null;
}
export interface CreateApiKeyParams {
  readonly name: string;
}
/** Create response — includes the plaintext secret exactly once. */
export interface CreatedApiKey extends ApiKey {
  readonly key: string;
}

/** Webhook delivery audit record (`/v1/webhook_deliveries`). */
export interface WebhookDelivery {
  readonly id: string;
  readonly endpoint_id: string;
  readonly event: string;
  readonly status: string;
  readonly created_at: string;
}
