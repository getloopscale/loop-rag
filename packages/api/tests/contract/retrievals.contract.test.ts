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
import { RetrieverError, SUPPORTED_OPERATORS } from '@usetheo/rag/retrievers';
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
        content_type: 'text',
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

  it('5) 422 invalid_request for an unknown filter operator ($regex)', async () => {
    // M4: $nin is now accepted; the operator surface is gated solely by
    // MetadataFilterSchema (the shared lib contract), so an unknown op like
    // $regex is rejected at parse as invalid_request (no separate allow-list).
    const app = makeApp();
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'hello',
        collection_id: seedCollectionId,
        filter: { meta: { $regex: 'x' } },
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('invalid_request');
  });

  it('5b) 422 invalid_request — max_chunks_per_document out of range (0 / 51) (M10 /review XV-04)', async () => {
    const app = makeApp();
    for (const bad of [0, 51]) {
      const res = await app.request('/v1/retrievals', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: 'hello', collection_id: seedCollectionId, max_chunks_per_document: bad }),
      });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_request');
    }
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

  // ---- M4 filter parity ($ne/$nin/$or/$not) — nested to share makeApp/seedCollectionId ----
  async function post(filter: unknown): Promise<Response> {
    const app = makeApp();
    return app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'hello', collection_id: seedCollectionId, filter }),
    });
  }

  it('accepts $ne (no longer 422)', async () => {
    expect((await post({ color: { $ne: 'red' } })).status).toBe(200);
  });

  it('accepts $nin', async () => {
    expect((await post({ color: { $nin: ['red', 'blue'] } })).status).toBe(200);
  });

  it('accepts $or', async () => {
    expect((await post({ $or: [{ color: 'red' }, { color: 'blue' }] })).status).toBe(200);
  });

  it('accepts $not (condition-wrapper)', async () => {
    expect((await post({ $not: { color: 'archived' } })).status).toBe(200);
  });

  it('behavioral parity: every SUPPORTED_OPERATORS value is accepted over HTTP', async () => {
    // Parity is structural: the HTTP filter reuses the lib's MetadataFilterSchema
    // (single gate), so a representative filter using each lib-supported operator
    // must be accepted (200) over HTTP — proving HTTP surface == lib surface.
    const samples: Record<string, unknown> = {
      $eq: { a: { $eq: 'x' } },
      $ne: { a: { $ne: 'x' } },
      $gt: { a: { $gt: 1 } },
      $gte: { a: { $gte: 1 } },
      $lt: { a: { $lt: 1 } },
      $lte: { a: { $lte: 1 } },
      $in: { a: { $in: ['x'] } },
      $nin: { a: { $nin: ['x'] } },
      $and: { $and: [{ a: 'x' }] },
      $or: { $or: [{ a: 'x' }] },
      $not: { $not: { a: 'x' } },
    };
    for (const op of SUPPORTED_OPERATORS) {
      const res = await post(samples[op]);
      expect(res.status, `operator ${op} should be accepted`).toBe(200);
    }
  });

  it('still rejects a genuinely unsupported operator ($regex) with 422', async () => {
    expect((await post({ color: { $regex: 'x' } })).status).toBe(422);
  });

  it('rejects an unsupported op nested inside $not with 422 (EC-3)', async () => {
    expect((await post({ $not: { color: { $regex: 'x' } } })).status).toBe(422);
  });

  it('rejects an unsupported op nested inside $or with 422 (EC-3)', async () => {
    expect((await post({ $or: [{ color: { $regex: 'x' } }] })).status).toBe(422);
  });
});
