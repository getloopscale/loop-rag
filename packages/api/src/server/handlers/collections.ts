/**
 * `POST /v1/collections` — R4.1 slice mínimo handler.
 *
 * Reads an optional `{ name?: string, metadata?: object }` body and
 * creates a Collection via the injected (or module-default) repository.
 * Returns 201 with `{ id, name, metadata, created_at }`.
 *
 * Body parsing is lax (slice mínimo): missing body / wrong content-type
 * falls back to `{}` and still produces a valid Collection.
 *
 * @see knowledge-base/plans/r4-1-monorepo-api-plan.md § T3.2
 */
import type { Context } from 'hono';
import type { OpenAPIHono } from '@hono/zod-openapi';

import {
  type CollectionsRepository,
  type CreateCollectionInput,
  createInMemoryCollectionsRepository,
} from '../store/collections-store.js';

async function readCreateBody(c: Context): Promise<CreateCollectionInput> {
  try {
    const parsed = (await c.req.json()) as unknown;
    if (parsed && typeof parsed === 'object') {
      return parsed as CreateCollectionInput;
    }
  } catch {
    // Missing body or non-JSON content-type — slice mínimo is lax.
  }
  return {};
}

export function registerCollectionsRoutes(
  app: OpenAPIHono,
  // Per F-dom-1 (dogfood-run-skill review): default to a FRESH per-call repo
  // instance instead of a module-level singleton. Previously two createApp()
  // calls in the same Node process shared state — dogfood-run's runner.test.ts
  // bootstraps several apps back-to-back, and future POST-then-GET scenarios
  // would have observed cross-test contamination.
  repository: CollectionsRepository = createInMemoryCollectionsRepository(),
): void {
  app.post('/v1/collections', async (c) => {
    const body = await readCreateBody(c);
    const collection = repository.create(body);
    return c.json(collection, 201);
  });
}
