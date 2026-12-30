/**
 * Contract tests — rerank threading on /v1/answers + /v1/answers/stream
 * (r4-api-reranking T1.2). In-memory collections + a stub pipeline that CAPTURES
 * the opts passed to answer()/answerStream() — proves the handler threads
 * rerank/rerank_top_n. Actual reordering is proven end-to-end in
 * reranking.integration.test.ts (real pipeline + reordering reranker).
 */
import type { Answer } from 'looprag-contract/answer';
import type { AnswerOptions, Pipeline } from 'looprag-core/pipeline';
import type { Reranker } from 'looprag-core/rerankers';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';

const BASE_ANSWER: Answer = {
  id: 'ans_abcdefghijklmnopqrstuvwx',
  status: 'completed',
  answer: 'answer',
  citations: [],
  retrieved_chunks: [],
  trace_id: 'trc_x',
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

/** The pipeline here is a double, so this one is never called. */
const reranker: Reranker = { provider: 'test', model: 'x', rerank: (_question, chunks) => Promise.resolve(chunks) };

/** Stub pipeline capturing the opts passed to answer()/answerStream(). */
function capturingPipeline(): { pipeline: Pipeline; answerOpts: AnswerOptions[]; streamOpts: AnswerOptions[] } {
  const answerOpts: AnswerOptions[] = [];
  const streamOpts: AnswerOptions[] = [];
  const pipeline = {
    ingest: vi.fn(),
    query: vi.fn(),
    answer: (_q: string, opts: AnswerOptions = {}) => {
      answerOpts.push(opts);
      return Promise.resolve(BASE_ANSWER);
    },
     
    async *answerStream(_q: string, opts: AnswerOptions = {}) {
      streamOpts.push(opts);
      yield { type: 'done' as const, outcome: 'answered' as const, has_sources: true, id: 'ans_x', trace_id: 'trc_x', created_at: '' };
    },
  } as unknown as Pipeline;
  return { pipeline, answerOpts, streamOpts };
}

describe('rerank threading on /v1/answers (+ stream) (r4-api-reranking T1.2)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let seedCollectionId: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    const created = await collectionsRepo.create('default', { name: 'seed', metadata: {} });
    seedCollectionId = created.id;
  });

  it('test_answers_rerank_threads_to_pipeline', async () => {
    const { pipeline, answerOpts } = capturingPipeline();
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline, reranker });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId, rerank: true, rerank_top_n: 3 }),
    });
    expect(res.status).toBe(200);
    expect(answerOpts).toHaveLength(1);
    expect(answerOpts[0]!.rerank).toBe(true);
    expect(answerOpts[0]!.rerank_top_n).toBe(3);
  });

  it('test_answers_rerank_false_not_threaded', async () => {
    const { pipeline, answerOpts } = capturingPipeline();
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline, reranker });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId }),
    });
    expect(res.status).toBe(200);
    expect(answerOpts[0]!.rerank).toBe(false);
  });

  it('test_answers_stream_rerank_threads_to_answerstream', async () => {
    const { pipeline, streamOpts } = capturingPipeline();
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline, reranker });
    const res = await app.request('/v1/answers/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId, rerank: true }),
    });
    await res.text(); // drain the SSE stream so the generator runs
    expect(streamOpts).toHaveLength(1);
    expect(streamOpts[0]!.rerank).toBe(true);
  });

  it('test_answers_reranker_error_maps_503', async () => {
    const { RerankerError } = await import('looprag-core/rerankers');
    const pipeline = {
      ingest: vi.fn(),
      query: vi.fn(),
      answer: () => Promise.reject(new RerankerError('model load failed', null, {})),
       
      async *answerStream() {
        yield { type: 'done' as const, outcome: 'answered' as const, has_sources: true, id: 'ans_x', trace_id: 'trc_x', created_at: '' };
      },
    } as unknown as Pipeline;
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline, reranker });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId, rerank: true }),
    });
    expect(res.status).toBe(503);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'rerank_infra_error' });
  });

  it('test_answers_stream_reranker_error_emits_rerank_infra_error_event', async () => {
    const { RerankerError } = await import('looprag-core/rerankers');
    const pipeline = {
      ingest: vi.fn(),
      query: vi.fn(),
      answer: vi.fn(),
       
      async *answerStream() {
        throw new RerankerError('model load failed', null, {});
      },
    } as unknown as Pipeline;
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline, reranker });
    const res = await app.request('/v1/answers/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId, rerank: true }),
    });
    const body = await res.text();
    expect(body).toContain('event: error');
    expect(body).toContain('rerank_infra_error');
  });

  it.each(['/v1/answers', '/v1/answers/stream'])('%s refuses to rerank when the server has no reranker (#365)', async (path) => {
    const { pipeline, answerOpts, streamOpts } = capturingPipeline();
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline });
    const res = await app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId, rerank: true }),
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: 'reranker_not_configured' });
    expect([...answerOpts, ...streamOpts]).toEqual([]);
  });
});
