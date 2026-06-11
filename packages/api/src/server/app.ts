/**
 * Hono OpenAPI app factory for `@usetheo/rag-api`.
 *
 * Mirrors the DIP discipline of `@usetheo/theo-memory`'s
 * `src/server/app.ts:createApp` — options carry future-injection slots
 * (auth, tracer, readiness) without binding the slice mínimo to any of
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
import {
  createRecursiveCharacterChunker,
  createTiktokenTokenizer,
} from '@usetheo/rag/chunkers';
import type { Embedder } from '@usetheo/rag/embedders';
import type { LlmProvider } from '@usetheo/rag/llm-providers';
import { createTxtLoader } from '@usetheo/rag/loaders';
import { createAnswerPipeline } from '@usetheo/rag/pipeline';
import type { Pipeline } from '@usetheo/rag/pipeline';
import { createVectorRetriever } from '@usetheo/rag/retrievers';
import type { Retriever } from '@usetheo/rag/retrievers';
import type { Pool } from 'pg';
import type PgBoss from 'pg-boss';

import { selectEmbedder } from './_internal/embedder-selection.js';
import { selectLlmProvider } from './_internal/llm-provider-selection.js';
import type { AuthVerifier } from './auth/auth-verifier.js';
import { bearerAuth } from './auth/middleware.js';
import { registerAnswersRoutes } from './handlers/answers.js';
import { registerChunksRoutes } from './handlers/chunks.js';
import { registerCollectionsRoutes } from './handlers/collections.js';
import { registerDocumentsContentRoutes } from './handlers/documents-content.js';
import { registerDocumentsRoutes } from './handlers/documents.js';
import { registerHealthzRoute } from './handlers/healthz.js';
import { registerRetrievalsRoutes } from './handlers/retrievals.js';
import { registerWebhookRoutes } from './handlers/webhooks.js';
import type { DnsResolver } from './lib/url-safety.js';
import { rateLimitMiddleware } from './middleware/rate-limit.js';
import { createPostgresChunksRepository } from './store/chunks-store-pg.js';
import type { ChunksRepository } from './store/chunks-store.js';
import { createInMemoryChunksRepository } from './store/chunks-store.js';
import { createPostgresCollectionsRepository } from './store/collections-store-pg.js';
import type { CollectionsRepository } from './store/collections-store.js';
import { createInMemoryCollectionsRepository } from './store/collections-store.js';
import { createPostgresDocumentsRepository } from './store/documents-store-pg.js';
import type { DocumentsRepository } from './store/documents-store.js';
import { createInMemoryDocumentsRepository } from './store/documents-store.js';
import { createPostgresWebhookEndpointsRepository } from './store/webhook-endpoints-store-pg.js';
import type { WebhookEndpointsRepository } from './store/webhook-endpoints-store.js';
import { createInMemoryWebhookEndpointsRepository } from './store/webhook-endpoints-store.js';

export interface CreateAppOptions {
  /**
   * R4.1 cross-cutting / r4-api-auth-baseline T2.1 — injectable AuthVerifier.
   * When provided, `bearerAuth(authVerifier)` middleware is mounted on `/v1/*`.
   * When absent + `THEORAG_API_KEY` undefined → auth disabled (dev mode).
   * When absent + `THEORAG_API_KEY` set → BearerAuthVerifier auto-constructed.
   */
  readonly authVerifier?: AuthVerifier;
  /** Reserved for future OTel `Tracer` injection. */
  readonly tracer?: never;
  /** Reserved for future readiness probe (per theo-memory pattern). */
  readonly readinessProbe?: () => boolean;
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
   * Optional pg-boss queue for async document ingest (R4.1.3). When
   * provided, POST `/v1/documents/raw` + `/url` enqueue ingest jobs.
   * When absent, those endpoints return 503 `queue_unavailable`.
   * Lifecycle owned by the caller (per ADR D2).
   */
  readonly queue?: PgBoss;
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
   * `pool` is set, createVectorRetriever({pool}) is wired automatically.
   */
  readonly retriever?: Retriever;
  /**
   * R4.1.4 test seam — override the collections repository directly,
   * bypassing the pool-derived default. Contract tests inject the
   * in-memory variant to test 404/422 paths without a real pool.
   */
  readonly collectionsRepository?: CollectionsRepository;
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
  /** R4.1.7 T2.2 test seam — override chunks repository. */
  readonly chunksRepository?: ChunksRepository;
  /** r4-api-rate-limiting: override RPM for rate-limit middleware. */
  readonly rateLimitRpm?: number | undefined;
}

function resolveChunksRepository(options: CreateAppOptions): ChunksRepository {
  if (options.chunksRepository !== undefined) return options.chunksRepository;
  return options.pool === undefined
    ? createInMemoryChunksRepository()
    : createPostgresChunksRepository(options.pool);
}

function resolveCollectionsRepository(options: CreateAppOptions): CollectionsRepository {
  if (options.collectionsRepository !== undefined) return options.collectionsRepository;
  return options.pool === undefined
    ? createInMemoryCollectionsRepository()
    : createPostgresCollectionsRepository(options.pool);
}

