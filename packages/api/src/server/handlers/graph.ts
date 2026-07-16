/**
 * M10 — GraphRAG explorer READ endpoints (the graph the ingestion built, exposed for
 * visualization). Both are read-scoped (`rag:read`) + workspace-scoped (the caller's own
 * `workspace_id`), like `/v1/analytics` — a minted per-tenant dashboard key reaches them.
 *
 *   GET /v1/collections/{id}/graph?level=&limit=  → top-N entities by degree + edges among them
 *   GET /v1/collections/{id}/communities?level=   → communities with their report summary + members
 *
 * The graph is generated ONCE at ingestion (expensive LLM extraction) and persisted; these
 * endpoints only READ it (no schema change, no LLM cost). `limit` is bounded in the store so a
 * large graph stays renderable (top-N-by-degree, the pattern GraphRAG viz tools use for scale).
 */
import { createRoute, z as oz, type OpenAPIHono } from '@hono/zod-openapi';
import type { CommunityStore, GraphStore } from '@usetheo/rag/pipeline';

import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';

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

const communitySchema = oz.object({
  community_key: oz.string(),
  level: oz.number(),
  size: oz.number(),
  summary: oz.string().nullable(),
  member_names: oz.array(oz.string()),
});
const communitiesSchema = oz
  .object({ communities: oz.array(communitySchema) })
  .openapi('CollectionCommunities');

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
        level: oz.string().optional().openapi({ description: 'Leiden community level for node coloring (default 0).' }),
        limit: oz.string().optional().openapi({ description: 'Max nodes (top-N by degree; default 250, capped at 2000).' }),
      }),
    },
    responses: {
      200: { description: 'Top-N entity nodes + the edges among them.', content: { 'application/json': { schema: graphSchema } } },
      403: { description: 'INSUFFICIENT_SCOPE (rag:read required)', content: { 'application/json': { schema: orErr } } },
    },
  }),
  createRoute({
    method: 'get',
    path: '/v1/collections/{id}/communities',
    security: [{ bearerAuth: [] }],
    tags: ['graph'],
    request: {
      params: oz.object({ id: oz.string() }),
      query: oz.object({
        level: oz.string().optional().openapi({ description: 'Leiden community level (default 0).' }),
      }),
    },
    responses: {
      200: { description: 'Communities at the level with report summary + top members.', content: { 'application/json': { schema: communitiesSchema } } },
      403: { description: 'INSUFFICIENT_SCOPE (rag:read required)', content: { 'application/json': { schema: orErr } } },
    },
  }),
];

export interface GraphRoutesDeps {
  readonly graphStore: GraphStore;
  readonly communityStore: CommunityStore;
}

export function registerGraphRoutes(app: OpenAPIHono, deps: GraphRoutesDeps): void {
  for (const def of graphRouteDefs) app.openAPIRegistry.registerPath(def);

  app.get('/v1/collections/:id/graph', requireScopeOnPrincipal('rag:read'), async (c) => {
    const scope = { workspaceId: getPrincipal(c).workspaceId, collectionId: c.req.param('id') };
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

  app.get('/v1/collections/:id/communities', requireScopeOnPrincipal('rag:read'), async (c) => {
    const scope = { workspaceId: getPrincipal(c).workspaceId, collectionId: c.req.param('id') };
    const level = intParam(c.req.query('level'), 0, 100);
    const communities = await deps.communityStore.listCommunities(scope, { level });
    return c.json({
      communities: communities.map((x) => ({
        community_key: x.communityKey,
        level: x.level,
        size: x.size,
        summary: x.summary,
        member_names: x.memberNames,
      })),
    });
  });

  // M13 (theo-cloud) — the full community report (title + full_content + findings), for the
  // explorer's report drill-down. rag:read + workspace-scoped like the sibling reads. 404 when
  // the community has no generated report (report_sha null).
  app.get('/v1/collections/:id/communities/:key/report', requireScopeOnPrincipal('rag:read'), async (c) => {
    const scope = { workspaceId: getPrincipal(c).workspaceId, collectionId: c.req.param('id') };
    const level = intParam(c.req.query('level'), 0, 100);
    const report = await deps.communityStore.getCommunityReport(scope, c.req.param('key'), level);
    if (report === null) {
      return c.json({ error: 'report_not_found' }, 404);
    }
    return c.json({
      community_key: c.req.param('key'),
      title: report.title,
      summary: report.summary,
      full_content: report.fullContent,
      findings: report.findings,
    });
  });
}
