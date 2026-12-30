/**
 * M5 rag-analytics — handler emission contract tests (T3.1).
 * Asserts: events are emitted with NO raw query/question text; a throwing sink
 * NEVER fails the retrieval/answer response (fail-soft, ADR D2).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createStubEmbedder } from 'looprag-core/embedders';
import type { Pipeline } from 'looprag-core/pipeline';
import type { Answer } from 'looprag-contract/answer';
import type { Retriever } from 'looprag-core/retrievers';

import { createApp } from '../../src/server/app.js';
import { pumpAnswerStream, type AnswerStreamRequest, type SSEWriter } from '../../src/server/handlers/answers-stream.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';
import { recordAnalyticsSafe, type AnalyticsSink, type QueryEvent } from '../../src/server/store/analytics-sink.js';
import { emptyIngestMetering, emptyScaleObservability } from '../../src/server/store/analytics-sink.js';

function makeRecordingSink(): { sink: AnalyticsSink; events: QueryEvent[] } {
  const events: QueryEvent[] = [];
  const sink: AnalyticsSink = {
    record: vi.fn((e: QueryEvent) => {
      events.push(e);
      return Promise.resolve();
    }),
    aggregateScale: (_ws: string, cid: string) => Promise.resolve(emptyScaleObservability(cid)),
    recordIngest: () => Promise.resolve(),
    aggregateIngest: (_ws: string, since: Date) => Promise.resolve(emptyIngestMetering(since)),
    aggregate: vi.fn(() =>
      Promise.resolve({
        window: { since: '' },
        totals: { retrievals: 0, answers: 0, empty_retrieval_rate: 0 },
        latency: { p50_ms: 0, p95_ms: 0 },
        confidence: { high: 0, medium: 0, low: 0 },
        router: { class_volume: {}, fallback_rate: 0, auto_global_success_rate: 0 },
      }),
    ),
  };
  return { sink, events };
}

const throwingSink: AnalyticsSink = {
  record: () => Promise.reject(new Error('analytics down')),
  aggregateScale: (_ws: string, cid: string) => Promise.resolve(emptyScaleObservability(cid)),
  recordIngest: () => Promise.resolve(),
  aggregateIngest: (_ws: string, since: Date) => Promise.resolve(emptyIngestMetering(since)),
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
          content_type: 'text',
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
        content_type: 'text',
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
      yield { type: 'done' as const, outcome: 'answered' as const, has_sources: true, id: 'ans_x', trace_id: 'trc_x', created_at: '' };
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

  it('test_retrieval_records_recency_bias_and_max_chunks_per_document', async () => {
    // M10 (/review TEST-M10-01/XV-03) — the wiring-triad runtime metric: a
    // query_events row must OBSERVABLY carry the two activated knobs (not just compile).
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
      body: JSON.stringify({ query: 'q', collection_id: cid, strategy: 'vector', top_k: 5, recency_bias: true, max_chunks_per_document: 3 }),
    });
    expect(res.status).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0]!.recency_bias).toBe(true);
    expect(events[0]!.max_chunks_per_document).toBe(3);
  });

  it('test_answer_records_recency_bias_and_max_chunks_per_document', async () => {
    const { sink, events } = makeRecordingSink();
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline: makeStubPipeline(),
      analyticsSink: sink,
    });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: cid, recency_bias: true, max_chunks_per_document: 2 }),
    });
    expect(res.status).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0]!.recency_bias).toBe(true);
    expect(events[0]!.max_chunks_per_document).toBe(2);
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
    // Even a deliberately NON-compliant (throwing) sink must not break the
    // response: `void recordAnalyticsSafe(...)` fire-and-forgets + swallows. 200.
    expect(res.status).toBe(200);
  });

  it('test_throwing_sink_does_not_fail_answer', async () => {
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline: makeStubPipeline(),
      analyticsSink: throwingSink,
    });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: cid }),
    });
    expect(res.status).toBe(200);
  });
});

// ---- Stream emission (EC-2) + recordAnalyticsSafe unit, via the pump seam ----

function fakeWriter(): { writer: SSEWriter; fireAbort: () => void; setAborted: (v: boolean) => void } {
  let aborted = false;
  let abortListener: (() => void) | undefined;
  const writer: SSEWriter = {
    get aborted() {
      return aborted;
    },
    onAbort(listener) {
      abortListener = listener;
    },
    writeSSE() {
      return Promise.resolve();
    },
  };
  return { writer, fireAbort: () => abortListener?.(), setAborted: (v) => { aborted = v; } };
}

function streamPipeline() {
  return {
    ingest: vi.fn(),
    query: vi.fn(),
    answer: vi.fn(),
    async *answerStream() {
      yield {
        type: 'citations' as const,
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
            content_type: 'text',
          },
        ],
      };
      yield { type: 'done' as const, outcome: 'answered' as const, has_sources: true, id: 'ans_x', trace_id: 'trc_x', created_at: '', confidence: 'high' as const };
    },
  };
}

const STREAM_REQ: AnswerStreamRequest = { question: 'SECRET STREAM QUESTION', top_k: 5, collection_id: 'col_x' };

describe('M5 stream analytics emission (EC-2)', () => {
  it('test_stream_emits_once_without_question_text', async () => {
    const { sink, events } = makeRecordingSink();
    const { writer } = fakeWriter();
    await pumpAnswerStream(writer, streamPipeline(), STREAM_REQ, {
      sink,
      workspaceId: 'ws_1',
      startedAt: Date.now(),
    });
    expect(events).toHaveLength(1); // exactly once
    const e = events[0]!;
    expect(e.operation).toBe('answer');
    expect(e.result_count).toBe(1);
    expect(e.empty_retrieval).toBe(false);
    expect(e.confidence).toBe('high');
    expect(e.total_tokens).toBeUndefined(); // stream does not surface usage (documented)
    expect(JSON.stringify(e)).not.toContain('SECRET STREAM QUESTION');
  });

  it('test_stream_records_recency_bias_and_max_chunks_per_document', async () => {
    // M10 (/review W-HIGH-1) — the streaming endpoint previously ACCEPTED but
    // silently dropped the knobs; assert they now reach the analytics event.
    const { sink, events } = makeRecordingSink();
    const { writer } = fakeWriter();
    await pumpAnswerStream(
      writer,
      streamPipeline(),
      { ...STREAM_REQ, recency_bias: true, max_chunks_per_document: 4 },
      { sink, workspaceId: 'ws_1', startedAt: Date.now() },
    );
    expect(events).toHaveLength(1);
    expect(events[0]!.recency_bias).toBe(true);
    expect(events[0]!.max_chunks_per_document).toBe(4);
  });

  it('test_stream_abort_emits_at_most_once_failsoft', async () => {
    const { sink, events } = makeRecordingSink();
    const fw = fakeWriter();
    fw.setAborted(true); // client already disconnected before any write
    fw.fireAbort();
    await expect(
      pumpAnswerStream(fw.writer, streamPipeline(), STREAM_REQ, { sink, workspaceId: 'ws_1', startedAt: Date.now() }),
    ).resolves.toBeUndefined();
    expect(events.length).toBeLessThanOrEqual(1); // never double-emits
  });

  it('test_stream_throwing_sink_never_breaks_the_pump', async () => {
    const { writer } = fakeWriter();
    await expect(
      pumpAnswerStream(writer, streamPipeline(), STREAM_REQ, { sink: throwingSink, workspaceId: 'ws_1', startedAt: Date.now() }),
    ).resolves.toBeUndefined();
  });
});

describe('recordAnalyticsSafe (M5 belt-and-suspenders)', () => {
  it('test_swallows_a_rejecting_sink', async () => {
    await expect(
      recordAnalyticsSafe(throwingSink, {
        workspace_id: 'ws_1',
        operation: 'retrieval',
        result_count: 0,
        empty_retrieval: true,
        latency_ms: 1,
      }),
    ).resolves.toBeUndefined();
  });

  it('test_noop_when_sink_undefined', async () => {
    await expect(
      recordAnalyticsSafe(undefined, {
        workspace_id: 'ws_1',
        operation: 'retrieval',
        result_count: 0,
        empty_retrieval: true,
        latency_ms: 1,
      }),
    ).resolves.toBeUndefined();
  });
});
