/**
 * Contract tests — M3 crag-web-fallback threading on /v1/answers (+ stream).
 * Stub pipeline captures the AnswerOptions passed to answer()/answerStream();
 * a stub analytics sink captures the `web_fallback_used` runtime metric. The
 * corpus-miss branch behavior is proven at the core level
 * (pipeline/_internal/corrective-retrieve.test.ts).
 */
import type { Answer } from 'looprag-contract/answer';
import type { ScoredChunk } from 'looprag-contract/chunk';
import type { AnswerOptions, Pipeline } from 'looprag-core/pipeline';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';
import type { AnalyticsSink, QueryEvent } from '../../src/server/store/analytics-sink.js';
import { emptyIngestMetering, emptyScaleObservability } from '../../src/server/store/analytics-sink.js';

const webChunk: ScoredChunk = {
  id: 'chk_aaaaaaaaaaaaaaaaaaaaaaaa',
  text: 'from the web',
  score: 0.9,
  index: -1,
  metadata: { source: 'web', url: 'https://u' },
  document_id: 'web',
  document_name: 'https://u',
  document_metadata: {},
  links: {},
  content_type: 'text',
};

function answerWith(chunks: ScoredChunk[]): Answer {
  return {
    id: 'ans_abcdefghijklmnopqrstuvwx',
    status: 'completed',
    answer: 'answer',
    citations: [],
    retrieved_chunks: chunks,
    trace_id: 'trc_x',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

function capturingPipeline(answer: Answer): {
  pipeline: Pipeline;
  answerOpts: AnswerOptions[];
  streamOpts: AnswerOptions[];
} {
  const answerOpts: AnswerOptions[] = [];
  const streamOpts: AnswerOptions[] = [];
  const pipeline = {
    ingest: vi.fn(),
    query: vi.fn(),
    answer: (_q: string, opts: AnswerOptions = {}) => {
      answerOpts.push(opts);
      return Promise.resolve(answer);
    },
    async *answerStream(_q: string, opts: AnswerOptions = {}) {
      streamOpts.push(opts);
      yield {
        type: 'citations' as const,
        citations: [],
        retrieved_chunks: answer.retrieved_chunks ?? [],
      };
      yield { type: 'done' as const, outcome: 'answered' as const, has_sources: true, id: 'ans_x', trace_id: 'trc_x', created_at: '' };
    },
  } as unknown as Pipeline;
  return { pipeline, answerOpts, streamOpts };
}

function capturingSink(): { sink: AnalyticsSink; events: QueryEvent[] } {
  const events: QueryEvent[] = [];
  return {
    sink: {
      record: (e: QueryEvent) => {
        events.push(e);
        return Promise.resolve();
      },
      aggregateScale: (_ws: string, cid: string) => Promise.resolve(emptyScaleObservability(cid)),
      recordIngest: () => Promise.resolve(),
      aggregateIngest: (_ws: string, since: Date) => Promise.resolve(emptyIngestMetering(since)),
      aggregate: () =>
        Promise.resolve({
          window: { since: '' },
          totals: { retrievals: 0, answers: 0, empty_retrieval_rate: 0 },
          latency: { p50_ms: 0, p95_ms: 0 },
          confidence: { high: 0, medium: 0, low: 0 },
          router: { class_volume: {}, fallback_rate: 0, auto_global_success_rate: 0 },
        }),
    },
    events,
  };
}

describe('M3 web-fallback threading on /v1/answers (+ stream)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let seedCollectionId: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    const created = await collectionsRepo.create('default', { name: 'seed', metadata: {} });
    seedCollectionId = created.id;
  });

  it('answers_flag_passes_through', async () => {
    const { pipeline, answerOpts } = capturingPipeline(answerWith([]));
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId, corrective: true, corrective_web_fallback: true }),
    });
    expect(res.status).toBe(200);
    expect(answerOpts[0]!.corrective_web_fallback).toBe(true);
  });

  it('answers_flag_defaults_false', async () => {
    const { pipeline, answerOpts } = capturingPipeline(answerWith([]));
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId }),
    });
    expect(res.status).toBe(200);
    expect(answerOpts[0]!.corrective_web_fallback).toBe(false);
  });

  it('answers_stream_flag_passes_through', async () => {
    const { pipeline, streamOpts } = capturingPipeline(answerWith([]));
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline });
    const res = await app.request('/v1/answers/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId, corrective: true, corrective_web_fallback: true }),
    });
    await res.text();
    expect(streamOpts[0]!.corrective_web_fallback).toBe(true);
  });

  it('analytics_records_web_fallback_used_true_on_web_answer', async () => {
    // Answer grounded on a web-sourced chunk → web_fallback_used === true.
    const { pipeline } = capturingPipeline(answerWith([webChunk]));
    const { sink, events } = capturingSink();
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline, analyticsSink: sink });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId, corrective: true, corrective_web_fallback: true }),
    });
    expect(res.status).toBe(200);
    // fire-and-forget analytics — allow the microtask to flush
    await new Promise((r) => setTimeout(r, 0));
    const answerEvent = events.find((e) => e.operation === 'answer');
    expect(answerEvent?.web_fallback_used).toBe(true);
  });

  it('analytics_records_web_fallback_used_false_on_corpus_answer', async () => {
    // Answer grounded on corpus chunks only → web_fallback_used === false.
    const corpusChunk: ScoredChunk = { ...webChunk, metadata: {}, document_id: 'doc_x', document_name: 's.txt' };
    const { pipeline } = capturingPipeline(answerWith([corpusChunk]));
    const { sink, events } = capturingSink();
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline, analyticsSink: sink });
    await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId }),
    });
    await new Promise((r) => setTimeout(r, 0));
    const answerEvent = events.find((e) => e.operation === 'answer');
    expect(answerEvent?.web_fallback_used).toBe(false);
  });
});
