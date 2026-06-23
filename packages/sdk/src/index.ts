/**
 * `looprag-sdk` — typed TypeScript client for the LoopScaleRag REST API.
 * Public entrypoint (plan r4-sdk-typescript). Hand-written, zero runtime deps.
 */
export { RagClient, DEFAULT_BASE_URL } from './client.js';
export type { FetchLike, RagClientOptions, RequestOptions, QueryParams, QueryValue } from './client.js';

export { CursorPage } from './pagination.js';
export type { PageResponse } from './pagination.js';

export { streamSSE } from './streaming.js';

export {
  RagError,
  RagAPIError,
  RagStreamError,
  RagConnectionError,
  RagUserAbortError,
  BadRequestError,
  AuthenticationError,
  PermissionDeniedError,
  NotFoundError,
  ConflictError,
  UnprocessableEntityError,
  RateLimitError,
  InternalServerError,
  errorFromResponse,
} from './errors.js';
export type { ApiErrorBody } from './errors.js';

export { ROUTES, EXEMPT_PATHS } from './routes.js';
export type { RouteEntry } from './routes.js';

export type {
  ListQuery,
  RetrievalStrategy,
  RetrievalParams,
  RetrievalResponse,
  ScoredChunk,
  AnswerParams,
  DocumentContent,
  DocumentSummary,
  AnswerDelta,
  Citation,
  Member,
  AddMemberParams,
  UpdateMemberParams,
  ApiKey,
  CreateApiKeyParams,
  CreatedApiKey,
  WebhookDelivery,
  AnalyticsQuery,
  AnalyticsSummary,
} from './types.js';
