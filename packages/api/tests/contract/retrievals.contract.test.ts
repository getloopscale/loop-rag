/**
 * R4.1.4 T2.1 + T3.1 — contract tests for POST /v1/retrievals.
 *
 * Plan: knowledge-base/plans/r4-api-retrievals-plan.md v1.0
 * Tests the 8 error/happy paths the handler must satisfy:
 *   1. 200 happy path with stub retriever
 *   2. 501 strategy=keyword
 *   3. 501 strategy=hybrid
 *   4. 400 empty query
 *   4b EC-2: 400 whitespace-only query
 *   5. 422 unsupported operator
 *   6. 404 collection_not_found
 *   7. EC-4: 422 invalid_collection_id (empty string)
 *
 * Strategy: createApp({collectionsRepository, retriever, embedder}) uses
 * test seams — in-memory collections + stub retriever + stub embedder.
 * No real DB needed for contract tests.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createStubEmbedder } from '@usetheo/rag/embedders';
import type { Retriever } from '@usetheo/rag/retrievers';
import type { ScoredChunk } from '@usetheo/rag/contract/chunk';
import type { RetrieveParams } from '@usetheo/rag/contract/retrieval';

import { createApp } from '../../src/server/app.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';

function makeStubRetriever(): Retriever {
  return {
    retrieve: vi.fn(async (params: RetrieveParams) => {
      const n = params.top_k;
      const results: ScoredChunk[] = Array.from({ length: n }, (_, i) => ({
        id: `chk_${i}xxxxxxxxxxxxxxxxxxxxxxxx`,
        text: `Chunk text ${i}`,
        score: 0.9 - i * 0.02,
        index: i,
        metadata: {},
        document_id: `doc_${i}`,
        document_name: 'seed-doc.txt',
        document_metadata: {},
        links: {},
      }));
      return results;
    }),
  };
}

describe('POST /v1/retrievals (R4.1.4 T2.1+T3.1)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let seedCollectionId: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    const created = await collectionsRepo.create({ name: 'seed', metadata: {} });
    seedCollectionId = created.id;
  });

  function makeApp() {
    return createApp({
      collectionsRepository: collectionsRepo,
      retriever: makeStubRetriever(),
      embedder: createStubEmbedder({ dimensions: 1536 }),
    });
  }

  it('1) 200 happy path returns results array', async () => {
    const app = makeApp();
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'hello world',
        strategy: 'vector',
        top_k: 5,
        collection_id: seedCollectionId,
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { results: unknown[] };
    expect(body.results.length).toBe(5);
  });

  it('2) 501 strategy=keyword', async () => {
    const app = makeApp();
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'hi',
        strategy: 'keyword',
        collection_id: seedCollectionId,
      }),
    });
    expect(res.status).toBe(501);
    const body = (await res.json()) as { error: string; strategy: string; available: string[] };
    expect(body.error).toBe('strategy_not_implemented');
    expect(body.strategy).toBe('keyword');
    expect(body.available).toEqual(['vector']);
  });

  it('3) 501 strategy=hybrid', async () => {
    const app = makeApp();
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'hi',
        strategy: 'hybrid',
        collection_id: seedCollectionId,
      }),
    });
    expect(res.status).toBe(501);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('strategy_not_implemented');
  });

  it('4) 400 empty query', async () => {
    const app = makeApp();
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: '',
        collection_id: seedCollectionId,
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('empty_query');
  });

  it('4b) EC-2 — 400 whitespace-only query', async () => {
    const app = makeApp();
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: '   \n\t  ',
        collection_id: seedCollectionId,
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('empty_query');
  });

  it('5) 422 unsupported operator', async () => {
    const app = makeApp();
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'hello',
        collection_id: seedCollectionId,
        filter: { meta: { $nin: ['x'] } },
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; operator: string };
    expect(body.error).toBe('unsupported_operator');
    expect(body.operator).toBe('$nin');
  });

  it('6) 404 collection_not_found', async () => {
    const app = makeApp();
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'hello',
        collection_id: 'col_unknown',
      }),
    });
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string; id: string };
    expect(body.error).toBe('collection_not_found');
    expect(body.id).toBe('col_unknown');
  });

  it('7) EC-4 — 422 invalid_collection_id (empty string)', async () => {
    const app = makeApp();
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'hello',
        collection_id: '',
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('invalid_collection_id');
  });
});
