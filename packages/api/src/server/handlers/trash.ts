/** The trash of a workspace: list what was deleted, bring an item back or remove it for good (#345). */
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';

import { enqueueIngestJob } from '../ingest/resolve-ingest.js';
import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import type { CollectionsRepository } from '../store/collections-store.js';
import type { TrashRepository } from '../store/trash.js';

import { parseOffsetPagination } from './_internal/helpers.js';
import { emitCollectionEvent, type CollectionsWebhookDeps } from './collections.js';
import { queueUnavailable, type DocumentsRoutesDeps } from './documents-ingest-shared.js';

const security = [{ bearerAuth: [] }];
const problem = z.object({ error: z.string() }).passthrough();
const itemSchema = z.object({
  id: z.string(),
  kind: z.enum(['page', 'collection']),
  name: z.string().nullable(),
  collection_id: z.string().nullable(),
  deleted_at: z.string(),
  expires_at: z.string(),
});
const json = <T extends z.ZodType>(description: string, schema: T) => ({
  description,
  content: { 'application/json': { schema } },
});
const params = z.object({ id: z.string() });

const routes = [
  createRoute({
    method: 'get', path: '/v1/trash', security, tags: ['trash'],
    request: { query: z.object({ limit: z.string().optional(), offset: z.string().optional() }) },
    responses: {
      200: json(
        'What was deleted, the last first. The documents deleted with a collection come back with it and are not listed.',
        z.object({ items: z.array(itemSchema), has_more: z.boolean() }),
      ),
    },
  }),
  createRoute({
    method: 'post', path: '/v1/trash/{id}/restore', security, tags: ['trash'],
    request: { params },
    responses: {
      200: json('The item is back', itemSchema),
      404: json('It is not in the trash', problem),
      409: json('The collection of the page is in the trash, or another collection has the name', problem),
      503: json('Queue unavailable', problem),
    },
  }),
  createRoute({
    method: 'delete', path: '/v1/trash/{id}', security, tags: ['trash'],
    request: { params },
    responses: { 204: { description: 'Removed for good' }, 404: json('It is not in the trash', problem) },
  }),
];

export interface TrashRoutesDeps extends DocumentsRoutesDeps {
  /** Absent without a database: then a deletion is final, and the trash does not exist. */
  readonly trash?: TrashRepository | undefined;
  readonly collectionsRepository: CollectionsRepository;
  readonly webhooks?: CollectionsWebhookDeps | undefined;
}

export function registerTrashRoutes(app: OpenAPIHono, deps: TrashRoutesDeps): void {
  for (const route of routes) app.openAPIRegistry.registerPath(route);
  const { trash } = deps;
  if (trash === undefined) return;

  app.get('/v1/trash', requireScopeOnPrincipal('rag:read'), async (c) => {
    const { limit, offset } = parseOffsetPagination(c.req.query('limit'), c.req.query('offset'));
    const items = await trash.list(getPrincipal(c).workspaceId, { limit: limit + 1, offset });
    return c.json({ items: items.slice(0, limit), has_more: items.length > limit }, 200);
  });

  app.post('/v1/trash/:id/restore', requireScopeOnPrincipal('rag:write'), async (c) => {
    if (deps.queue === undefined) return queueUnavailable(c);
    const { workspaceId } = getPrincipal(c);
    const restored = await trash.restore(workspaceId, c.req.param('id'));
    if (restored.outcome === 'not_found') return c.json({ error: 'not_in_trash' }, 404);
    if (restored.outcome === 'collection_deleted') {
      return c.json(
        { error: 'collection_in_trash', collection_id: restored.collection_id, detail: 'restore the collection first' },
        409,
      );
    }
    if (restored.outcome === 'name_taken') {
      return c.json(
        { error: 'name_taken', name: restored.name, detail: 'another collection has this name; rename it first' },
        409,
      );
    }

    for (const id of restored.unindexed) {
      // What the interrupted job left behind would be there twice.
      await deps.chunksRepository?.deleteByDocumentId(workspaceId, id);
      const document = await deps.repository.get(workspaceId, id);
      if (document !== undefined) await enqueueIngestJob(workspaceId, deps.queue, deps.repository, document);
    }
    const { item } = restored;
    if (item.kind === 'collection') {
      await emitCollectionEvent(deps.webhooks, workspaceId, 'collection.updated', item.name ?? item.id);
    } else if (item.collection_id !== null) {
      await deps.collectionsRepository.bumpCacheEpoch(workspaceId, item.collection_id);
    }
    return c.json(item, 200);
  });

  app.delete('/v1/trash/:id', requireScopeOnPrincipal('rag:delete'), async (c) => {
    const removed = await trash.remove(getPrincipal(c).workspaceId, c.req.param('id'));
    return removed ? c.body(null, 204) : c.json({ error: 'not_in_trash' }, 404);
  });
}
