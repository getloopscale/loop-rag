/**
 * Hono OpenAPI app factory for `@usetheo/rag-api`.
 *
 * Mirrors the DIP discipline of `@usetheo/theo-memory`'s
 * `src/server/app.ts:createApp` — options carry future-injection slots
 * (auth, tracer, readiness) without binding the slice mínimo to any of
 * them. R4.1 v0 has no auth, no observability, no real persistence —
 * the in-memory collections store keeps the gate `POST /v1/collections
 * returns 201 + id:col_*` provable end-to-end.
 *
 * @see knowledge-base/plans/r4-1-monorepo-api-plan.md § Phase 2 + ADR D2
 */
import { OpenAPIHono } from '@hono/zod-openapi';

import { registerCollectionsRoutes } from './handlers/collections.js';
import { registerHealthzRoute } from './handlers/healthz.js';

export interface CreateAppOptions {
  /** Reserved for future auth injection (per theo-memory `AuthVerifier` shape). */
  readonly authVerifier?: never;
  /** Reserved for future OTel `Tracer` injection. */
  readonly tracer?: never;
  /** Reserved for future readiness probe (per theo-memory pattern). */
  readonly readinessProbe?: () => boolean;
}

export function createApp(_options: CreateAppOptions = {}): OpenAPIHono {
  const app = new OpenAPIHono();

  registerHealthzRoute(app);
  registerCollectionsRoutes(app);

  return app;
}
