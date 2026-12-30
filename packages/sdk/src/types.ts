/**
 * SDK-facing types for `looprag`. Shapes mirror the LIVE `packages/api`
 * HTTP handlers (NOT the core library/pipeline contracts — those differ from the
 * wire format). Core contract types that DO match the wire are re-exported via
 * `import type` (erased at build → zero runtime deps).
 *
 * Reconciled against the handlers during /review (api-design findings B1/B2/H1-H4/M1).
 */
import type { Citation, PreviousTurn } from 'looprag-contract/answer';
import type { ScoredChunk } from 'looprag-contract/chunk';
import type { DocumentStatus, VerificationState } from 'looprag-contract/document';
import type { RetrievalResponse } from 'looprag-contract/retrieval';

/**
 * Common pagination query for list endpoints.
 * MUST be a `type` (not `interface`): a type-alias object literal carries an
 * implicit index signature, making it assignable to the client's `QueryParams`.
 * `cursor` is the `next_cursor` of the page before. `offset` only counts without it, and only
 * documents and collections have it.
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type ListQuery = {
  readonly limit?: number;
  readonly cursor?: string;
  readonly offset?: number;
};

/** `kind` is a page of the wiki or anything else. `updated_since` is an ISO time. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type ListDocumentsQuery = ListQuery & {
  readonly collection_id?: string;
  readonly kind?: 'page' | 'file';
  readonly status?: DocumentStatus;
  readonly updated_since?: string;
  readonly owner_id?: string;
  readonly verification?: VerificationState;
};

/** Retrieval strategy. v9-M2 (ADR 0009) removed 'graph' and 'global'. */
export type RetrievalStrategy = 'vector' | 'keyword' | 'hybrid';

/** `POST /v1/retrievals` request body (handler `RetrievalRequestSchema`, strict). */
export interface RetrievalParams {
  readonly query: string;
  /** Required by the API (`collection_id`, min length 1). */
  readonly collection_id: string;
  readonly strategy?: RetrievalStrategy;
  readonly top_k?: number;
  /** rc.34: cross-encoder reranking, opt-in. */
  readonly rerank?: boolean;
  readonly rerank_top_n?: number;
  readonly filter?: Record<string, unknown>;
  /** M10: bias scores toward recently-ingested chunks (opt-in). */
  readonly recency_bias?: boolean;
  /** M10: cap how many chunks any single document contributes (1..50). */
  readonly max_chunks_per_document?: number;
}

/** `POST /v1/answers` and `/v1/answers/stream` request body (handler `AnswerRequestSchema`, strict). */
export interface AnswerParams {
  readonly question: string;
  /** The collection to search. Without it and without `collection_ids`, every one of the workspace. */
  readonly collection_id?: string;
  /** Several collections, up to 100. Not together with `collection_id`. */
  readonly collection_ids?: readonly string[];
  /** The conversation so far, the oldest first. The answer says in `searched_question` what was searched. */
  readonly previous_turns?: readonly PreviousTurn[];
  /** Retriever selection on the ask path (vector/keyword/hybrid). Default vector. */
  readonly strategy?: RetrievalStrategy;
  readonly top_k?: number;
  readonly rerank?: boolean;
  readonly rerank_top_n?: number;
  /** M0 self-rag-self-check: opt-in groundedness self-check; populates
   * `Answer.confidence` (sync) / the `done` delta's `confidence` (stream). */
  readonly self_check?: boolean;
  /** M1 crag-corrective: opt-in corrective retrieval (relevance-gate + query
   * rewrite + one re-retrieve when the retrieval is judged irrelevant). */
  readonly corrective?: boolean;
  /** M10: bias retrieval toward recently-ingested chunks (opt-in). */
  readonly recency_bias?: boolean;
  /** M10: cap how many chunks any single document contributes (1..50). */
  readonly max_chunks_per_document?: number;
}

