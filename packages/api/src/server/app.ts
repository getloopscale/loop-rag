/**
 * Hono OpenAPI app factory for `looprag-api`.
 *
 * Mirrors the DIP discipline of `@getloopscale/loop-mem`'s
 * `src/server/app.ts:createApp` — options carry future-injection slots
 * (auth, tracer, readiness) without binding the minimal slice to any of
 * them. R4.1.2 adds an optional `pool` slot: when present, collections
 * persist to Postgres via PostgresCollectionsRepository; when absent,
 * the in-memory fallback preserves the rc.9 dev-without-DB story.
 *
 * Per ADR D4: createApp does NOT own the pool lifecycle — operator
 * (src/server.ts in prod, integration test fixture in tests, runner.ts
 * in dogfood) creates the pool and is responsible for pool.end().
 *
 * @see knowledge-base/plans/r4-api-collections-pg-plan.md § ADRs D2, D4
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import { trace, type Tracer } from '@opentelemetry/api';
import { createId } from '@paralleldrive/cuid2';
import { HTTPException } from 'hono/http-exception';
import { requestId } from 'hono/request-id';
import { type Cache, createCachingEmbedder } from 'looprag-core/caches';
import {
  createRecursiveCharacterChunker,
  createTiktokenTokenizer,
} from 'looprag-core/chunkers';
import type { Embedder } from 'looprag-core/embedders';
import type { Grader } from 'looprag-core/graders';
import type { LlmProvider } from 'looprag-core/llm-providers';
import { createTxtLoader } from 'looprag-core/loaders';
import { ANSWER_PROMPT_ID, createAnswerPipeline } from 'looprag-core/pipeline';
import type { Pipeline } from 'looprag-core/pipeline';
import type { QueryRewriter } from 'looprag-core/query-rewriter';
import type { Reranker } from 'looprag-core/rerankers';
import type { Retriever } from 'looprag-core/retrievers';
import type { WebSearch } from 'looprag-core/web-search';
import type { Pool } from 'pg';
import type PgBoss from 'pg-boss';

import { resolveAuthVerifier } from './auth/api-key-pg-verifier.js';
import type { AuthVerifier } from './auth/auth-verifier.js';
import { consumeBootstrap } from './auth/bootstrap-store.js';
import { createCredentialVault, type CredentialVault } from './connectors/credential-vault.js';
import { DEFAULT_ANSWER_DEADLINE_MS } from './handlers/_internal/request-deadline.js';
import { registerAdminKeysRoutes } from './handlers/admin-keys.js';
import { registerAnalyticsRoutes } from './handlers/analytics.js';
import { answersStreamRouteDefs, registerAnswersStreamRoute } from './handlers/answers-stream.js';
import { answersRouteDefs, registerAnswersRoutes } from './handlers/answers.js';
import { registerApiKeysRoutes } from './handlers/api-keys.js';
import { registerChunksRoutes } from './handlers/chunks.js';
import { registerCollectionsRoutes } from './handlers/collections.js';
import { registerConnectionsRoutes } from './handlers/connections.js';
import { registerConnectorsRoutes } from './handlers/connectors.js';
import { registerDocumentVerificationRoutes } from './handlers/document-verification.js';
import { registerDocumentsContentRoutes } from './handlers/documents-content.js';
import { registerDocumentsRoutes } from './handlers/documents.js';
import { registerElementsRoutes } from './handlers/elements.js';
import { registerGraphRoutes } from './handlers/graph.js';
import { registerHealthzRoute, registerReadyzRoute } from './handlers/healthz.js';
import { registerMembersRoutes } from './handlers/members.js';
import { registerOriginalsRoutes } from './handlers/originals.js';
import { registerQuestionsRoutes } from './handlers/questions.js';
import { registerRetrievalsRoutes, retrievalsRouteDefs } from './handlers/retrievals.js';
import { registerSearchRoutes } from './handlers/search.js';
import { registerTrashRoutes } from './handlers/trash.js';
import { registerUsageRoutes } from './handlers/usage.js';
import { registerVersionRoute } from './handlers/version.js';
import { registerWebhookRoutes } from './handlers/webhooks.js';
import { registerWikiBacklinksRoute } from './handlers/wiki-backlinks.js';
import { registerWikiVersionsRoutes } from './handlers/wiki-versions.js';
import type { WaitingFiles } from './ingest/waiting-files.js';
import type { ServiceMetrics } from './metrics/service-metrics.js';
import { bearerAuth } from './middleware/auth.js';
import { observability } from './middleware/observability.js';
import { questionQuota } from './middleware/question-quota.js';
import { rateLimitMiddleware } from './middleware/rate-limit.js';
import { requestBodyLimit } from './middleware/request-body-limit.js';
import { workspaceScope } from './middleware/workspace-scope.js';
import type { Originals } from './originals/originals.js';
import { mapPgError } from './persistence/pg-error-http.js';
import { resolveAnalyticsSink } from './providers/analytics-selection.js';
import { resolveCache } from './providers/cache-selection.js';
import { selectEmbedder } from './providers/embedder-selection.js';
// v9-M2 T1.2: the router's env-flag and token-cap reads are gone with the router.
// T3.1 renames the module and deletes parseTokenCap outright.
import { selectGrader } from './providers/grader-selection.js';
import { selectAnswerModels, selectLlmProvider, selectTrials } from './providers/llm-provider-selection.js';
import { selectQueryRewriter } from './providers/query-rewriter-selection.js';
import { selectReranker } from './providers/reranker-selection.js';
import { createDispatchingRetriever } from './providers/retriever-selection.js';
import { selectWebSearch } from './providers/web-search-selection.js';
import { createBreakerRegistry, type BreakerRegistry } from './resilience/breaker-registry.js';
import {
  createExternalCallRecorder,
  type ExternalCallRecorder,
} from './resilience/external-call-metrics.js';
import { createJsonLogger, type Logger } from './shared/logger.js';
import type { AnalyticsSink } from './store/analytics-sink.js';
import { createPostgresApiKeysRepository } from './store/api-keys-store-pg.js';
import type { ApiKeysRepository } from './store/api-keys-store.js';
import { createInMemoryApiKeysRepository } from './store/api-keys-store.js';
import { createAskedQuestions } from './store/asked-questions.js';
import { createPostgresChunksRepository } from './store/chunks-store-pg.js';
import type { ChunksRepository } from './store/chunks-store.js';
import { createInMemoryChunksRepository } from './store/chunks-store.js';
import { createCitationReader } from './store/cited-documents.js';
import { createPostgresCollectionsRepository } from './store/collections-store-pg.js';
import type { CollectionsRepository } from './store/collections-store.js';
import { createInMemoryCollectionsRepository } from './store/collections-store.js';
import { createInMemoryConnectionItems, createPostgresConnectionItems } from './store/connection-items.js';
import { createPostgresConnectionsRepository } from './store/connections-store-pg.js';
import {
  createInMemoryConnectionsRepository,
  type ConnectionsRepository,
} from './store/connections-store.js';
import { createReaderTag, listItemAccess } from './store/document-readers.js';
import { createPostgresDocumentsRepository } from './store/documents-store-pg.js';
import type { DocumentsRepository } from './store/documents-store.js';
import { createInMemoryDocumentsRepository } from './store/documents-store.js';
import { createPostgresElementsRepository } from './store/elements-store-pg.js';
import { createInMemoryElementsRepository } from './store/elements-store.js';
import type { ElementsRepository } from './store/elements-store.js';
import { createPostgresMembersRepository } from './store/members-store-pg.js';
import { createInMemoryMembersRepository } from './store/members-store.js';
import type { MembersRepository } from './store/members-store.js';
import { createPostgresPageVersionsReader, type PageVersionsReader } from './store/page-versions.js';
import { createPgRateLimitCounts } from './store/rate-limit-counts.js';
import { joinSamePassages } from './store/same-passage.js';
import { createPostgresTrashRepository } from './store/trash.js';
import { createPostgresWebhookEndpointsRepository } from './store/webhook-endpoints-store-pg.js';
import type { WebhookEndpointsRepository } from './store/webhook-endpoints-store.js';
import { createInMemoryWebhookEndpointsRepository } from './store/webhook-endpoints-store.js';
import { createWikiPagesReader } from './store/wiki-pages.js';
import { createWorkspaceSearch } from './store/workspace-search.js';
import { createPostgresWorkspaceUsage, limitsFromEnv, QuotaExceededError } from './store/workspace-usage.js';
import type { DnsResolver } from './webhooks/url-safety.js';
import { enqueueWebhookDelivery } from './webhooks/webhook-enqueuer.js';

export interface CreateAppOptions {
  /**
   * R4.1 cross-cutting / r4-api-auth-baseline T2.1 — injectable AuthVerifier.
   * When provided, `bearerAuth(authVerifier)` middleware is mounted on `/v1/*`.
   * When absent + `LOOPRAG_API_KEY` undefined → auth disabled (dev mode).
   * When absent + `LOOPRAG_API_KEY` set → BearerAuthVerifier auto-constructed.
   */
  readonly authVerifier?: AuthVerifier;
  /**
   * r4-api-observability: OTel `Tracer` for the API boundary span. When absent,
   * defaults to `trace.getTracer('looprag-api')` (a no-op tracer until an
   * OTel SDK is registered at deploy). Tests inject an in-memory tracer.
   */
  readonly tracer?: Tracer;
  /** Measures every request (#425). */
  readonly metrics?: Pick<ServiceMetrics, 'middleware'>;
  /** r4-api-observability: injectable structured logger (test seam). Default JSON→stdout. */
  readonly logger?: Logger;
  /**
   * v9-M3 T0.2 (ADR D1): absolute request deadline, in ms, for one `POST /v1/answers`
   * logical call. Precedence: this option → `LOOPRAG_ANSWER_DEADLINE_MS` →
   * `DEFAULT_ANSWER_DEADLINE_MS`. Present so the ceiling is injectable at the
   * composition root and testable without wall-clock waits.
   */
  readonly answerDeadlineMs?: number;
  /**
   * v9-M3 T1.2 (ADR D4): per-provider external-call outcome recorder. Absent → one is
   * created here. Injected by tests (and, later, by the breaker wiring) so the counter
   * is readable — an integration assertion needs a handle on the same instance
   * production uses.
   */
  readonly externalCallRecorder?: ExternalCallRecorder;
  /**
   * v9-M3 T2.2 (ADR D2/D3): the circuit-breaker registry guarding metered AI-provider
   * calls. Absent → one is built here from env-overridable defaults. Injected by tests
   * so the circuit can be driven deterministically (a production-tuned window would need
   * a 30-second test), and so the SAME instance the app uses is assertable.
   */
  readonly breakerRegistry?: BreakerRegistry;
  /** Reserved for future readiness probe (per loopmem pattern). */
  readonly readinessProbe?: () => boolean;
  /**
   * Readiness DB probe for GET /v1/healthz/ready — resolves when the DB answers,
   * rejects otherwise. Defaults to a `SELECT 1` on `pool` when a pool is present;
   * absent (in-memory mode) → the readiness endpoint reports ready with db:'skipped'.
   * Injectable so the readiness handler stays unit-testable without a real DB.
   */
  readonly dbProbe?: () => Promise<void>;
  /**
   * v9-M1 — booted WITHOUT persistence (only source: LOOPRAG_DANGEROUSLY_ALLOW_EPHEMERAL_STORE,
   * read at the entrypoint). True → readiness answers 503 db:'ephemeral' (ADR 0008 D5).
   */
  readonly ephemeral?: boolean;
  /**
   * Postgres pool (`pg.Pool`) for collections + documents persistence.
   * When provided, both repositories persist to Postgres; when absent,
   * in-memory fallback is used.
   *
   * Per ADR D4 the pool lifecycle is owned by the caller; createApp does
   * NOT call `pool.end()`.
   */
  readonly pool?: Pool;
  /**
   * The same database, WITHOUT the workspace scoping wrapper.
   *
   * Credential resolution runs before any workspace context exists — it is what
   * DISCOVERS the workspace — so it cannot use the scoped pool, which refuses a
   * statement with no scope bound. Scoping it would be circular: you would need
   * the workspace to read the row that says which workspace the key belongs to.
   *
   * Falls back to `pool` when absent, which keeps in-memory and test setups
   * working; a deployment that passes only the scoped pool would fail loudly at
   * the first authenticated request rather than silently mis-scoping one.
   */
  readonly rawPool?: Pool;
  /**
   * Optional pg-boss queue for async document ingest (R4.1.3). When
   * provided, POST `/v1/documents/raw` + `/url` enqueue ingest jobs.
   * When absent, those endpoints return 503 `queue_unavailable`.
   * Lifecycle owned by the caller (per ADR D2).
   */
  readonly queue?: PgBoss;
  /** Keeps the uploaded files (#423). Without it only their text is kept. */
  readonly originals?: Originals | undefined;
  /** Holds the files that need OCR until the worker reads them (#540). */
  readonly waitingFiles?: WaitingFiles | undefined;
  /**
   * F-arch-10 fix: thread the documents-handler test seams (fetcher +
   * dnsResolver) through composition root so production callers can
   * override them (e.g., undici Agent with pinned lookup for F-dom-3
   * DNS rebind mitigation).
   */
  readonly documentsFetcher?: (url: string) => Promise<string>;
  readonly documentsDnsResolver?: DnsResolver;
  /**
   * R4.1.4 D6 — injectable embedder for the retrievals handler. When
   * absent, falls back to OpenAI when `OPENAI_API_KEY` is set, stub
   * otherwise (mirrors worker-stage-executor.ts selection rule from
   * rc.12). Tests inject a deterministic stub.
   */
  readonly embedder?: Embedder;
  /**
   * R4.1.4 D4 — direct retriever injection (test seam). When absent +
   * `pool` is set, the strategy-dispatching retriever (vector/keyword/hybrid,
   * r4-api-hybrid-retrieval) is wired automatically via createDispatchingRetriever.
   */
  readonly retriever?: Retriever;
  /**
   * r4-api-reranking — injectable Reranker (R2.2 cross-encoder). When absent,
   * `selectReranker` resolves a stub by default (or local via LOOPRAG_RERANKER=local).
   * Injected into the answer pipeline (rerank via queryImpl) + the retrievals
   * handler (post-retrieve rerank step). Tests inject a reordering stub.
   */
  readonly reranker?: Reranker;
  /**
   * M5 rag-analytics — injectable AnalyticsSink (test seam). When absent,
   * `resolveAnalyticsSink` returns a Postgres sink (when a pool exists AND
   * `LOOPRAG_ANALYTICS !== 'off'`) or a no-op. Analytics writes are fail-soft.
   */
  readonly analyticsSink?: AnalyticsSink;
  /**
   * M9 caching layer — injectable `Cache` (test seam). When absent, resolved
   * from `LOOPRAG_CACHE` (off → no-op; postgres + pool → PG; default in-memory).
   * Wraps the embedder (transparent embedding cache) and backs the answer/
   * retrieval caches in the handlers.
   */
  readonly cache?: Cache;
  /**
   * M0 self-rag-self-check — injectable groundedness Grader. When absent, an
   * LLM-backed grader reusing the selected `llmProvider` is built. Invoked only
   * when a request sets `self_check=true`; tests inject a deterministic stub
   * grader (the stub LLM provider fail-softs since it won't emit yes/no).
   */
  readonly grader?: Grader;
  /**
   * M1 crag-corrective — injectable query rewriter. When absent, an LLM-backed
   * rewriter reusing the selected `llmProvider` is built. Invoked only when a
   * request sets `corrective=true`; tests inject a deterministic stub.
   */
  readonly rewriter?: QueryRewriter;
  /**
   * M3 crag-web-fallback — injectable web search. When absent, a Tavily adapter
   * is built iff `LOOPRAG_TAVILY_API_KEY` is set (else undefined → the web
   * fallback no-ops). Invoked only when a request sets `corrective_web_fallback`
   * on a corpus-miss; tests inject a deterministic stub.
   */
  readonly webSearch?: WebSearch;
  /**
   * R4.1.4 test seam — override the collections repository directly,
   * bypassing the pool-derived default. Contract tests inject the
   * in-memory variant to test 404/422 paths without a real pool.
   */
  readonly collectionsRepository?: CollectionsRepository;
  /**
   * r4-api-workspace-isolation test seam — override the documents repository
   * directly (e.g. the chunks contract test seeds documents so the chunk
   * ownership gate has a parent to resolve).
   */
  readonly documentsRepository?: DocumentsRepository;
  /**
   * R4.1.5 D6 — injectable LlmProvider for the answers handler. When
   * absent, falls back to OpenAI when `OPENAI_API_KEY` is set, stub
   * otherwise (mirrors the selectEmbedder pattern). Tests inject a
   * deterministic stub. Per ADR D7 the worker does NOT consume this
   * slot — only `createApp` does (answer-generation is request-time
   * only; ingest never invokes an LLM).
   */
  readonly llmProvider?: LlmProvider;
  /**
   * R4.1.5 D5 test seam — direct Pipeline injection. When absent +
   * `pool` is set + retriever is resolvable, `createAnswerPipeline({...})`
   * is constructed automatically from loader+chunker+embedder+retriever+
   * llmProvider. Contract tests inject stub Pipelines directly to
   * bypass the lib's required-deps shape (mirrors rc.13 `retriever?`
   * direct injection pattern).
   */
  readonly pipeline?: Pipeline;
  /**
   * R4.1.6 T4.1/T6.2 test seam — override the webhook-endpoints repository
   * directly, bypassing the pool-derived default. Contract tests inject the
   * in-memory variant to test CRUD/404/422 paths without a real pool.
   */
  readonly webhookEndpointsRepository?: WebhookEndpointsRepository;
  /** M12 connector-foundation: injectable connections store (tests). */
  readonly connectionsRepository?: ConnectionsRepository;
  /** M12: 32-byte AES key (hex/base64) for the credential vault; falls back to env `CONNECTOR_VAULT_KEY`. */
  readonly connectorVaultKey?: string;
  /**
   * Source of the environment. Default `process.env`; injectable so that a caller can
   * declare "no vault key" by passing `{}` instead of MUTATING a global.
   *
   * Why it exists (#144): `connectorVaultKey ?? process.env[...]` makes "explicitly
   * none" indistinguishable from "not given", so the only way to exercise the
   * fail-closed path was `delete process.env['CONNECTOR_VAULT_KEY']`, which is global
   * process state, named an anti-pattern by `testing.md § 6`, and the only plausible
   * source of non-determinism in a file whose tests use a fake pool. `worker.ts`
   * already received `deps.env` for this same reason; the server had been left behind.
   */
  readonly env?: NodeJS.ProcessEnv;
  /** R4.1.7 T2.2 test seam — override chunks repository. */
  readonly chunksRepository?: ChunksRepository;
  /** r4-api-elements: override the ElementsRepository (tests / custom wiring). */
  readonly elementsRepository?: ElementsRepository;
  /**
   * r4-api-workspace-members P3 test seam — override the api-keys repository,
   * bypassing the pool-derived default. Contract tests inject the in-memory
   * variant to test role-gating + 404 without a real Pool.
   */
  readonly apiKeysRepository?: ApiKeysRepository;
  /**
   * r4-api-workspace-members P4 test seam — override the members repository.
   * Contract tests inject the in-memory variant to test role-gating + the
   * last-owner invariant without a real Pool.
   */
  readonly membersRepository?: MembersRepository;
  /** r4-api-rate-limiting: override RPM for rate-limit middleware. */
  readonly rateLimitRpm?: number | undefined;
  /** #321 — request body limit in bytes. Defaults to `MAX_REQUEST_BODY_BYTES`. */
  readonly maxRequestBodyBytes?: number | undefined;
}

