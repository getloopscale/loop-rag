/**
 * Contract tests — corrective threading on /v1/answers + /v1/answers/stream
 * (M1 crag-corrective T3.1). Stub pipeline captures the opts passed to
 * answer()/answerStream(); CRAG behavior is proven at the core level
 * (pipeline/_internal/corrective-retrieve.test.ts).
 */
import type { Answer } from 'looprag-contract/answer';
import type { AnswerOptions, Pipeline } from 'looprag-core/pipeline';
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

describe('corrective threading on /v1/answers (+ stream) (M1 T3.1)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let seedCollectionId: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    const created = await collectionsRepo.create('default', { name: 'seed', metadata: {} });
    seedCollectionId = created.id;
  });

  it('test_answers_corrective_threads_to_pipeline', async () => {
    const { pipeline, answerOpts } = capturingPipeline();
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId, corrective: true }),
    });
    expect(res.status).toBe(200);
    expect(answerOpts[0]!.corrective).toBe(true);
  });

  it('test_answers_corrective_default_off', async () => {
    const { pipeline, answerOpts } = capturingPipeline();
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId }),
    });
    expect(res.status).toBe(200);
    expect(answerOpts[0]!.corrective).toBe(false);
  });

  it('test_answers_stream_corrective_threads', async () => {
    const { pipeline, streamOpts } = capturingPipeline();
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline });
    const res = await app.request('/v1/answers/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId, corrective: true }),
    });
    await res.text();
    expect(streamOpts[0]!.corrective).toBe(true);
  });
});