/** `POST /v1/retrievals` response — `{ trace_id, results }` (reused from core). */
export type { RetrievalResponse, ScoredChunk };

/** `GET /v1/documents/:id/content` response — `{ content }` only. */
/** The file a document was uploaded as. */
export interface DocumentOriginal {
  /** Downloads the file without a key, until `expires_at`. */
  url: string;
  expires_at: string;
  name: string;
  mime: string;
  size_bytes: number;
  sha256: string;
}
export interface ReprocessParams {
  /** The mode of the last time when absent. */
  ingest_mode?: 'fast' | 'hi_res';
}
export interface DocumentContent {
  readonly content: string;
}

/** `GET /v1/documents/:id/summary` response — LLM summary + id. */
export interface DocumentSummary {
  readonly summary: string;
  readonly document_id: string;
}

/** Citation re-exported for SDK consumers. */
export type { Citation };

/**
 * Streaming answer delta — the discriminated union emitted by `answers.stream()`
 * over SSE. Mirrors `looprag`'s `AnswerDelta` (defined locally to keep the
 * SDK self-contained; the `event:` name equals `type`).
 */
export type AnswerDelta =
  | { readonly type: 'delta'; readonly text: string }
  | {
      readonly type: 'citations';
      readonly citations: readonly Citation[];
      readonly retrieved_chunks: readonly ScoredChunk[];
    }
  | {
      readonly type: 'done';
      readonly id: string;
      readonly trace_id: string;
      readonly created_at: string;
      /** `no_evidence`: the documents have no answer. Absent when the server is older than this field. */
      readonly outcome?: 'answered' | 'no_evidence';
      /** Whether the answer cites at least one passage. Absent when the server is older than this field. */
      readonly has_sources?: boolean;
      /** The question that was searched, when the request had `previous_turns`. */
      readonly searched_question?: string;
      /** The collections that were searched. */
      readonly collection_ids?: readonly string[];
      /** M0 self-rag-self-check: present when the request set `self_check: true`. */
      readonly confidence?: 'high' | 'medium' | 'low';
    };

/** Workspace member (`/v1/members`) — `{ user_id, email, role }`. */
export interface Member {
  readonly user_id: string;
  readonly email: string;
  readonly role: string;
}
/** `POST /v1/members` body — `{ email, role }` (NOT user_id). */
export interface AddMemberParams {
  readonly email: string;
  readonly role: string;
}
export interface UpdateMemberParams {
  readonly role: string;
}

/** API key public view (`/v1/api_keys` list item) — never includes the secret. */
export interface ApiKey {
  readonly id: string;
  readonly name: string;
  readonly user_id: string | null;
  readonly created_at: string;
  readonly last_used_at: string | null;
  readonly revoked_at: string | null;
}
export interface CreateApiKeyParams {
  readonly name: string;
}
/** `POST /v1/api_keys` response — nested `{ key, raw_key }`; `raw_key` is the
 * plaintext secret shown EXACTLY ONCE (never retrievable again). */
export interface CreatedApiKey {
  readonly key: ApiKey;
  readonly raw_key: string;
}

/** Webhook delivery audit record (`/v1/webhook_deliveries`). */
export interface WebhookDelivery {
  readonly id: string;
  readonly endpoint_id: string;
  readonly event: string;
  readonly status: string;
  readonly created_at: string;
}

/** M5 analytics — GET /v1/analytics query + response. */
export interface AnalyticsQuery {
  /** ISO-8601 window start. Defaults server-side to now − 7 days. */
  readonly since?: string;
}
export interface AnalyticsSummary {
  readonly window: { readonly since: string };
  readonly totals: {
    readonly retrievals: number;
    readonly answers: number;
    readonly empty_retrieval_rate: number;
  };
  readonly latency: { readonly p50_ms: number; readonly p95_ms: number };
  readonly confidence: { readonly high: number; readonly medium: number; readonly low: number };
}