function resolveChunksRepository(options: CreateAppOptions): ChunksRepository {
  if (options.chunksRepository !== undefined) return options.chunksRepository;
  return options.pool === undefined
    ? createInMemoryChunksRepository()
    : createPostgresChunksRepository(options.pool);
}

function resolveElementsRepository(options: CreateAppOptions): ElementsRepository {
  if (options.elementsRepository !== undefined) return options.elementsRepository;
  return options.pool === undefined
    ? createInMemoryElementsRepository()
    : createPostgresElementsRepository(options.pool);
}

function resolveApiKeysRepository(options: CreateAppOptions): ApiKeysRepository {
  if (options.apiKeysRepository !== undefined) return options.apiKeysRepository;
  return options.pool === undefined
    ? createInMemoryApiKeysRepository()
    : createPostgresApiKeysRepository(options.pool);
}

function resolveMembersRepository(options: CreateAppOptions): MembersRepository {
  if (options.membersRepository !== undefined) return options.membersRepository;
  return options.pool === undefined
    ? createInMemoryMembersRepository()
    : createPostgresMembersRepository(options.pool);
}

function resolveCollectionsRepository(options: CreateAppOptions): CollectionsRepository {
  if (options.collectionsRepository !== undefined) return options.collectionsRepository;
  return options.pool === undefined
    ? createInMemoryCollectionsRepository()
    : createPostgresCollectionsRepository(options.pool);
}

