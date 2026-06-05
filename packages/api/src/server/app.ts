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

import { registerCollectionsRoutes } from './handlers/collections.js';
import { registerHealthzRoute } from './handlers/healthz.js';
import type { CollectionsRepository } from './store/collections-store.js';
import { createInMemoryCollectionsRepository } from './store/collections-store.js';
import { createPostgresCollectionsRepository } from './store/collections-store-pg.js';

export interface CreateAppOptions {
  /** Reserved for future auth injection (per theo-memory `AuthVerifier` shape). */
  readonly authVerifier?: never;
  /** Reserved for future OTel `Tracer` injection. */
  readonly tracer?: never;
  /** Reserved for future readiness probe (per theo-memory pattern). */
  readonly readinessProbe?: () => boolean;
  /**
   * Postgres pool (`pg.Pool`) for collections persistence. When provided,
   * collections persist to the `collections` table via
   * `PostgresCollectionsRepository`. When absent, the in-memory fallback
   * is used (rc.9 behavior preserved — contract tests run without a DB).
   *
   * Per ADR D4 the pool lifecycle is owned by the caller; createApp does
   * NOT call `pool.end()`.
   */
  readonly pool?: Pool;
}

function resolveRepository(options: CreateAppOptions): CollectionsRepository {
  return options.pool === undefined
    ? createInMemoryCollectionsRepository()
    : createPostgresCollectionsRepository(options.pool);
}

export function createApp(options: CreateAppOptions = {}): OpenAPIHono {
  const app = new OpenAPIHono();
  const repository = resolveRepository(options);

  registerHealthzRoute(app);
  registerCollectionsRoutes(app, repository);

  return app;
}
