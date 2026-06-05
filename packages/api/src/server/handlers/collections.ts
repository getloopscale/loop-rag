/**
 * `/v1/collections` — R4.1 slice mínimo handlers (POST + GET list + GET by_id + PATCH + DELETE).
 *
 * Body parsing is lax (slice mínimo): missing body / wrong content-type
 * falls back to `{}` and still produces a valid Collection on POST/PATCH.
 *
 * 404 handling: GET/PATCH/DELETE by_id return `{ error: 'collection_not_found', id }`
 * with status 404 when the id is unknown to the repository.
 *
 * @see packages/api/ROADMAP.md § R4.1.1
 */
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';

import type {
  CollectionsRepository,
  CreateCollectionInput,
  UpdateCollectionInput,
} from '../store/collections-store.js';

async function readJsonBody<T extends object>(c: Context): Promise<T> {
  try {
    const parsed = (await c.req.json()) as unknown;
    if (parsed && typeof parsed === 'object') {
      return parsed as T;
    }
  } catch {
    // Missing body or non-JSON content-type — slice mínimo is lax.
  }
  return {} as T;
}

function notFound(c: Context, id: string): Response {
  return c.json({ error: 'collection_not_found', id }, 404);
}

/**
 * F-arch-5 absorbed: repository is now REQUIRED — no default. The
 * composition root (createApp in app.ts) is the single place that
 * decides which CollectionsRepository implementation to wire. A
 * default factory call here would create a hidden DIP bypass and a
 * silent module-level singleton that contradicts F-dom-1's per-call
 * isolation rule. Callers that test the handler directly must pass
 * `createInMemoryCollectionsRepository()` explicitly.
 */
export function registerCollectionsRoutes(
  app: OpenAPIHono,
  repository: CollectionsRepository,
): void {
  app.post('/v1/collections', async (c) => {
    const body = await readJsonBody<CreateCollectionInput>(c);
    const collection = await repository.create(body);
    return c.json(collection, 201);
  });

  app.get('/v1/collections', async (c) => {
    return c.json({ items: await repository.list() }, 200);
  });

  app.get('/v1/collections/:id', async (c) => {
    const id = c.req.param('id');
    const collection = await repository.get(id);
    if (collection === undefined) return notFound(c, id);
    return c.json(collection, 200);
  });

  app.patch('/v1/collections/:id', async (c) => {
    const id = c.req.param('id');
    const body = await readJsonBody<UpdateCollectionInput>(c);
    const updated = await repository.update(id, body);
    if (updated === undefined) return notFound(c, id);
    return c.json(updated, 200);
  });

  app.delete('/v1/collections/:id', async (c) => {
    const id = c.req.param('id');
    const ok = await repository.delete(id);
    if (!ok) return notFound(c, id);
    return c.body(null, 204);
  });
}