/** Undefined for a repository that keeps no versions, such as the double of a test. */
function resolvePageVersions(
  options: CreateAppOptions,
  repository: DocumentsRepository,
): PageVersionsReader | undefined {
  if ('listVersions' in repository) return repository as DocumentsRepository & PageVersionsReader;
  return options.pool === undefined ? undefined : createPostgresPageVersionsReader(options.pool);
}

function resolveDocumentsRepository(options: CreateAppOptions): DocumentsRepository {
  if (options.documentsRepository !== undefined) return options.documentsRepository;
  return options.pool === undefined
    ? createInMemoryDocumentsRepository()
    : createPostgresDocumentsRepository(options.pool);
}

function resolveWebhookEndpointsRepository(options: CreateAppOptions): WebhookEndpointsRepository {
  if (options.webhookEndpointsRepository !== undefined) return options.webhookEndpointsRepository;
  return options.pool === undefined
    ? createInMemoryWebhookEndpointsRepository()
    : createPostgresWebhookEndpointsRepository(options.pool);
}

function resolveConnectionsRepository(options: CreateAppOptions): ConnectionsRepository {
  if (options.connectionsRepository !== undefined) return options.connectionsRepository;
  return options.pool === undefined
    ? createInMemoryConnectionsRepository()
    : createPostgresConnectionsRepository(options.pool);
}

