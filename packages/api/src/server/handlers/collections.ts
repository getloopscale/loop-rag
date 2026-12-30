/**
 * `/v1/collections`: R4.1 minimal-slice handlers (POST + GET list + GET by_id + PATCH + DELETE).
 *
 * Body parsing is lax (minimal slice): missing body / wrong content-type
 * falls back to `{}` and still produces a valid Collection on POST/PATCH.
 *
 * 404 handling: GET/PATCH/DELETE by_id return `{ error: 'collection_not_found', id }`
 * with status 404 when the id is unknown to the repository.
 *
 * @see packages/api/ROADMAP.md § R4.1.1
 */
import { createRoute, z as oz, type OpenAPIHono } from '@hono/zod-openapi';
import { createId } from '@paralleldrive/cuid2';
import type { Context } from 'hono';
import type PgBoss from 'pg-boss';
import { z } from 'zod';

import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import type {
  CollectionsRepository,
  CreateCollectionInput,
  UpdateCollectionInput,
} from '../store/collections-store.js';
import type { TrashRepository } from '../store/trash.js';
import type { WebhookEndpointsRepository } from '../store/webhook-endpoints-store.js';
import { decodeListCursor } from '../store/list-cursor.js';
import { enqueueWebhookDelivery } from '../webhooks/webhook-enqueuer.js';

/**
 * R4.1.6 T5.1 — optional webhook emission deps. When provided,
 * POST/PATCH/DELETE emit `collection.*` events after DB write (best-effort
 * per ADR D3; failure logged, NOT re-thrown). When undefined, no emission
 * (backward compat with existing contract tests).
 */
export interface CollectionsWebhookDeps {
  readonly queue: Pick<PgBoss, 'send'>;
  readonly webhookRepo: Pick<WebhookEndpointsRepository, 'listActive' | 'recordDelivery' | 'stampEnqueued'>;
  readonly logger?: Pick<Console, 'warn'>;
}

