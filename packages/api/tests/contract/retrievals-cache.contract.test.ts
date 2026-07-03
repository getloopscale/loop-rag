/**
 * M9 T4.2 — exact retrieval-cache contract tests. Proves a second identical
 * retrieval is a cache HIT (retriever runs once), an epoch bump invalidates,
 * and a no-op cache disables caching.
 */
import { createMemoryCache, createNoopCache } from '@usetheo/rag/caches';
import type { ScoredChunk } from '@usetheo/rag/contract/chunk';
import type { RetrieveParams } from '@usetheo/rag/contract/retrieval';
import type { Retriever } from '@usetheo/rag/retrievers';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';

function spyRetriever(): { retriever: Retriever; retrieve: ReturnType<typeof vi.fn> } {
  const retrieve = vi.fn(async (params: RetrieveParams) => {
    const results: ScoredChunk[] = Array.from({ length: params.top_k }, (_, i) => ({
      id: `chk_${i}xxxxxxxxxxxxxxxxxxxxxxxx`,
      text: `Chunk ${i}`,
      score: 0.9 - i * 0.02,
      index: i,
      metadata: {},
      document_id: `doc_${i}`,
      document_name: 'seed.txt',
      document_metadata: {},
      links: {},
      content_type: 'text',
    }));
    return results;
  });
  return { retriever: { retrieve }, retrieve };
}

const ask = (body: unknown) =>
  ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) as const;

describe('POST /v1/retrievals — exact cache (M9 T4.2)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let colId: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    colId = (await collectionsRepo.create('default', { name: 'c', metadata: {} })).id;
  });

  it('a second identical retrieval is a cache hit (retriever runs once)', async () => {
    const { retriever, retrieve } = spyRetriever();
    const app = createApp({ collectionsRepository: collectionsRepo, retriever, cache: createMemoryCache() });
    const req = { query: 'find docs', collection_id: colId, top_k: 3, strategy: 'vector' };
    await app.request('/v1/retrievals', ask(req));
    await app.request('/v1/retrievals', ask(req));
    expect(retrieve).toHaveBeenCalledTimes(1);
  });

  it('an epoch bump invalidates the cached retrieval', async () => {
    const { retriever, retrieve } = spyRetriever();
    const app = createApp({ collectionsRepository: collectionsRepo, retriever, cache: createMemoryCache() });
    const req = { query: 'find docs', collection_id: colId, top_k: 3, strategy: 'vector' };
    await app.request('/v1/retrievals', ask(req));
    await collectionsRepo.bumpCacheEpoch('default', colId);
    await app.request('/v1/retrievals', ask(req));
    expect(retrieve).toHaveBeenCalledTimes(2);
  });

  it('a no-op cache disables caching (retriever runs every time)', async () => {
    const { retriever, retrieve } = spyRetriever();
    const app = createApp({ collectionsRepository: collectionsRepo, retriever, cache: createNoopCache() });
    const req = { query: 'find docs', collection_id: colId, top_k: 3, strategy: 'vector' };
    await app.request('/v1/retrievals', ask(req));
    await app.request('/v1/retrievals', ask(req));
    expect(retrieve).toHaveBeenCalledTimes(2);
  });
});