/**
 * M12 credential vault: options → env `CONNECTOR_VAULT_KEY`.
 *
 * FAIL-CLOSED (review M12-SEC-01 BLOCKER): a real deployment (`options.pool`
 * present) with no resolvable key returns `undefined` so the connect route
 * refuses to accept credentials (503) rather than encrypt OAuth refresh tokens
 * under a predictable source-constant key — that would make encryption-at-rest
 * void, violating `loopscale-data/CLAUDE.md § Fail closed`. The fixed ephemeral key
 * is confined to the in-memory (`pool === undefined`) dev/test path, where no
 * real credentials are at stake.
 */
function resolveCredentialVault(options: CreateAppOptions): CredentialVault | undefined {
  const key = options.connectorVaultKey ?? (options.env ?? process.env)['CONNECTOR_VAULT_KEY'];
  if (key !== undefined && key !== '') return createCredentialVault(key);
  if (options.pool !== undefined) return undefined; // fail-closed: no real key in prod
  // Dev/test only (in-memory): a fixed 32-byte key so createApp works without env wiring.
  return createCredentialVault(Buffer.alloc(32, 7));
}

/** Build embedder → retriever → pipeline chain (CC extraction from createApp). */
function buildPipelineDeps(options: CreateAppOptions, cache: Cache, breakers: BreakerRegistry): {
  retriever: Retriever | undefined;
  pipeline: Pipeline | undefined;
  reranker: Reranker | undefined;
  embedder: Embedder;
} {
  // M9 T2.2: wrap the selected embedder with the transparent caching decorator.
  // When LOOPRAG_CACHE=off the cache is a no-op → every get misses → the
  // decorator is a pass-through (today's behavior preserved).
  const embedder = createCachingEmbedder(
    selectEmbedder({
      ...(options.embedder !== undefined ? { explicit: options.embedder } : {}),
      breakers,
    }),
    cache,
  );
  // r4-api-hybrid-retrieval: pool-derived default is the strategy-dispatching
  // retriever (vector/keyword/hybrid). `options.retriever` explicit override is
  // preserved (back-compat for existing single-retriever test seams).
  const retriever =
    options.retriever ??
    (options.pool !== undefined
      ? joinSamePassages(createDispatchingRetriever({ pool: options.pool, embedder }), options.pool)
      : undefined);
  // Used by the answer pipeline and by /v1/retrievals. Without one, both refuse `rerank: true`.
  const reranker = selectReranker(
    options.reranker !== undefined ? { explicit: options.reranker } : {},
  );
  // M0: hoist the LlmProvider so the answer pipeline AND the groundedness grader
  // reuse the SAME instance (zero new deps).
  // v9-M3 T2.2 — the REGISTRY is injected, never a resolved breaker: the tenant is only
  // knowable per call (EC-1), and a resolved breaker here would compile while silently
  // collapsing ADR D2's per-workspace circuit into the global one D2 rejected.
  const llmProvider = selectLlmProvider({
    ...(options.llmProvider !== undefined ? { explicit: options.llmProvider } : {}),
    breakers,
  });
  const grader = selectGrader(
    options.grader !== undefined ? { explicit: options.grader } : { llmProvider },
  );
  const rewriter = selectQueryRewriter(
    options.rewriter !== undefined ? { explicit: options.rewriter } : { llmProvider },
  );
  // M3 crag-web-fallback: Tavily adapter iff LOOPRAG_TAVILY_API_KEY is set
  // (fail-closed to no-op otherwise). Explicit test seam wins. The logger is
  // threaded so a web-fallback outage is observable (ADR D4).
  const webSearch = selectWebSearch(
    options.webSearch !== undefined
      ? { explicit: options.webSearch }
      : { env: process.env, ...(options.logger !== undefined ? { logger: options.logger } : {}) },
  );
  const pipeline =
    options.pipeline ??
    (options.pool !== undefined && retriever !== undefined
      ? createAnswerPipeline({
          pool: options.pool,
          loader: createTxtLoader(),
          chunker: createRecursiveCharacterChunker({
            tokenizer: createTiktokenTokenizer(),
          }),
          embedder,
          retriever,
          ...(reranker !== undefined ? { reranker } : {}),
          llmProvider,
          models: selectAnswerModels(),
          trials: selectTrials(),
          ...(grader !== undefined ? { grader } : {}),
          ...(rewriter !== undefined ? { rewriter } : {}),
          ...(webSearch !== undefined ? { webSearch } : {}),
        })
      : undefined);
  return { retriever, pipeline, reranker, embedder };
}