/** Who saved a version of a wiki page. */
export interface PageAuthor {
  readonly kind: 'user' | 'api_key' | 'agent';
  readonly id: string;
}
/** One version in the history of a wiki page. */
export interface PageVersionSummary {
  readonly version: number;
  readonly name: string;
  /** `null` for a version saved before the history existed. */
  readonly author: PageAuthor | null;
  /** Why the server wrote it: a page it links to has a new name. Then `author` gave that name. */
  readonly reason?: { readonly kind: 'page_renamed'; readonly page_id: string; readonly from: string; readonly to: string } | null;
  readonly created_at: string;
}
export interface PageVersion extends PageVersionSummary {
  readonly content: string;
  readonly okf: Readonly<Record<string, unknown>> | null;
}
// A `type`, as `ListQuery`: an interface is not assignable to `QueryParams`.
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type PageVersionsQuery = {
  readonly limit?: number;
  /** Only the versions older than this one. */
  readonly before?: number;
};
export interface PageVersionList {
  readonly items: readonly PageVersionSummary[];
  /** The `before` of the next call, or `null` at the end of the history. */
  readonly next_before: number | null;
}
export interface PageHolder {
  readonly id: string;
  readonly name: string;
  /** The sentence around each place, as the page writes it. */
  readonly sentences: readonly string[];
}
export interface PageBacklinks {
  /** The first 200 by name. */
  readonly items: readonly PageHolder[];
  readonly total: number;
  /** Up to 50 pages that have the name in their text without a link. */
  readonly mentions: readonly PageHolder[];
}
/** The changed lines. Each starts with "-" (removed), "+" (added) or a space (the same). */
export interface PageDiff {
  readonly from: number;
  readonly to: number;
  readonly hunks: readonly {
    readonly from_line: number;
    readonly from_count: number;
    readonly to_line: number;
    readonly to_count: number;
    readonly lines: readonly string[];
  }[];
}

export interface DeleteOptions {
  /** Remove it at once instead of moving it to the trash. */
  readonly permanent?: boolean;
}
/** A deleted wiki page or collection. */
export interface UsageCounts<T = number> {
  /** Outside the trash. */
  readonly documents: T;
  /** Texts, with every version of the pages, and uploaded files. The trash counts. */
  readonly stored_bytes: T;
  /** Since the start of the month, in UTC. */
  readonly questions_per_month: T;
}

/** For how many days the questions are kept, up to 365. 0, the default, keeps none. */
export interface QuestionSettings {
  readonly retention_days: number;
}

/** `since` is an ISO time, the last 30 days when absent. `limit` goes up to 200, and is 50 when absent. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type QuestionsQuery = {
  readonly since?: string;
  readonly limit?: number;
};

/** A question that the documents did not answer. Those with the same words are one. */
export interface UnansweredQuestion {
  readonly question: string;
  readonly times_asked: number;
  /** How many different people asked it. */
  readonly people: number;
  readonly first_asked_at: string;
  readonly last_asked_at: string;
  readonly collection_ids: string[];
}

export interface RatedAnswer {
  readonly answer_id: string;
  readonly question: string;
  readonly answer: string;
  readonly helpful: boolean;
  /** The documents that the answer cites. */
  readonly document_ids: string[];
  readonly asked_at: string;
  readonly rated_at: string;
}

export interface WorkspaceUsage {
  readonly used: UsageCounts;
  /** Null is no limit. */
  readonly limits: UsageCounts<number | null>;
}

export interface TrashedItem {
  readonly id: string;
  readonly kind: 'page' | 'collection';
  readonly name: string | null;
  readonly collection_id: string | null;
  readonly deleted_at: string;
  /** When it is removed for good. */
  readonly expires_at: string;
}
export interface TrashList {
  readonly items: readonly TrashedItem[];
  readonly has_more: boolean;
}
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type TrashQuery = {
  readonly limit?: number;
  readonly offset?: number;
};