function resolveDocumentsRepository(options: CreateAppOptions): DocumentsRepository {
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

export function createApp(options: CreateAppOptions = {}): OpenAPIHono {
  const app = new OpenAPIHono();
  const collectionsRepo = resolveCollectionsRepository(options);
  const documentsRepo = resolveDocumentsRepository(options);

  const webhookEndpointsRepo = resolveWebhookEndpointsRepository(options);
  const chunksRepo = resolveChunksRepository(options);

  registerHealthzRoute(app);

  // r4-api-openapi-public T1.1: publish auto-generated OpenAPI 3.1 spec.
  // Mount BEFORE bearer middleware so /v1/openapi.json is auth-exempt
  // (codegen tools fetch spec BEFORE having credentials — theo-memory EC-19).
  app.doc('/v1/openapi.json', {
    openapi: '3.1.0',
    info: {
      title: '@usetheo/rag-api REST API',
      version: '0.1.0-alpha',
      description:
        'REST distribution surface for TheoRag — RAG pipeline endpoints ' +
        '(collections, documents, retrievals, answers, webhooks, chunks) + health.',
      license: { name: 'Apache-2.0', url: 'https://www.apache.org/licenses/LICENSE-2.0' },
    },
  });

  // r4-api-auth-baseline T2.1: bearer auth middleware on /v1/*. Mount AFTER
  // healthz + openapi.json (both auth-exempt) and BEFORE all domain routes.
  app.use('/v1/*', bearerAuth(options.authVerifier));

  // r4-api-rate-limiting T1.2: per-key rate limiting on /v1/* AFTER auth
  // (so we have the API key to use as rate-limit key).
  app.use('/v1/*', rateLimitMiddleware({ rpm: options.rateLimitRpm }));

  registerChunksRoutes(app, chunksRepo);
  // R4.1.6 T5.1: pass webhookDeps when queue is present so collection handlers
  // emit collection.created / collection.updated / collection.deleted events.
  const collectionsWebhookDeps =
    options.queue !== undefined
      ? { queue: options.queue, webhookRepo: webhookEndpointsRepo }
      : undefined;
  registerCollectionsRoutes(app, collectionsRepo, collectionsWebhookDeps);
  registerWebhookRoutes(app, webhookEndpointsRepo);
  const docsDeps: Parameters<typeof registerDocumentsRoutes>[1] = {
    repository: documentsRepo,
    chunksRepository: chunksRepo,
  };
  if (options.queue !== undefined) {
    Object.assign(docsDeps, { queue: options.queue });
  }
  if (options.documentsFetcher !== undefined) {
    Object.assign(docsDeps, { fetcher: options.documentsFetcher });
  }
  if (options.documentsDnsResolver !== undefined) {
    Object.assign(docsDeps, { dnsResolver: options.documentsDnsResolver });
  }
  registerDocumentsRoutes(app, docsDeps);

  // M1 content handler registered below, after pipeline construction.

  // R4.1.5 /review pass-1 F-arch-3 / F-dom-dp-3 absorption — single
  // `selectEmbedder` invocation per `createApp` call so the LOCKED
  // "ingest+query same embedder" invariant (per `_internal/embedder-selection.ts`
  // docblock) is preserved across the retriever + answer-pipeline construction
  // sites. Previously called TWICE (lines 155 + 181 in commit 88a0c56) which
  // produced two distinct env-derived instances — latent today, breaks schema
  // R0.2 unique-idx `(chunk_id, provider, model)` if `pipeline.ingest` ever
  // routes through `createApp` (it would create chunks under one embedder
  // identity and query under another).
  const embedder = selectEmbedder(
    options.embedder !== undefined ? { explicit: options.embedder } : {},
  );

  const retriever =
    options.retriever ??
    (options.pool !== undefined
      ? createVectorRetriever({
          pool: options.pool,
          embedder,
        })
      : undefined);
  if (retriever !== undefined) {
    registerRetrievalsRoutes(app, {
      collectionsRepo,
      retriever,
    });
  }

  // R4.1.5 T4.1 — answers route registration. Direct `pipeline?` test
  // seam wins; otherwise we construct `createAnswerPipeline` ONCE at
  // app boot when all 6 lib deps are resolvable (per EC-4 answered in
  // T0.1 inventory: factory rejects partial construction). Loader +
  // chunker reuse `worker-stage-executor.ts:81-83` pattern.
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
          llmProvider: selectLlmProvider(
            options.llmProvider !== undefined ? { explicit: options.llmProvider } : {},
          ),
        })
      : undefined);
  if (pipeline !== undefined) {
    registerAnswersRoutes(app, {
      collectionsRepo,
      pipeline,
    });
  }

  // M1: document content endpoints (after pipeline construction)
  registerDocumentsContentRoutes(app, {
    repository: documentsRepo,
    chunksRepository: chunksRepo,
    pipeline,
    queue: options.queue,
  });

  return app;
}
