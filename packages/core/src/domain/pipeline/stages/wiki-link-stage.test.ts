import { describe, expect, it, vi } from 'vitest';

import type { GraphStore } from '../../graph-store/graph-store.js';
import { wikiLinkStage } from './wiki-link-stage.js';

function fakeGraphStore() {
  const entities = new Map<string, string>(); // normalizedName -> id
  const edges: { src: string; dst: string; description: string }[] = [];
  const store = {
    async upsertEntities(_scope: unknown, ents: readonly { normalizedName: string }[]) {
      const map = new Map<string, string>();
      for (const e of ents) {
        if (!entities.has(e.normalizedName)) entities.set(e.normalizedName, `id-${e.normalizedName}`);
        map.set(e.normalizedName, entities.get(e.normalizedName)!);
      }
      return map;
    },
    async upsertEdges(_scope: unknown, es: readonly { srcEntityId: string; dstEntityId: string; description?: string }[]) {
      for (const e of es) edges.push({ src: e.srcEntityId, dst: e.dstEntityId, description: e.description ?? '' });
      return es.length;
    },
    countByWorkspace: vi.fn(),
    listGraph: vi.fn(),
  } as unknown as GraphStore;
  return { store, entities, edges };
}

function fakePool(docRow: Record<string, unknown> | null, chunkId = 'chunk-1') {
  return {
    query: vi.fn(async (sql: string) => {
      if (sql.includes('FROM documents')) return { rows: docRow ? [docRow] : [] };
      if (sql.includes('FROM chunks')) return { rows: [{ id: chunkId }] };
      return { rows: [] };
    }),
  } as never;
}

describe('wikiLinkStage', () => {
  it('upserts a wiki_page node for the page + each link target, and one wiki_link edge per resolved link', async () => {
    const gs = fakeGraphStore();
    const pool = fakePool({
      name: 'Overview',
      workspace_id: 'ws1',
      collection_id: 'col1',
      metadata: { raw_content: 'Start here: [[customers]] and [Orders](/pages/orders.md).' },
    });
    const res = await wikiLinkStage({ pool, graphStore: gs.store }, { doc_id: 'doc1' });
    expect([...gs.entities.keys()].sort()).toEqual(['customers', 'orders', 'overview']);
    expect(gs.edges).toHaveLength(2);
    expect(gs.edges.every((e) => e.description === 'wiki_link')).toBe(true);
    expect(gs.edges.every((e) => e.src === 'id-overview')).toBe(true);
    expect(res.edge_count).toBe(2);
  });

  it('creates the page node but no edges when the page has no links', async () => {
    const gs = fakeGraphStore();
    const pool = fakePool({ name: 'Lonely', workspace_id: 'ws1', collection_id: 'col1', metadata: { raw_content: 'no links here' } });
    const res = await wikiLinkStage({ pool, graphStore: gs.store }, { doc_id: 'doc2' });
    expect([...gs.entities.keys()]).toEqual(['lonely']);
    expect(gs.edges).toHaveLength(0);
    expect(res.edge_count).toBe(0);
  });

  it('is a no-op when the document is missing', async () => {
    const gs = fakeGraphStore();
    const pool = fakePool(null);
    const res = await wikiLinkStage({ pool, graphStore: gs.store }, { doc_id: 'ghost' });
    expect(gs.entities.size).toBe(0);
    expect(res).toEqual({ node_count: 0, edge_count: 0 });
  });

  // The console keeps an empty wiki folder visible with a `<folder>/.keep` page. It is a marker,
  // not a page, so it must not become a graph node (#273).
  it('adds no node for a folder marker page', async () => {
    const gs = fakeGraphStore();
    const pool = fakePool({ name: 'acceptance-folder/.keep', workspace_id: 'ws1', collection_id: 'col1', metadata: { raw_content: '' } });

    const res = await wikiLinkStage({ pool, graphStore: gs.store }, { doc_id: 'doc-keep' });

    expect(gs.entities.size).toBe(0);
    expect(res).toEqual({ node_count: 0, edge_count: 0 });
  });
});
