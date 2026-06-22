/**
 * R4.1.4 T2.1 + T3.1 — contract tests for POST /v1/retrievals.
 *
 * Plan: knowledge-base/plans/r4-api-retrievals-plan.md v1.0
 * /review absorption (2026-06-07 fix-iteration) extends the 8 baseline
 * tests to 16, closing F-api-5 (5 untested error paths) + F-xval-3 (EC-3
 * embedder failure → 503) + F-api-2 (response shape includes trace_id):
 *   1.  200 happy path with stub retriever (+ trace_id presence)
 *   2.  strategy=keyword dispatches 200 (501 gate removed — r4-api-hybrid-retrieval)
 *   3.  strategy=hybrid dispatches 200 (501 gate removed — r4-api-hybrid-retrieval)
 *   4.  400 empty query
 *   4b. EC-2: 400 whitespace-only query
 *   5.  422 unsupported operator ($nin narrowed by 7-op MVP)
 *   6.  404 collection_not_found
 *   7.  EC-4: 422 invalid_collection_id (empty string)
 *   8.  F-api-5: 400 invalid_json (malformed body)
 *   9.  F-api-5: 422 invalid_request — top_k out of range (51)
 *   10. F-api-5: 422 invalid_request — unknown strategy
 *   11. F-api-5: 422 invalid_request — strict-key rejection (extra top-level key)
 *   12. F-api-3: 422 invalid_request — filter value-shape mismatch ($gt:"string")
 *   13. F-xval-3: 503 embedder_unavailable + Retry-After on EmbedderError
 *   14. F-api-4: 503 retrieval_infra_error + Retry-After on dim-mismatch
 *   15. F-api-4: 422 retrieval_failed (client-shaped RetrieverError)
 *
 * Strategy: createApp({collectionsRepository, retriever, embedder}) uses
 * test seams — in-memory collections + stub retriever + stub embedder.
 * No real DB needed for contract tests.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createStubEmbedder } from '@usetheo/rag/embedders';
import { EmbedderError } from '@usetheo/rag/embedders';
import { RetrieverError } from '@usetheo/rag/retrievers';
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

function makeThrowingRetriever(err: Error): Retriever {
  return {
    retrieve: vi.fn(async () => {
      throw err;
    }),
  };
}

describe('POST /v1/retrievals (R4.1.4 T2.1+T3.1)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let seedCollectionId: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    // dev-mode contract tests run under the 'default' workspace.
    const created = await collectionsRepo.create('default', { name: 'seed', metadata: {} });
    seedCollectionId = created.id;
  });

  function makeApp(overrideRetriever?: Retriever) {
    return createApp({
      collectionsRepository: collectionsRepo,
      retriever: overrideRetriever ?? makeStubRetriever(),
      embedder: createStubEmbedder({ dimensions: 1536 }),
    });
  }

  it('1) 200 happy path returns trace_id + results array', async () => {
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
    const body = (await res.json()) as { trace_id: string; results: unknown[] };
    expect(body.results.length).toBe(5);
    expect(body.trace_id).toMatch(/^trc_[a-z0-9]+$/);
  });

  it('2) strategy=keyword dispatches (200, no longer 501) — r4-api-hybrid-retrieval', async () => {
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
    // The 501 strategy gate is removed; the handler now routes keyword to the
    // injected retriever (the dispatching retriever in production).
    expect(res.status).toBe(200);
    const body = (await res.json()) as { trace_id: string; results: unknown[] };
    expect(Array.isArray(body.results)).toBe(true);
  });

  it('3) strategy=hybrid dispatches (200, no longer 501) — r4-api-hybrid-retrieval', async () => {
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
    expect(res.status).toBe(200);
    const body = (await res.json()) as { trace_id: string; results: unknown[] };
    expect(Array.isArray(body.results)).toBe(true);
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

  it('8) F-api-5 — 400 invalid_json (malformed body)', async () => {
    const app = makeApp();
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{ not valid json',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('invalid_json');
  });

  it('9) F-api-5 — 422 invalid_request when top_k > 50', async () => {
    const app = makeApp();
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'hi',
        collection_id: seedCollectionId,
        top_k: 51,
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; path: string };
    expect(body.error).toBe('invalid_request');
    expect(body.path).toBe('top_k');
  });

  it('10) F-api-5 — 422 invalid_request on unknown strategy', async () => {
    const app = makeApp();
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'hi',
        collection_id: seedCollectionId,
        strategy: 'esoteric',
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; path: string };
    expect(body.error).toBe('invalid_request');
    expect(body.path).toBe('strategy');
  });

  it('11) F-api-5 — 422 invalid_request rejects unknown top-level key (strict)', async () => {
    const app = makeApp();
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'hi',
        collection_id: seedCollectionId,
        unexpected_field: 42,
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('invalid_request');
  });

  it('12) F-api-3 — 422 invalid_request on filter value-shape mismatch ($gt:"string")', async () => {
    const app = makeApp();
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'hi',
        collection_id: seedCollectionId,
        filter: { age: { $gt: 'not-a-number' } },
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; path: string };
    expect(body.error).toBe('invalid_request');
    // Path should reach into the filter (e.g., 'filter.age.$gt')
    expect(body.path).toContain('filter');
  });

  it('13) F-xval-3 — 503 embedder_unavailable + Retry-After on EmbedderError', async () => {
    const throwingRetriever = makeThrowingRetriever(
      new EmbedderError('OpenAI rate limit (429)', null, { provider: 'openai' }),
    );
    const app = makeApp(throwingRetriever);
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'hi',
        collection_id: seedCollectionId,
      }),
    });
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('5');
    const body = (await res.json()) as { error: string; detail: string };
    expect(body.error).toBe('embedder_unavailable');
    expect(body.detail).toContain('rate limit');
  });

  it('14) F-api-4 — 503 retrieval_infra_error + Retry-After on dim-mismatch RetrieverError', async () => {
    const throwingRetriever = makeThrowingRetriever(
      new RetrieverError('embedder dimensions do not match schema', null, {
        expected: 1536,
        actual: 512,
      }),
    );
    const app = makeApp(throwingRetriever);
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'hi',
        collection_id: seedCollectionId,
      }),
    });
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('5');
    const body = (await res.json()) as { error: string; detail: string };
    expect(body.error).toBe('retrieval_infra_error');
  });

  it('15) F-api-4 — 422 retrieval_failed on client-shaped RetrieverError', async () => {
    const throwingRetriever = makeThrowingRetriever(
      new RetrieverError('filter node must be an object'),
    );
    const app = makeApp(throwingRetriever);
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'hi',
        collection_id: seedCollectionId,
      }),
    });
    expect(res.status).toBe(422);
    expect(res.headers.get('Retry-After')).toBeNull();
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('retrieval_failed');
  });
});
