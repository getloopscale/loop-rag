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
import { createId } from '@paralleldrive/cuid2';
import type { Context } from 'hono';
import type PgBoss from 'pg-boss';

import { enqueueWebhookDelivery } from '../_internal/webhook-enqueuer.js';
import type {
  CollectionsRepository,
  CreateCollectionInput,
  UpdateCollectionInput,
} from '../store/collections-store.js';
import type { WebhookEndpointsRepository } from '../store/webhook-endpoints-store.js';

/**
 * R4.1.6 T5.1 — optional webhook emission deps. When provided,
 * POST/PATCH/DELETE emit `collection.*` events after DB write (best-effort
 * per ADR D3; failure logged, NOT re-thrown). When undefined, no emission
 * (backward compat with existing contract tests).
 */
export interface CollectionsWebhookDeps {
  readonly queue: Pick<PgBoss, 'send'>;
  readonly webhookRepo: Pick<WebhookEndpointsRepository, 'listActive' | 'recordDelivery'>;
  readonly logger?: Pick<Console, 'warn'>;
}

async function emitCollectionEvent(
  webhookDeps: CollectionsWebhookDeps | undefined,
  eventType: 'collection.created' | 'collection.updated' | 'collection.deleted',
  collectionName: string,
): Promise<void> {
  if (webhookDeps === undefined) return;
  try {
    await enqueueWebhookDelivery({
      queue: webhookDeps.queue,
      repo: webhookDeps.webhookRepo,
      eventType,
      data: {
        collection: collectionName,
        occurred_at: new Date().toISOString(),
      },
      payloadIdGen: () => `evt_${createId()}`,
      logger: webhookDeps.logger,
    });
  } catch {
    // Best-effort per ADR D3 — collection handler MUST NOT fail because
    // webhook emission hiccupped. enqueueWebhookDelivery already logs
    // per-endpoint failures; this catch is for unexpected upfront errors
    // (e.g., listActive itself rejects).
  }
}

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
  webhookDeps?: CollectionsWebhookDeps,
): void {
  app.post('/v1/collections', async (c) => {
    const body = await readJsonBody<CreateCollectionInput>(c);
    const collection = await repository.create(body);
    await emitCollectionEvent(webhookDeps, 'collection.created', collection.name ?? collection.id);
    return c.json(collection, 201);
  });

  app.get('/v1/collections', async (c) => {
    const limitRaw = c.req.query('limit');
    const offsetRaw = c.req.query('offset');
    const limit = Math.min(Math.max(parseInt(limitRaw ?? '100', 10) || 100, 1), 1000);
    const offset = Math.max(parseInt(offsetRaw ?? '0', 10) || 0, 0);
    const all = await repository.list();
    const total = all.length;
    const items = all.slice(offset, offset + limit);
    c.header('X-Total-Count', String(total));
    return c.json({ items }, 200);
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
    await emitCollectionEvent(webhookDeps, 'collection.updated', updated.name ?? id);
    return c.json(updated, 200);
  });

  app.delete('/v1/collections/:id', async (c) => {
    const id = c.req.param('id');
    const ok = await repository.delete(id);
    if (!ok) return notFound(c, id);
    await emitCollectionEvent(webhookDeps, 'collection.deleted', id);
    return c.body(null, 204);
  });
}
