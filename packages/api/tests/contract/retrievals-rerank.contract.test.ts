/**
 * Contract tests — rerank on /v1/retrievals (r4-api-reranking T1.3).
 * In-memory collections + a stub retriever returning fixed chunks + a REORDERING
 * stub reranker (reverses order, sets rerank_score) — proves the handler applies
 * the reranker post-retrieve when rerank=true, and is a no-op when rerank=false.
 */
import type { ScoredChunk } from 'looprag-contract/chunk';
import type { Reranker } from 'looprag-core/rerankers';
import type { Retriever } from 'looprag-core/retrievers';
import { beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';

function chunk(id: string, score: number): ScoredChunk {
  return {
    id,
    text: `text ${id}`,
    score,
    index: 0,
    metadata: {},
    document_id: `doc_${id}`,
    document_name: 'd.txt',
    document_metadata: {},
    links: {},
    content_type: 'text',
  };
}

/** Stub retriever returning 3 fixed chunks in score order a>b>c. */
const fixedRetriever: Retriever = {
  retrieve: () => Promise.resolve([chunk('a', 0.9), chunk('b', 0.8), chunk('c', 0.7)]),
};

/** Reordering reranker: reverses + sets rerank_score; honors top_n. */
function reversingReranker(): Reranker {
  return {
    provider: 'test-reverse',
    model: 'x',
    rerank: (_q, chunks, opts) => {
      const reversed = [...chunks].reverse().map((ch, i) => ({ ...ch, rerank_score: 100 - i }));
      return Promise.resolve(opts?.top_n !== undefined ? reversed.slice(0, opts.top_n) : reversed);
    },
  };
}

interface RetrievalResponse {
  results: { id: string; score: number; rerank_score?: number }[];
}

describe('rerank on /v1/retrievals (r4-api-reranking T1.3)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let seedCollectionId: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    const created = await collectionsRepo.create('default', { name: 'seed', metadata: {} });
    seedCollectionId = created.id;
  });

  function makeApp(reranker?: Reranker) {
    return createApp({
      collectionsRepository: collectionsRepo,
      retriever: fixedRetriever,
      ...(reranker !== undefined ? { reranker } : {}),
    });
  }

  function post(app: ReturnType<typeof createApp>, body: Record<string, unknown>) {
    return app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: seedCollectionId, query: 'q', ...body }),
    });
  }

  it('test_retrievals_rerank_reorders_results', async () => {
    const app = makeApp(reversingReranker());
    const res = await post(app, { rerank: true });
    expect(res.status).toBe(200);
    const body = (await res.json()) as RetrievalResponse;
    expect(body.results.map((r) => r.id)).toEqual(['c', 'b', 'a']); // reversed
    expect(body.results[0]!.rerank_score).toBeDefined();
  });

  it('test_retrievals_rerank_false_unchanged', async () => {
    const app = makeApp(reversingReranker());
    const res = await post(app, { rerank: false });
    const body = (await res.json()) as RetrievalResponse;
    expect(body.results.map((r) => r.id)).toEqual(['a', 'b', 'c']); // original order
    expect(body.results[0]!.rerank_score).toBeUndefined();
  });

  it('test_retrievals_rerank_top_n_truncates', async () => {
    const app = makeApp(reversingReranker());
    const res = await post(app, { rerank: true, rerank_top_n: 2 });
    const body = (await res.json()) as RetrievalResponse;
    expect(body.results).toHaveLength(2);
    expect(body.results.map((r) => r.id)).toEqual(['c', 'b']);
  });

  it('test_retrievals_reranker_error_maps_503', async () => {
    const { RerankerError } = await import('looprag-core/rerankers');
    const throwing: Reranker = {
      provider: 't',
      model: 'x',
      rerank: () => Promise.reject(new RerankerError('boom', null, {})),
    };
    const app = makeApp(throwing);
    const res = await post(app, { rerank: true });
    expect(res.status).toBe(503);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'rerank_infra_error' });
  });

  it('test_retrievals_rerank_composes_with_hybrid', async () => {
    // EC-1: rerank re-scores whatever the dispatching retriever returned, regardless of strategy.
    const app = makeApp(reversingReranker());
    const res = await post(app, { strategy: 'hybrid', rerank: true });
    expect(res.status).toBe(200);
    const body = (await res.json()) as RetrievalResponse;
    expect(body.results.map((r) => r.id)).toEqual(['c', 'b', 'a']);
    expect(body.results[0]!.rerank_score).toBeDefined();
  });

  it('test_retrievals_rerank_top_n_larger_than_results_returns_all', async () => {
    // EC-2: rerank_top_n > retrieved count → all results, no error.
    const app = makeApp(reversingReranker());
    const res = await post(app, { rerank: true, rerank_top_n: 50 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as RetrievalResponse;
    expect(body.results).toHaveLength(3);
  });

  it('refuses to rerank when the server has no reranker, and not otherwise', async () => {
    const refused = await post(makeApp(), { rerank: true });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ error: 'reranker_not_configured' });
    expect((await post(makeApp(), {})).status).toBe(200);
  });
});
