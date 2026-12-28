/**
 * The map of links between the wiki pages of a collection, for visualization. Read-scoped (`rag:read`) +
 * workspace-scoped (the caller's own `workspace_id`), like `/v1/analytics` — a minted
 * per-tenant dashboard key reaches it.
 *
 *   GET /v1/collections/{id}/graph?level=&limit=  → the pages with more links + the links among them
 *
 * The map is computed from the pages as they are now, on each read. It was a pair of tables that
 * the ingest worker added rows to, so a link that was removed, or a page that was deleted or
 * renamed, stayed on the map (#415). A link to a page nobody wrote yet is a node with its slug.
 */
import { createRoute, z as oz, type OpenAPIHono } from '@hono/zod-openapi';
import { resolveWikiLinks, type LinkedPage } from 'looprag-core/pipeline';

import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import type { CollectionsRepository } from '../store/collections-store.js';
import type { WikiPagesReader } from '../store/wiki-pages.js';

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
        level: oz.string().optional().openapi({ description: 'Accepted but currently has NO effect: community levels are no longer computed (ROADMAP-v9 M2 / ADR 0009), so every node returns community_key: null regardless of this value. Kept so that a request that sends it is still valid.' }),
        limit: oz.string().optional().openapi({ description: 'Max nodes (top-N by degree; default 250, capped at 2000).' }),
      }),
    },
    responses: {
      200: { description: 'The pages with more links and the links among them. A link to a page that does not exist is a node with the slug of that page.', content: { 'application/json': { schema: graphSchema } } },
      403: { description: 'INSUFFICIENT_SCOPE (rag:read required)', content: { 'application/json': { schema: orErr } } },
      404: { description: 'collection_not_found: no collection with this id in the caller workspace', content: { 'application/json': { schema: orErr } } },
    },
  }),
];

/** The nodes and links of the map: at most `limit` nodes, the ones with more links first. */
function linkMap(pages: readonly LinkedPage[], limit: number) {
  const { links, missing } = resolveWikiLinks(pages);
  const degree = new Map(pages.map((page) => [page.id, 0]));
  const edges = new Map<string, { source: string; target: string; weight: number }>();
  const absent = missing.map(({ from, target }) => ({ from, to: `missing:${target}`, name: target }));
  for (const { from, to } of [...links, ...absent]) {
    // Two pages that link to each other are one line on the map.
    const [source, target] = from < to ? [from, to] : [to, from];
    const pair = JSON.stringify([source, target]);
    const edge = edges.get(pair);
    if (edge !== undefined) {
      edge.weight += 1;
      continue;
    }
    edges.set(pair, { source, target, weight: 1 });
    for (const end of [from, to]) degree.set(end, (degree.get(end) ?? 0) + 1);
  }
  const names = new Map([...pages.map((page) => [page.id, page.name] as const), ...absent.map((m) => [m.to, m.name] as const)]);
  const nodes = [...names]
    .map(([id, name]) => ({ id, name, type: 'wiki_page', degree: degree.get(id) ?? 0, community_key: null }))
    .sort((a, b) => b.degree - a.degree || a.name.localeCompare(b.name))
    .slice(0, limit);
  const shown = new Set(nodes.map((node) => node.id));
  return { nodes, edges: [...edges.values()].filter((e) => shown.has(e.source) && shown.has(e.target)) };
}

export interface GraphRoutesDeps {
  readonly pages: WikiPagesReader;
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
    const limit = intParam(c.req.query('limit'), 250, 2000);
    return c.json(linkMap(await deps.pages.list(scope.workspaceId, scope.collectionId), limit));
  });
}
