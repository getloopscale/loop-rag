/**
 * Contract tests — self_check threading on /v1/answers + /v1/answers/stream
 * (M0 self-rag-self-check T3.1). In-memory collections + a stub pipeline that
 * CAPTURES the opts passed to answer()/answerStream() — proves the handler
 * threads `self_check`. The confidence-mapping behavior is proven at the core
 * level (pipeline/answer.test.ts with a stub grader).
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
  confidence: 'high',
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
      yield {
        type: 'done' as const, outcome: 'answered' as const,
        id: 'ans_x',
        trace_id: 'trc_x',
        created_at: '',
        confidence: 'high' as const,
      };
    },
  } as unknown as Pipeline;
  return { pipeline, answerOpts, streamOpts };
}

describe('self_check threading on /v1/answers (+ stream) (M0 T3.1)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let seedCollectionId: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    const created = await collectionsRepo.create('default', { name: 'seed', metadata: {} });
    seedCollectionId = created.id;
  });

  it('test_answers_self_check_threads_to_pipeline', async () => {
    const { pipeline, answerOpts } = capturingPipeline();
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId, self_check: true }),
    });
    expect(res.status).toBe(200);
    expect(answerOpts[0]!.self_check).toBe(true);
    const json = (await res.json()) as Answer;
    expect(json.confidence).toBe('high'); // confidence surfaced in the response
  });

  it('test_answers_self_check_default_off', async () => {
    const { pipeline, answerOpts } = capturingPipeline();
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId }),
    });
    expect(res.status).toBe(200);
    expect(answerOpts[0]!.self_check).toBe(false);
  });

  it('test_answers_stream_self_check_threads_to_answerstream', async () => {
    const { pipeline, streamOpts } = capturingPipeline();
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline });
    const res = await app.request('/v1/answers/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId, self_check: true }),
    });
    const body = await res.text(); // drain the SSE stream so the generator runs
    expect(streamOpts[0]!.self_check).toBe(true);
    expect(body).toContain('"confidence":"high"'); // done frame carries confidence
  });
});