export function createApp(options: CreateAppOptions = {}): OpenAPIHono {
  const app = new OpenAPIHono();

  // r4-api-error-handling (D1): global safety net mapping UNHANDLED Postgres
  // error classes to correct HTTP statuses (23505→409, 23503→422,
  // 40001/40P01→503+Retry-After). Per-handler PG catches (e.g. documents.ts
  // 23505→200 idempotent recovery, 23503→404) return early and never reach here
  // — this is a complement, not a replacement. Non-PG / unmapped errors are
  // re-thrown to Hono's default 500 (behavior unchanged for them).
  app.onError((err, c) => {
    if (err instanceof QuotaExceededError) {
      return c.json({ error: 'quota_exceeded', message: err.message, limit: err.limit, max: err.max, used: err.used }, 403);
    }
    const mapped = mapPgError(err);
    if (mapped === null) {
      // Preserve Hono's built-in HTTPException handling (its own getResponse),
      // so a thrown HTTPException keeps its intended status/body instead of being
      // forced to 500. Only genuinely-unexpected errors fall through to 500.
      if (err instanceof HTTPException) return err.getResponse();
      // Non-PG / unmapped error: stable opaque 500 (no leak) + loud server log
      // for observability (Unbreakable Rule 8) — the error is unexpected.
      console.error('[app.onError] unhandled error:', err);
      return c.text('Internal Server Error', 500);
    }
    // A safety-net hit means a handler lacked a local catch for this PG class —
    // log it so ops can spot the gap (observability, Unbreakable Rule 8).
    console.warn(`[app.onError] mapped unhandled PG error → ${mapped.status} (${mapped.body.error})`);
    const res = c.json(mapped.body, mapped.status);
    for (const [k, v] of Object.entries(mapped.headers ?? {})) res.headers.set(k, v);
    return res;
  });

  const collectionsRepo = resolveCollectionsRepository(options);
  const documentsRepo = resolveDocumentsRepository(options);

  const webhookEndpointsRepo = resolveWebhookEndpointsRepository(options);
  const chunksRepo = resolveChunksRepository(options);
  const apiKeysRepo = resolveApiKeysRepository(options);
  const membersRepo = resolveMembersRepository(options);

  // r4-api-observability (D2): request-id + boundary span/log OUTERMOST, on `*`,
  // so healthz / openapi.json / 401 / 429 are all correlated + traced. Observe-
  // only; the tracer defaults to a no-op until an OTel SDK is registered at deploy.
  const tracer: Tracer = options.tracer ?? trace.getTracer('looprag-api');
  // v9-M3 review F-dom-1 (BLOCKER): resolved ONCE, here, so every observe-only consumer
  // below shares the same sink. The default used to live inline on this line only, and
  // the external-call recorder further down took `options.logger` conditionally — so in
  // the production boot path (`server.ts` passes no logger) the recorder's sink was
  // `undefined` and every external-call outcome was counted in-process and then dropped.
  const logger: Logger = options.logger ?? createJsonLogger();
  if (options.metrics !== undefined) app.use('*', options.metrics.middleware);
  app.use('*', requestId());
  app.use('*', observability({ logger, tracer }));
  // #321 — before auth and every handler, so no route buffers an unbounded body.
  app.use('*', requestBodyLimit(options.maxRequestBodyBytes));

  registerHealthzRoute(app);
  registerVersionRoute(app);
  // Readiness probes the DB. Default the probe from the pool (SELECT 1) when present;
  // in-memory mode has no DB dependency, so no probe → ready with db:'skipped'.
  //
  // The probe runs on the UNSCOPED handle (issue #235). `pool` is `tenantScopedPool(rawPool)`
  // in production, which refuses any statement issued outside a request's workspace scope —
  // and a readiness probe never has one, so every probe threw WorkspaceScopeError before
  // reaching Postgres and readiness answered 503 against a healthy database. `SELECT 1`
  // reads no tenant data: the same reasoning that gives credential resolution `rawPool`.
  const probePool = options.rawPool ?? options.pool;
  const dbProbe =
    options.dbProbe ??
    (probePool !== undefined
      ? (): Promise<void> => probePool.query('SELECT 1').then(() => undefined)
      : undefined);
  registerReadyzRoute(app, dbProbe, options.ephemeral, logger);

  // r4-api-openapi-public T1.1: publish auto-generated OpenAPI 3.1 spec.
  // Mount BEFORE bearer middleware so /v1/openapi.json is auth-exempt
  // (codegen tools fetch spec BEFORE having credentials — loopmem EC-19).
  app.doc('/v1/openapi.json', {
    openapi: '3.1.0',
    info: {
      title: 'looprag-api REST API',
      version: '0.1.0-alpha',
      description:
        'REST distribution surface for LoopScaleRag — RAG pipeline endpoints ' +
        '(collections, documents, retrievals, answers, webhooks, chunks) + health.',
      license: { name: 'Apache-2.0', url: 'https://www.apache.org/licenses/LICENSE-2.0' },
    },
  });

  // r4-api-openapi-public (D2): document the workspace-API-key auth as an
  // OpenAPI security scheme. Protected /v1/* routes tag `security: [{ bearerAuth: [] }]`
  // in their createRoute defs; healthz + openapi.json stay untagged (auth-exempt).
  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    description: 'Workspace API key sent as an `Authorization: Bearer <token>` header.',
  });

  // r4-api-auth-baseline T2.1 + r4-api-workspace-isolation P5: auth middleware
  // on /v1/*. Mount AFTER healthz + openapi.json (both auth-exempt) and BEFORE
  // all domain routes. When a pool is present and no explicit verifier was
  // injected, wire the ApiKeyAuthVerifier (DB key_hash lookup) composed with
  // the legacy LOOPRAG_API_KEY → default-workspace bridge.
  const authVerifier = options.authVerifier ?? resolveAuthVerifier(options.rawPool ?? options.pool);
  app.use('/v1/*', bearerAuth(authVerifier, { logger }));
  // Immediately after the Principal is resolved, and before any route can reach
  // the database: bind the workspace so PostgreSQL enforces the boundary itself
  // (migration 0027). Ordering is the security property — see the middleware.
  app.use('/v1/*', workspaceScope());

  // After auth and the workspace scope: the caller is known, and the count is written under the
  // same row security as the rest.
  app.use(
    '/v1/*',
    rateLimitMiddleware({
      rpm: options.rateLimitRpm,
      counts: options.pool === undefined ? undefined : createPgRateLimitCounts(options.pool),
      logger,
    }),
  );
  const usage = options.pool === undefined ? undefined : createPostgresWorkspaceUsage(options.pool, limitsFromEnv(process.env));
  if (usage !== undefined) app.use('/v1/*', questionQuota(usage));
  registerUsageRoutes(app, usage);

  // R4.1.6 T5.1: pass webhookDeps when queue is present so collection handlers
  // emit collection.created / collection.updated / collection.deleted events.
  const collectionsWebhookDeps =
    options.queue !== undefined
      ? { queue: options.queue, webhookRepo: webhookEndpointsRepo }
      : undefined;
  const trash = options.pool === undefined ? undefined : createPostgresTrashRepository(options.pool);
  registerCollectionsRoutes(app, collectionsRepo, collectionsWebhookDeps, trash);
  registerWebhookRoutes(app, webhookEndpointsRepo);
  // M12 connector-foundation: create-connection + trigger-sync routes (rag:write).
  // Resolve the connections repository ONCE so the connect/sync handler and the
  // list/get/delete handler share the same store (on the in-memory path two calls would
  // build two divergent Maps — a connect would never appear in list; review M21-ARCH).
  const connectionsRepo = resolveConnectionsRepository(options);
  registerConnectorsRoutes(app, {
    connectionsRepo,
    vault: resolveCredentialVault(options),
    collectionsRepo,
    ...(options.queue !== undefined ? { queue: options.queue } : {}),
  });
  // M21 T0.2: connection-management (list/get/delete) — separate handler (D1, SRP).
  const { pool } = options;
  const itemsInMemory = createInMemoryConnectionItems();
  registerConnectionsRoutes(app, {
    connectionsRepo,
    itemsOf: (workspaceId) => (pool === undefined ? itemsInMemory : createPostgresConnectionItems(pool, workspaceId)),
    ...(pool === undefined ? {} : { itemAccess: (workspaceId, id, page) => listItemAccess(pool, workspaceId, id, page) }),
  });
  const readerTag = pool === undefined ? undefined : createReaderTag(pool);
  // r4-api-workspace-members P3+P4: workspace management (role-gated to admin+).
  // api-keys minting consults membersRepo to validate the target member (F-auth-3).
  registerApiKeysRoutes(app, apiKeysRepo, membersRepo);
  registerMembersRoutes(app, membersRepo);
  // M12 edge-admin-mint: the scope-gated (`rag:admin`) per-tenant mint surface.
  // The bootstrap consumer is pool-backed (undefined without a pool → the
  // bootstrap path returns 503; a real rag:admin key still works).
  registerAdminKeysRoutes(app, {
    apiKeysRepo,
    ...(options.pool !== undefined
      ? { bootstrapConsumer: (): Promise<boolean> => consumeBootstrap(options.pool!) }
      : {}),
  });
  const elementsRepo = resolveElementsRepository(options);
  const docsDeps: Parameters<typeof registerDocumentsRoutes>[1] = {
    repository: documentsRepo,
    // r4-api-elements (D4): extract + persist elements on document create.
    elementIngest: { repository: elementsRepo },
    // M9: bump the collection epoch on document delete (corpus shrink).
    collectionsRepo,
    ...(trash === undefined ? {} : { trash }),
    originals: options.originals,
    waitingFiles: options.waitingFiles,
  };
  if (options.queue !== undefined) {
    const versionCreatedQueue = options.queue;
    Object.assign(docsDeps, {
      queue: options.queue,
      // M11 ingest-robustness (ADR D3): wire the document.version_created emitter
      // to the SAME signed delivery enqueuer the worker uses. Best-effort: a
      // webhook failure never fails the re-ingest (the version bump already
      // committed and returns 200), mirroring the worker's fire-and-forget stance.
      emitDocumentVersionCreated: async (a: {
        workspaceId: string;
        documentId: string;
        collection: string;
        version: number;
      }): Promise<void> => {
        try {
          await enqueueWebhookDelivery({
            queue: versionCreatedQueue,
            repo: webhookEndpointsRepo,
            workspaceId: a.workspaceId,
            eventType: 'document.version_created',
            data: {
              document_id: a.documentId,
              collection: a.collection,
              version: a.version,
              occurred_at: new Date().toISOString(),
            },
            payloadIdGen: () => `evt_${createId()}`,
            logger: console,
          });
        } catch (err) {
          // eslint-disable-next-line no-console -- best-effort webhook logging (matches onError pattern)
          console.warn(
            `[app] document.version_created emit failed for doc=${a.documentId}: ${(err as Error).message}`,
          );
        }
      },
    });
  }
  if (options.documentsFetcher !== undefined) {
    Object.assign(docsDeps, { fetcher: options.documentsFetcher });
  }
  if (options.documentsDnsResolver !== undefined) {
    Object.assign(docsDeps, { dnsResolver: options.documentsDnsResolver });
  }
  const wikiPages = options.pool === undefined ? undefined : createWikiPagesReader(options.pool);
  registerDocumentsRoutes(app, { ...docsDeps, wikiPages });
  registerDocumentVerificationRoutes(app, documentsRepo);
  registerWikiBacklinksRoute(app, { repository: documentsRepo, pages: wikiPages });
  registerTrashRoutes(app, {
    ...docsDeps,
    trash,
    collectionsRepository: collectionsRepo,
    webhooks: collectionsWebhookDeps,
  });
  const pageVersions = resolvePageVersions(options, documentsRepo);
  if (pageVersions !== undefined) registerWikiVersionsRoutes(app, { ...docsDeps, versions: pageVersions });

  // r4-api-elements T5.1: read-only elements API (cursor + workspace 404 gate).
  registerElementsRoutes(app, elementsRepo, documentsRepo);

  // M1 content handler registered below, after pipeline construction.

  // r4-api-openapi-public (D1): register the OpenAPI route defs for retrievals +
  // answers UNCONDITIONALLY so the public spec at /v1/openapi.json documents them
  // even when the embedder/pipeline is not configured. The live handlers below
  // are still mounted conditionally on their runtime deps.
  for (const def of retrievalsRouteDefs) app.openAPIRegistry.registerPath(def);
  for (const def of answersRouteDefs) app.openAPIRegistry.registerPath(def);
  for (const def of answersStreamRouteDefs) app.openAPIRegistry.registerPath(def);

  // M9 caching layer: resolve the Cache ONCE (off → no-op; postgres+pool → PG;
  // default in-memory). Wraps the embedder AND backs the answer/retrieval caches.
  const cache = resolveCache({
    ...(options.cache !== undefined ? { explicit: options.cache } : {}),
    ...(options.pool !== undefined ? { pool: options.pool } : {}),
    // The RESOLVED logger, not `options.logger` — same fix as the external-call recorder
    // below (review F-dom-1). `server.ts` never sets `options.logger`, so the conditional
    // spread handed `createPostgresCache` an `undefined` sink and its three failure
    // warnings (`cache-store-pg.ts:48,67,80`) went nowhere: a PG cache failing every
    // operation would degrade in total silence.
    logger,
  });
  // v9-M3 T1.2/T2.2 — the recorder and the breaker registry are built HERE, at the
  // composition root, and injected downward (`architecture.md § 2` anti-pattern: service
  // locator / global singletons resolved at runtime). They must precede
  // `buildPipelineDeps`, because that is where the guarded LLM provider is constructed.
  // The recorder shipped first (ADR D4): D4 forbids choosing a breaker threshold before
  // the measurement that would justify it.
  const externalCallRecorder =
    options.externalCallRecorder ??
    createExternalCallRecorder({
      ...(options.tracer !== undefined ? { tracer: options.tracer } : {}),
      // NOT `options.logger` — the resolved one. This module has no metrics backend and
      // `snapshot()` has no non-test consumer, so this log line is the ONLY channel an
      // operator can observe an external-call outcome on; taking it conditionally made
      // the whole recorder a no-op wherever no logger was injected (review F-dom-1).
      logger,
    });
  const breakerRegistry =
    options.breakerRegistry ?? createBreakerRegistry({ recorder: externalCallRecorder });
  // Pipeline deps construction extracted for CC reduction (T1.3).
  const { retriever, pipeline, reranker, embedder } = buildPipelineDeps(options, cache, breakerRegistry);
  registerChunksRoutes(app, chunksRepo, documentsRepo, embedder);
  // M9 semantic cache (ADR D3) — OFF by default. When LOOPRAG_SEMANTIC_CACHE=on,
  // the answers handler embeds the query + reuses a cosine-similar cached answer.
  const semanticCacheEnabled = process.env['LOOPRAG_SEMANTIC_CACHE'] === 'on';
  // M9 review DC-HIGH-2: answer-cache key tag = LLM provider + its models + answer prompt.
  // Switching the provider (M7) or a model, or changing the text of the prompt, changes
  // the tag → no stale-model answer is served for an unchanged corpus.
  const answerLlmProvider = process.env['LOOPRAG_LLM_PROVIDER'] ?? 'openai';
  const { choose, write } = selectAnswerModels();
  const answerModelTag = `${answerLlmProvider}:${choose}:${write}:${ANSWER_PROMPT_ID}${[...selectTrials()].map((name) => `:${name}`).join('')}`;
  // v9-M3 T0.2 (ADR D1 + D4) — the absolute request deadline for POST /v1/answers is
  // resolved HERE, at the composition root (`architecture.md § 1`), never inside the
  // handler. Env-overridable so a mis-set ceiling is a config change rather than a
  // redeploy; a non-numeric or non-positive value falls back to the documented default
  // instead of silently coercing to 0 (which would abort every request instantly).
  const envAnswerDeadlineMs = Number.parseInt(process.env['LOOPRAG_ANSWER_DEADLINE_MS'] ?? '', 10);
  const answerDeadlineMs =
    options.answerDeadlineMs ??
    (Number.isFinite(envAnswerDeadlineMs) && envAnswerDeadlineMs > 0
      ? envAnswerDeadlineMs
      : DEFAULT_ANSWER_DEADLINE_MS);
  // M5 rag-analytics: fail-soft sink (no-op when LOOPRAG_ANALYTICS=off or no pool).
  const analyticsSink = resolveAnalyticsSink({
    explicit: options.analyticsSink,
    pool: options.pool,
    logger: options.logger,
  });
  if (retriever !== undefined) {
    // r4-api-reranking: reranker threaded so the handler can rerank post-retrieve.
    registerRetrievalsRoutes(app, {
      collectionsRepo,
      readerTag,
      retriever,
      ...(reranker !== undefined ? { reranker } : {}),
      analyticsSink,
      cache,
      ...(options.logger !== undefined ? { logger: options.logger } : {}),
    });
  }
  const questions = options.pool === undefined ? undefined : createAskedQuestions(options.pool);
  registerQuestionsRoutes(app, questions);
  const describeCitations = options.pool === undefined ? undefined : createCitationReader(options.pool, logger);
  if (pipeline !== undefined) {
    registerAnswersRoutes(app, {
      collectionsRepo,
      readerTag,
      pipeline,
      canRerank: reranker !== undefined,
      analyticsSink,
      questions,
      describeCitations,
      cache,
      answerModelTag,
      answerDeadlineMs,
      externalCalls: externalCallRecorder,
      answerProvider: answerLlmProvider,
      // M9 semantic cache: pass the embedder only when enabled (presence = on).
      ...(semanticCacheEnabled ? { semanticEmbedder: embedder } : {}),
      logger,
    });
    // r4-api-answers-streaming: SSE sibling of /v1/answers (same pipeline dep).
    registerAnswersStreamRoute(app, {
      collectionsRepo,
      readerTag,
      pipeline,
      canRerank: reranker !== undefined,
      analyticsSink,
      questions,
      describeCitations,
      logger,
    });
  }
  // M5 rag-analytics: admin-gated live aggregates read endpoint (always mounted —
  // the sink is always resolved; no-op sink returns zeros when disabled).
  registerAnalyticsRoutes(app, { analyticsSink });

  // The map of links reads the pages from PG, so it is mounted ONLY when a pool exists.
  if (options.pool !== undefined && wikiPages !== undefined) {
    registerGraphRoutes(app, { pages: wikiPages, collections: collectionsRepo });
    registerSearchRoutes(app, createWorkspaceSearch(options.pool));
  }

  // M1: document content endpoints (after pipeline construction)
  registerDocumentsContentRoutes(app, {
    repository: documentsRepo,
    pipeline,
    queue: options.queue,
    // r4-api-elements T4.2: re-extract elements on PUT /file content replacement.
    elementIngest: { repository: elementsRepo },
    originals: options.originals,
    waitingFiles: options.waitingFiles,
  });
  registerOriginalsRoutes(app, {
    repository: documentsRepo,
    queue: options.queue,
    elementIngest: { repository: elementsRepo },
    originals: options.originals,
    waitingFiles: options.waitingFiles,
  });

  return app;
}
