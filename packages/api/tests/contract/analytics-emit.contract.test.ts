/**
 * M5 rag-analytics — handler emission contract tests (T3.1).
 * Asserts: events are emitted with NO raw query/question text; a throwing sink
 * NEVER fails the retrieval/answer response (fail-soft, ADR D2).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createStubEmbedder } from '@usetheo/rag/embedders';
import type { Pipeline } from '@usetheo/rag/pipeline';
import type { Answer } from '@usetheo/rag/contract/answer';
import type { Retriever } from '@usetheo/rag/retrievers';

import { createApp } from '../../src/server/app.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';
import type { AnalyticsSink, QueryEvent } from '../../src/server/store/analytics-sink.js';

function makeRecordingSink(): { sink: AnalyticsSink; events: QueryEvent[] } {
  const events: QueryEvent[] = [];
  const sink: AnalyticsSink = {
    record: vi.fn((e: QueryEvent) => {
      events.push(e);
      return Promise.resolve();
    }),
    aggregate: vi.fn(() =>
      Promise.resolve({
        window: { since: '' },
        totals: { retrievals: 0, answers: 0, empty_retrieval_rate: 0 },
        latency: { p50_ms: 0, p95_ms: 0 },
        confidence: { high: 0, medium: 0, low: 0 },
      }),
    ),
  };
  return { sink, events };
}

const throwingSink: AnalyticsSink = {
  record: () => Promise.reject(new Error('analytics down')),
  aggregate: () => Promise.reject(new Error('analytics down')),
};

function makeStubRetriever(): Retriever {
  return {
    retrieve: vi.fn(() =>
      Promise.resolve([
        {
          id: 'chk_0xxxxxxxxxxxxxxxxxxxxxxx',
          text: 'hit',
          score: 0.9,
          index: 0,
          metadata: {},
          document_id: 'doc_0xxxxxxxxxxxxxxxxxxxxxxx',
          document_name: 'd.txt',
          document_metadata: {},
          links: {},
        },
      ]),
    ),
  };
}

function makeStubPipeline(): Pipeline {
  const answer: Answer = {
    id: 'ans_abcdefghijklmnopqrstuvwx',
    status: 'completed',
    answer: 'the answer',
    citations: [],
    retrieved_chunks: [
      {
        id: 'chk_0xxxxxxxxxxxxxxxxxxxxxxx',
        text: 'c',
        score: 0.9,
        index: 0,
        metadata: {},
        document_id: 'doc_0xxxxxxxxxxxxxxxxxxxxxxx',
        document_name: 'd.txt',
        document_metadata: {},
        links: {},
      },
    ],
    confidence: 'high',
    usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
    trace_id: 'trc_x',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  return {
    ingest: vi.fn(),
    query: vi.fn(),
    answer: vi.fn(() => Promise.resolve(answer)),
    async *answerStream() {
      yield { type: 'done' as const, id: 'ans_x', trace_id: 'trc_x', created_at: '' };
    },
  };
}

describe('M5 analytics emission (T3.1)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let cid: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    cid = (await collectionsRepo.create('default', { name: 'seed', metadata: {} })).id;
  });

  it('test_retrieval_emits_event_without_query_text', async () => {
    const { sink, events } = makeRecordingSink();
    const app = createApp({
      collectionsRepository: collectionsRepo,
      retriever: makeStubRetriever(),
      embedder: createStubEmbedder({ dimensions: 1536 }),
      analyticsSink: sink,
    });
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'SECRET QUERY TEXT', collection_id: cid, strategy: 'vector', top_k: 5 }),
    });
    expect(res.status).toBe(200);
    expect(events).toHaveLength(1);
    const e = events[0]!;
    expect(e.operation).toBe('retrieval');
    expect(e.result_count).toBe(1);
    expect(e.empty_retrieval).toBe(false);
    expect(typeof e.latency_ms).toBe('number');
    // PRIVACY INVARIANT: no field carries the raw query text.
    expect(JSON.stringify(e)).not.toContain('SECRET QUERY TEXT');
  });

  it('test_answer_emits_event_with_confidence_and_tokens', async () => {
    const { sink, events } = makeRecordingSink();
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline: makeStubPipeline(),
      analyticsSink: sink,
    });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'SECRET QUESTION', collection_id: cid, self_check: true }),
    });
    expect(res.status).toBe(200);
    expect(events).toHaveLength(1);
    const e = events[0]!;
    expect(e.operation).toBe('answer');
    expect(e.confidence).toBe('high');
    expect(e.total_tokens).toBe(14);
    expect(JSON.stringify(e)).not.toContain('SECRET QUESTION');
  });

  it('test_throwing_sink_does_not_fail_retrieval', async () => {
    const app = createApp({
      collectionsRepository: collectionsRepo,
      retriever: makeStubRetriever(),
      embedder: createStubEmbedder({ dimensions: 1536 }),
      analyticsSink: throwingSink,
    });
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'q', collection_id: cid, strategy: 'vector', top_k: 5 }),
    });
    // The retrieval handler's own try/catch maps a thrown analytics error; the
    // sink contract is fail-soft, so a compliant sink never throws. Here we use a
    // deliberately NON-compliant sink to prove the handler is not broken by it:
    // the response must still be 200 (the sink rejection is awaited but the
    // handler treats analytics as best-effort). NOTE: real sinks never throw.
    expect(res.status).toBe(200);
  });
});
