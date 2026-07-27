/**
 * GET /v1/collections/:id/graph is read-scoped (`rag:read`) + workspace-scoped (the
 * caller's own workspace), like /v1/analytics. It READS the persisted entity graph —
 * which, since ROADMAP-v9 M2 (ADR 0009), is fed exclusively by the always-on OKF wiki
 * link stage. These tests inject a stub store (no DB) and assert: the rag:read gate,
 * that the workspace+collection scope reaches the store, and the JSON mapping.
 *
 * The two /communities* sibling routes were removed with their producers (D6); their
 * tests went with them. A removed route is deliberately indistinguishable from one that
 * never existed, so the surviving assertion is simply that they 404.
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import type { GraphStore } from '@usetheo/rag/pipeline';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../auth/auth-verifier.js';
import { registerGraphRoutes } from './graph.js';

interface Capture {
  scope?: { workspaceId: string; collectionId: string };
  opts?: { level: number; limit?: number };
}

/**
 * A stub of the `GraphStore` port. `countByWorkspace` / `getCachedExtraction` /
 * `putCachedExtraction` still have to be implemented here because the port still
 * declares them; T2.4 narrows the interface to three members and drops them from
 * this stub, at which point the literal itself asserts the port's shape.
 */
function stubGraphStore(
  cap: Capture,
  nodes: { id: string; name: string; type: string; degree: number; communityKey: string | null }[] = [
    { id: 'e1', name: 'Alice', type: 'wiki_page', degree: 3, communityKey: null },
  ],
): GraphStore {
  return {
    upsertEntities: () => Promise.resolve(new Map()),
    upsertEdges: () => Promise.resolve(0),
    countByWorkspace: () => Promise.resolve({ entities: 0, edges: 0 }),
    getCachedExtraction: () => Promise.resolve(null),
    putCachedExtraction: () => Promise.resolve(),
    listGraph: (scope, opts) => {
      cap.scope = scope;
      cap.opts = opts;
      return Promise.resolve({
        nodes,
        edges: nodes.length > 0 ? [{ source: 'e1', target: 'e2', weight: 2 }] : [],
      });
    },
  };
}

function appWith(principal: Principal, graphStore: GraphStore) {
  const app = new OpenAPIHono<{ Variables: { principal: Principal } }>();
  app.use('*', async (c, next) => {
    c.set('principal', principal);
    await next();
  });
  registerGraphRoutes(app as unknown as OpenAPIHono, { graphStore });
  return app;
}

const reader: Principal = { workspaceId: 'ws-caller', userId: 'u1', role: 'member', scopes: ['rag:read'] };
const writer: Principal = { workspaceId: 'ws1', userId: 'u1', role: 'member', scopes: ['rag:write'] };

describe('GET /v1/collections/:id/graph', () => {
  it('returns the wiki link-graph nodes + edges (snake_case) for a rag:read caller', async () => {
    const cap: Capture = {};
    const app = appWith(reader, stubGraphStore(cap));

    const res = await app.request('/v1/collections/col_1/graph');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      nodes: { id: string; type: string; community_key: string | null }[];
      edges: { source: string; weight: number }[];
    };
    expect(body.nodes[0]!.id).toBe('e1');
    expect(body.nodes[0]!.type).toBe('wiki_page');
    // Nothing writes graph_communities any more, so the key is always null (EC-8).
    expect(body.nodes[0]!.community_key).toBeNull();
    expect(body.edges[0]!.source).toBe('e1');
  });

  it('returns an empty graph for a collection with no entities', async () => {
    const app = appWith(reader, stubGraphStore({}, []));
    const res = await app.request('/v1/collections/col_empty/graph');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ nodes: [], edges: [] });
  });

  it('passes the caller workspace + path collection as the store scope', async () => {
    const cap: Capture = {};
    const app = appWith(reader, stubGraphStore(cap));
    await app.request('/v1/collections/col_xyz/graph?level=1&limit=50');
    expect(cap.scope).toEqual({ workspaceId: 'ws-caller', collectionId: 'col_xyz' });
    expect(cap.opts).toEqual({ level: 1, limit: 50 });
  });

  it('accepts limit=0 and returns an empty node set rather than a 500', async () => {
    // EC-13: intParam's non-negative check lets 0 through to a literal `LIMIT 0`.
    const cap: Capture = {};
    const app = appWith(reader, stubGraphStore(cap, []));
    const res = await app.request('/v1/collections/col_1/graph?limit=0');
    expect(res.status).toBe(200);
    expect(cap.opts).toEqual({ level: 0, limit: 0 });
    expect(await res.json()).toEqual({ nodes: [], edges: [] });
  });

  it('is 403 without rag:read', async () => {
    const app = appWith(writer, stubGraphStore({}));
    const res = await app.request('/v1/collections/col_1/graph');
    expect(res.status).toBe(403);
  });
});

describe('the removed community routes', () => {
  it('GET /v1/collections/:id/communities is gone', async () => {
    const app = appWith(reader, stubGraphStore({}));
    expect((await app.request('/v1/collections/col_1/communities')).status).toBe(404);
  });

  it('GET /v1/collections/:id/communities/:key/report is gone', async () => {
    const app = appWith(reader, stubGraphStore({}));
    expect((await app.request('/v1/collections/col_1/communities/0:1/report')).status).toBe(404);
  });
});
