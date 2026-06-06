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
import type { Pool } from 'pg';
import type PgBoss from 'pg-boss';

import { registerCollectionsRoutes } from './handlers/collections.js';
import { registerDocumentsRoutes } from './handlers/documents.js';
import { registerHealthzRoute } from './handlers/healthz.js';
import type { DnsResolver } from './lib/url-safety.js';
import { createPostgresCollectionsRepository } from './store/collections-store-pg.js';
import type { CollectionsRepository } from './store/collections-store.js';
import { createInMemoryCollectionsRepository } from './store/collections-store.js';
import { createPostgresDocumentsRepository } from './store/documents-store-pg.js';
import type { DocumentsRepository } from './store/documents-store.js';
import { createInMemoryDocumentsRepository } from './store/documents-store.js';

export interface CreateAppOptions {
  /** Reserved for future auth injection (per theo-memory `AuthVerifier` shape). */
  readonly authVerifier?: never;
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
}

function resolveCollectionsRepository(options: CreateAppOptions): CollectionsRepository {
  return options.pool === undefined
    ? createInMemoryCollectionsRepository()
    : createPostgresCollectionsRepository(options.pool);
}

function resolveDocumentsRepository(options: CreateAppOptions): DocumentsRepository {
  return options.pool === undefined
    ? createInMemoryDocumentsRepository()
    : createPostgresDocumentsRepository(options.pool);
}

export function createApp(options: CreateAppOptions = {}): OpenAPIHono {
  const app = new OpenAPIHono();
  const collectionsRepo = resolveCollectionsRepository(options);
  const documentsRepo = resolveDocumentsRepository(options);

  registerHealthzRoute(app);
  registerCollectionsRoutes(app, collectionsRepo);
  const docsDeps: Parameters<typeof registerDocumentsRoutes>[1] = {
    repository: documentsRepo,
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

  return app;
}
