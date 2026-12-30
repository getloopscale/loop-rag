/**
 * `looprag` — typed TypeScript client for the LoopScaleRag REST API.
 * Public entrypoint (plan r4-sdk-typescript).
 */
import type { ConnectorProvider } from 'looprag-contract/connector';

export type { ConnectorProvider, ConnectParams } from 'looprag-contract/connector';

/**
 * Runtime connector-provider list.
 *
 * Declared HERE rather than re-exported from `looprag` because that package ships
 * `.ts` SOURCE (no compiled `dist`, and every `exports` `default` condition targets a
 * `.ts` file). Node does not type-strip inside `node_modules`, so a value re-export
 * would emit a specifier a consumer cannot load — relocating BND-1 from `mcp` to `sdk`
 * instead of closing it (plan v9-m0 ADR D2, as corrected by EC-1). The type re-export
 * above is safe precisely because it is erased at emit.
 *
 * The two assertions below make divergence from core's `ConnectorProvider` union a
 * COMPILE ERROR in both directions:
 *   - `satisfies readonly ConnectorProvider[]` — every entry here is a valid provider.
 *   - `connector-providers.test-d.ts` — every core provider appears here.
 * Do NOT relax either to `string[]`: that silently restores the very drift they exist
 * to prevent, and this list is public API for both the SDK and the MCP tool schema.
 */
export const CONNECTOR_PROVIDERS = [
  'google-drive',
  'dropbox',
  'gmail',
  'box',
  'zendesk',
  'salesforce',
  'microsoft-365',
  'notion',
  'github',
  's3',
  'web',
  'slack',
  'confluence',
  'jira',
] as const satisfies readonly ConnectorProvider[];

export { RagClient, DEFAULT_BASE_URL, DEFAULT_TIMEOUT_MS } from './client.js';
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
  ListDocumentsQuery,
  ListQuery,
  RetrievalStrategy,
  RetrievalParams,
  RetrievalResponse,
  ScoredChunk,
  AnswerParams,
  DocumentContent,
  DocumentOriginal,
  ReprocessParams,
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
  PageAuthor,
  PageVersionSummary,
  PageVersion,
  PageVersionsQuery,
  PageVersionList,
  PageBacklinks,
  PageDiff,
  PageHolder,
  DeleteOptions,
  TrashedItem,
  TrashList,
  TrashQuery,
  UsageCounts,
  QuestionSettings,
  QuestionsQuery,
  RatedAnswer,
  UnansweredQuestion,
  WorkspaceUsage,
} from './types.js';
