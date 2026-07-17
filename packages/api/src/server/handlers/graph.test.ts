/**
 * M10 — GET /v1/collections/:id/graph + /communities are read-scoped (`rag:read`) +
 * workspace-scoped (the caller's own workspace), like /v1/analytics. They READ the persisted
 * graph for the GraphRAG explorer. These tests inject stub stores (no DB) and assert: the
 * rag:read gate, the workspace+collection scope reaches the store, and the JSON mapping.
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import type { CommunityStore, GraphStore } from '@usetheo/rag/pipeline';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../auth/auth-verifier.js';
import { registerGraphRoutes } from './graph.js';

interface Capture {
  scope?: { workspaceId: string; collectionId: string };
  opts?: { level: number; limit?: number };
}

function stubGraphStore(cap: Capture): GraphStore {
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
        nodes: [{ id: 'e1', name: 'Alice', type: 'person', degree: 3, communityKey: '0:1' }],
        edges: [{ source: 'e1', target: 'e2', weight: 2 }],
      });
    },
  };
}

function stubCommunityStore(cap: Capture): CommunityStore {
  return {
    replaceCommunities: () => Promise.resolve(0),
    countByWorkspace: () => Promise.resolve({ communities: 0 }),
    listCommunitiesForReport: () => Promise.resolve([]),
    getCachedReport: () => Promise.resolve(null),
    putCachedReport: () => Promise.resolve(),
    updateCommunityReport: () => Promise.resolve(),
    getCommunityReport: (scope, communityKey) => {
      cap.scope = scope;
      if (communityKey === '0:1') {
        return Promise.resolve({
          reportSha: 'sha1',
          title: 'The People Community',
          summary: 'A community about people',
          fullContent: '# The People Community\n\nAlice and Bob collaborate closely.',
          findings: [{ summary: 'Alice leads', explanation: 'She is the CTO.' }] as never,
          embedding: null,
        });
      }
      return Promise.resolve(null);
    },
    listCommunities: (scope, opts) => {
      cap.scope = scope;
      cap.opts = opts;
      return Promise.resolve([
        { communityKey: '0:1', level: 0, size: 5, summary: 'A community about people', memberNames: ['Alice', 'Bob'] },
      ]);
    },
  };
}

function appWith(principal: Principal, graphStore: GraphStore, communityStore: CommunityStore) {
  const app = new OpenAPIHono<{ Variables: { principal: Principal } }>();
  app.use('*', async (c, next) => {
    c.set('principal', principal);
    await next();
  });
  registerGraphRoutes(app as unknown as OpenAPIHono, { graphStore, communityStore });
  return app;
}

const reader: Principal = { workspaceId: 'ws-caller', userId: 'u1', role: 'member', scopes: ['rag:read'] };

describe('GET /v1/collections/:id/graph (M10)', () => {
  it('returns the mapped nodes + edges (snake_case) for a rag:read caller', async () => {
    const cap: Capture = {};
    const app = appWith(reader, stubGraphStore(cap), stubCommunityStore({}));

    const res = await app.request('/v1/collections/col_1/graph');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { nodes: { id: string; community_key: string | null }[]; edges: { source: string; weight: number }[] };
    expect(body.nodes[0]!.id).toBe('e1');
    expect(body.nodes[0]!.community_key).toBe('0:1'); // camel→snake mapping
    expect(body.edges[0]!.source).toBe('e1');
  });

  it('passes the caller workspace + path collection as the store scope', async () => {
    const cap: Capture = {};
    const app = appWith(reader, stubGraphStore(cap), stubCommunityStore({}));
    await app.request('/v1/collections/col_xyz/graph?level=1&limit=50');
    expect(cap.scope).toEqual({ workspaceId: 'ws-caller', collectionId: 'col_xyz' });
    expect(cap.opts).toEqual({ level: 1, limit: 50 });
  });

  it('is 403 without rag:read', async () => {
    const writer: Principal = { workspaceId: 'ws1', userId: 'u1', role: 'member', scopes: ['rag:write'] };
    const app = appWith(writer, stubGraphStore({}), stubCommunityStore({}));
    const res = await app.request('/v1/collections/col_1/graph');
    expect(res.status).toBe(403);
  });
});

describe('GET /v1/collections/:id/communities (M10)', () => {
  it('returns communities with report summary + members (snake_case), workspace-scoped', async () => {
    const cap: Capture = {};
    const app = appWith(reader, stubGraphStore({}), stubCommunityStore(cap));

    const res = await app.request('/v1/collections/col_1/communities?level=0');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { communities: { community_key: string; summary: string; member_names: string[] }[] };
    expect(body.communities[0]!.community_key).toBe('0:1');
    expect(body.communities[0]!.summary).toBe('A community about people');
    expect(body.communities[0]!.member_names).toEqual(['Alice', 'Bob']);
    expect(cap.scope).toEqual({ workspaceId: 'ws-caller', collectionId: 'col_1' });
  });

  it('is 403 without rag:read', async () => {
    const writer: Principal = { workspaceId: 'ws1', userId: 'u1', role: 'member', scopes: ['rag:write'] };
    const app = appWith(writer, stubGraphStore({}), stubCommunityStore({}));
    const res = await app.request('/v1/collections/col_1/communities');
    expect(res.status).toBe(403);
  });

  it('M13 — GET /communities/:key/report returns the full report + findings', async () => {
    const reader: Principal = { workspaceId: 'ws-r', userId: 'u1', role: 'member', scopes: ['rag:read'] };
    const app = appWith(reader, stubGraphStore({}), stubCommunityStore({}));
    const res = await app.request('/v1/collections/col_1/communities/0:1/report');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { title: string; full_content: string; findings: unknown[] };
    expect(body.title).toBe('The People Community');
    expect(body.full_content).toContain('Alice and Bob collaborate');
    expect(body.findings).toHaveLength(1);
  });

  it('M13 — report drill-down is 404 when the community has no generated report', async () => {
    const reader: Principal = { workspaceId: 'ws-r', userId: 'u1', role: 'member', scopes: ['rag:read'] };
    const app = appWith(reader, stubGraphStore({}), stubCommunityStore({}));
    const res = await app.request('/v1/collections/col_1/communities/9:9/report');
    expect(res.status).toBe(404);
  });

  it('M13 — report drill-down is 403 without rag:read', async () => {
    const writer: Principal = { workspaceId: 'ws1', userId: 'u1', role: 'member', scopes: ['rag:write'] };
    const app = appWith(writer, stubGraphStore({}), stubCommunityStore({}));
    const res = await app.request('/v1/collections/col_1/communities/0:1/report');
    expect(res.status).toBe(403);
  });
});