export async function emitCollectionEvent(
  webhookDeps: CollectionsWebhookDeps | undefined,
  workspaceId: string,
  eventType: 'collection.created' | 'collection.updated' | 'collection.deleted',
  collectionName: string,
): Promise<void> {
  if (webhookDeps === undefined) return;
  try {
    await enqueueWebhookDelivery({
      queue: webhookDeps.queue,
      repo: webhookDeps.webhookRepo,
      workspaceId,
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

// DRY: shared helper (code review finding #78)
import { parseOffsetPagination, readJsonBody } from './_internal/helpers.js';

/** Zod schema for POST /v1/collections — strict rejects unknown fields (T1.4). */
const CreateCollectionSchema = z.object({
  name: z.string().min(1).max(64).optional(),
  description: z.string().max(2048).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
}).strict();

/** Zod schema for PATCH /v1/collections/:id — strict rejects unknown fields (T1.4). */
const UpdateCollectionSchema = z.object({
  name: z.string().min(1).max(64).nullable().optional(),
  description: z.string().max(2048).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
}).strict();

function notFound(c: Context, id: string): Response {
  return c.json({ error: 'collection_not_found', id }, 404);
}

// r4-api-openapi-public (D1 register-only / D2 security): OpenAPI route defs.
// Documentation-only — responses are NOT runtime-validated; handlers below are
// unchanged plain app.* routes. `{id}` form here; `:id` in the live handlers.
const oCollection = oz.object({
  id: oz.string(),
  name: oz.string().nullable(),
  description: oz.string().nullable(),
  metadata: oz.record(oz.string(), oz.unknown()),
  created_at: oz.string(),
}).passthrough();
const oErr = oz.object({ error: oz.string() }).passthrough();
const SEC = [{ bearerAuth: [] }];
const collectionsRouteDefs = [
  createRoute({
    method: 'post', path: '/v1/collections', security: SEC, tags: ['collections'],
    request: { body: { content: { 'application/json': { schema: oz.object({ name: oz.string().optional(), description: oz.string().max(2048).nullable().optional(), metadata: oz.record(oz.string(), oz.unknown()).optional() }) } } } },
    responses: {
      201: { description: 'Collection created', content: { 'application/json': { schema: oCollection } } },
      422: { description: 'Validation error', content: { 'application/json': { schema: oErr } } },
    },
  }),
  createRoute({
    method: 'get', path: '/v1/collections', security: SEC, tags: ['collections'],
    request: { query: oz.object({ limit: oz.string().optional(), offset: oz.string().optional(), cursor: oz.string().optional() }) },
    responses: { 200: { description: 'List of collections', content: { 'application/json': { schema: oz.object({ items: oz.array(oCollection), next_cursor: oz.string().nullable() }) } } }, 400: { description: 'Invalid cursor', content: { 'application/json': { schema: oz.object({ error: oz.string() }).passthrough() } } } },
  }),
  createRoute({
    method: 'get', path: '/v1/collections/{id}', security: SEC, tags: ['collections'],
    request: { params: oz.object({ id: oz.string() }) },
    responses: {
      200: { description: 'Collection', content: { 'application/json': { schema: oCollection } } },
      404: { description: 'Not found', content: { 'application/json': { schema: oErr } } },
    },
  }),
  createRoute({
    method: 'patch', path: '/v1/collections/{id}', security: SEC, tags: ['collections'],
    request: { params: oz.object({ id: oz.string() }), body: { content: { 'application/json': { schema: oz.object({ name: oz.string().nullable().optional(), description: oz.string().max(2048).nullable().optional(), metadata: oz.record(oz.string(), oz.unknown()).optional() }) } } } },
    responses: {
      200: { description: 'Updated collection', content: { 'application/json': { schema: oCollection } } },
      404: { description: 'Not found', content: { 'application/json': { schema: oErr } } },
      422: { description: 'Validation error', content: { 'application/json': { schema: oErr } } },
    },
  }),
  createRoute({
    method: 'delete', path: '/v1/collections/{id}', security: SEC, tags: ['collections'],
    request: { params: oz.object({ id: oz.string() }), query: oz.object({ permanent: oz.enum(['true', 'false']).optional() }) },
    responses: {
      204: { description: 'Deleted. It stays in the trash for 30 days, or is gone at once with permanent=true.' },
      404: { description: 'Not found', content: { 'application/json': { schema: oErr } } },
    },
  }),
];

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
  trash?: Pick<TrashRepository, 'deleteCollection'>,
): void {
  for (const def of collectionsRouteDefs) app.openAPIRegistry.registerPath(def);

  app.post('/v1/collections', requireScopeOnPrincipal('rag:write'), async (c) => {
    let body: CreateCollectionInput;
    try {
      body = await readJsonBody(c, CreateCollectionSchema) as CreateCollectionInput;
    } catch (err) {
      return c.json({ error: 'validation_error', details: (err as { zodErrors?: unknown }).zodErrors }, 422);
    }
    const collection = await repository.create(getPrincipal(c).workspaceId, body);
    await emitCollectionEvent(webhookDeps, getPrincipal(c).workspaceId, 'collection.created', collection.name ?? collection.id);
    return c.json(collection, 201);
  });

  app.get('/v1/collections', requireScopeOnPrincipal('rag:read'), async (c) => {
    const { limit, offset } = parseOffsetPagination(c.req.query('limit'), c.req.query('offset'));
    const workspaceId = getPrincipal(c).workspaceId;
    // Issue #110: page at the storage layer (newest-first) instead of loading every
    // collection into memory; total comes from a dedicated count so X-Total-Count is
    // still exact.
    const cursor = c.req.query('cursor');
    const after = cursor === undefined ? undefined : decodeListCursor(cursor);
    if (cursor !== undefined && after === undefined) {
      return c.json({ error: 'invalid_cursor', detail: 'send the next_cursor of the previous page' }, 400);
    }
    const [page, total] = await Promise.all([
      repository.listPage(workspaceId, { limit, offset, ...(after === undefined ? {} : { after }) }),
      repository.count(workspaceId),
    ]);
    c.header('X-Total-Count', String(total));
    return c.json(page, 200);
  });

  app.get('/v1/collections/:id', requireScopeOnPrincipal('rag:read'), async (c) => {
    const id = c.req.param('id');
    const collection = await repository.get(getPrincipal(c).workspaceId, id);
    if (collection === undefined) return notFound(c, id);
    return c.json(collection, 200);
  });

  app.patch('/v1/collections/:id', requireScopeOnPrincipal('rag:write'), async (c) => {
    const id = c.req.param('id');
    let body: UpdateCollectionInput;
    try {
      body = await readJsonBody(c, UpdateCollectionSchema) as UpdateCollectionInput;
    } catch (err) {
      return c.json({ error: 'validation_error', details: (err as { zodErrors?: unknown }).zodErrors }, 422);
    }
    const updated = await repository.update(getPrincipal(c).workspaceId, id, body);
    if (updated === undefined) return notFound(c, id);
    // M9 (review HIGH): a collection update can change the metadata schema that
    // filters validate against → bump the epoch so filter-keyed cached answers
    // are invalidated. Fail-soft: a bump failure never blocks the update.
    await repository.bumpCacheEpoch(getPrincipal(c).workspaceId, id).catch(() => undefined);
    await emitCollectionEvent(webhookDeps, getPrincipal(c).workspaceId, 'collection.updated', updated.name ?? id);
    return c.json(updated, 200);
  });

  app.delete('/v1/collections/:id', requireScopeOnPrincipal('rag:delete'), async (c) => {
    const id = c.req.param('id');
    const { workspaceId } = getPrincipal(c);
    const ok =
      trash === undefined || c.req.query('permanent') === 'true'
        ? await repository.delete(workspaceId, id)
        : await trash.deleteCollection(workspaceId, id);
    if (!ok) return notFound(c, id);
    await emitCollectionEvent(webhookDeps, getPrincipal(c).workspaceId, 'collection.deleted', id);
    return c.body(null, 204);
  });
}
