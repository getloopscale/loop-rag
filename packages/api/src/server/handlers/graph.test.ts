/**
 * GET /v1/collections/:id/graph is read-scoped (`rag:read`) + workspace-scoped (the
 * caller's own workspace), like /v1/analytics. The pages come from a stub (no DB), and the link
 * rules have their own tests in core.
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import type { LinkedPage } from 'looprag-core/pipeline';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../auth/auth-verifier.js';
import type { Collection, CollectionsRepository } from '../store/collections-store.js';
import type { WikiPagesReader } from '../store/wiki-pages.js';

import { registerGraphRoutes } from './graph.js';

interface Capture {
  scope?: { workspaceId: string; collectionId: string };
}

function stubPages(
  cap: Capture,
  pages: LinkedPage[] = [
    { id: 'p1', name: 'start.md', links: [{ kind: 'name', target: 'one' }, { kind: 'name', target: 'later' }] },
    { id: 'p2', name: 'one.md', links: [{ kind: 'path', target: 'start.md' }] },
  ],
): WikiPagesReader {
  return {
    list: (workspaceId, collectionId) => {
      cap.scope = { workspaceId, collectionId };
      return Promise.resolve(pages);
    },
  };
}

/** Collections the stub repository knows, as `workspace/id`. Every other pair is absent. */
const EXISTING = new Set(['ws-caller/col_1', 'ws-caller/col_empty', 'ws-caller/col_xyz', 'ws1/col_1', 'ws-other/col_theirs']);

const collections: Pick<CollectionsRepository, 'get'> = {
  get: (workspaceId, id) =>
    Promise.resolve(
      EXISTING.has(`${workspaceId}/${id}`)
        ? ({ id, name: id, workspaceId } as unknown as Collection)
        : undefined,
    ),
};

function appWith(principal: Principal, pages: WikiPagesReader) {
  const app = new OpenAPIHono<{ Variables: { principal: Principal } }>();
  app.use('*', async (c, next) => {
    c.set('principal', principal);
    await next();
  });
  registerGraphRoutes(app as unknown as OpenAPIHono, { pages, collections });
  return app;
}

const reader: Principal = { workspaceId: 'ws-caller', userId: 'u1', role: 'member', scopes: ['rag:read'] };
const writer: Principal = { workspaceId: 'ws1', userId: 'u1', role: 'member', scopes: ['rag:write'] };

describe('GET /v1/collections/:id/graph', () => {
  it('returns the pages and their links (snake_case) for a rag:read caller', async () => {
    const app = appWith(reader, stubPages({}));

    const res = await app.request('/v1/collections/col_1/graph');
    expect(res.status).toBe(200);
    const node = (id: string, name: string, degree: number) => ({ id, name, type: 'wiki_page', degree, community_key: null });
    expect(await res.json()).toEqual({
      nodes: [node('p1', 'start.md', 2), node('missing:later', 'later', 1), node('p2', 'one.md', 1)],
      // The two pages link to each other, and that is one line.
      edges: [
        { source: 'p1', target: 'p2', weight: 2 },
        { source: 'missing:later', target: 'p1', weight: 1 },
      ],
    });
  });

  it('returns an empty graph for a collection with no pages', async () => {
    const app = appWith(reader, stubPages({}, []));
    const res = await app.request('/v1/collections/col_empty/graph');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ nodes: [], edges: [] });
  });

  it('passes the caller workspace + path collection as the store scope', async () => {
    const cap: Capture = {};
    const app = appWith(reader, stubPages(cap));
    await app.request('/v1/collections/col_xyz/graph?level=1&limit=50');
    expect(cap.scope).toEqual({ workspaceId: 'ws-caller', collectionId: 'col_xyz' });
  });

  it('accepts limit=0 and returns an empty node set rather than a 500', async () => {
    const app = appWith(reader, stubPages({}));
    const res = await app.request('/v1/collections/col_1/graph?limit=0');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ nodes: [], edges: [] });
  });

  it('is 404 for a collection id the workspace does not have, and never reads the graph', async () => {
    const cap: Capture = {};
    const app = appWith(reader, stubPages(cap));

    const res = await app.request('/v1/collections/col_missing/graph');

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'collection_not_found', id: 'col_missing' });
    expect(cap.scope).toBeUndefined();
  });

  it("is 404 for another workspace's collection, and never reads the graph", async () => {
    const cap: Capture = {};
    const app = appWith(reader, stubPages(cap));

    const res = await app.request('/v1/collections/col_theirs/graph');

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'collection_not_found', id: 'col_theirs' });
    expect(cap.scope).toBeUndefined();
  });

  it('is 403 without rag:read', async () => {
    const app = appWith(writer, stubPages({}));
    const res = await app.request('/v1/collections/col_1/graph');
    expect(res.status).toBe(403);
  });
});

describe('the removed community routes', () => {
  it('GET /v1/collections/:id/communities is gone', async () => {
    const app = appWith(reader, stubPages({}));
    expect((await app.request('/v1/collections/col_1/communities')).status).toBe(404);
  });

  it('GET /v1/collections/:id/communities/:key/report is gone', async () => {
    const app = appWith(reader, stubPages({}));
    expect((await app.request('/v1/collections/col_1/communities/0:1/report')).status).toBe(404);
  });
});
