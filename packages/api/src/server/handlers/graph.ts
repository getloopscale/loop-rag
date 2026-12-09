/**
 * Entity-graph READ endpoint, exposed for visualization. Read-scoped (`rag:read`) +
 * workspace-scoped (the caller's own `workspace_id`), like `/v1/analytics` — a minted
 * per-tenant dashboard key reaches it.
 *
 *   GET /v1/collections/{id}/graph?level=&limit=  → top-N entities by degree + edges among them
 *
 * ROADMAP-v9 M2 (ADR 0009 / D6) — WHAT FEEDS THIS CHANGED. The graph is no longer built
 * by an extraction pipeline; that substrate is removed. It is now fed exclusively by the
 * always-on OKF wiki link stage, which writes `type='wiki_page'` nodes and `wiki_link`
 * edges. `listGraph` applies no `type` filter, so this endpoint keeps returning real data
 * in any wiki-using deployment — which is why it survives the excision while the two
 * sibling `/communities*` routes did not: their only producers are gone, so they could
 * only ever have answered with an empty list and a 404.
 *
 * `limit` is bounded in the store so a large graph stays renderable (top-N by degree).
 */
import { createRoute, z as oz, type OpenAPIHono } from '@hono/zod-openapi';
import type { GraphStore } from 'looprag-core/pipeline';

import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import type { CollectionsRepository } from '../store/collections-store.js';

const nodeSchema = oz.object({
  id: oz.string(),
  name: oz.string(),
  type: oz.string(),
  degree: oz.number(),
  community_key: oz.string().nullable(),
});
const edgeSchema = oz.object({ source: oz.string(), target: oz.string(), weight: oz.number() });
const graphSchema = oz
  .object({ nodes: oz.array(nodeSchema), edges: oz.array(edgeSchema) })
  .openapi('CollectionGraph');


const orErr = oz.object({ error: oz.string() }).passthrough();

/** Parse a non-negative int query param, clamped, with a default (never throws on garbage). */
function intParam(raw: string | undefined, def: number, max: number): number {
  if (raw === undefined || raw === '') return def;
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n) || n < 0) return def;
  return Math.min(n, max);
}

export const graphRouteDefs = [
  createRoute({
    method: 'get',
    path: '/v1/collections/{id}/graph',
    security: [{ bearerAuth: [] }],
    tags: ['graph'],
    request: {
      params: oz.object({ id: oz.string() }),
      query: oz.object({
        level: oz.string().optional().openapi({ description: 'Accepted but currently has NO effect: community levels are no longer computed (ROADMAP-v9 M2 / ADR 0009), so every node returns community_key: null regardless of this value. Retained as the seam a future wiki-owned graph store will use to express depth; removing and re-adding it would be two breaking changes where zero are needed.' }),
        limit: oz.string().optional().openapi({ description: 'Max nodes (top-N by degree; default 250, capped at 2000).' }),
      }),
    },
    responses: {
      200: { description: 'Top-N entity nodes + the edges among them.', content: { 'application/json': { schema: graphSchema } } },
      403: { description: 'INSUFFICIENT_SCOPE (rag:read required)', content: { 'application/json': { schema: orErr } } },
      404: { description: 'collection_not_found: no collection with this id in the caller workspace', content: { 'application/json': { schema: orErr } } },
    },
  }),
];

export interface GraphRoutesDeps {
  readonly graphStore: GraphStore;
  /** Looked up first, so an id outside the caller's workspace answers 404 like the other collection routes. */
  readonly collections: Pick<CollectionsRepository, 'get'>;
}

export function registerGraphRoutes(app: OpenAPIHono, deps: GraphRoutesDeps): void {
  for (const def of graphRouteDefs) app.openAPIRegistry.registerPath(def);

  app.get('/v1/collections/:id/graph', requireScopeOnPrincipal('rag:read'), async (c) => {
    const scope = { workspaceId: getPrincipal(c).workspaceId, collectionId: c.req.param('id') };
    if ((await deps.collections.get(scope.workspaceId, scope.collectionId)) === undefined) {
      return c.json({ error: 'collection_not_found', id: scope.collectionId }, 404);
    }
    const level = intParam(c.req.query('level'), 0, 100);
    const limit = intParam(c.req.query('limit'), 250, 2000);
    const view = await deps.graphStore.listGraph(scope, { level, limit });
    return c.json({
      nodes: view.nodes.map((n) => ({
        id: n.id,
        name: n.name,
        type: n.type,
        degree: n.degree,
        community_key: n.communityKey,
      })),
      edges: view.edges.map((e) => ({ source: e.source, target: e.target, weight: e.weight })),
    });
  });
}
