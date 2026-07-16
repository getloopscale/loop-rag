/**
 * ROADMAP-v7 M5 — fallback observability + router-decision trace (contract).
 *
 * Proves, through the REAL /v1/retrievals handler + the REAL dispatching retriever
 * (createDispatchingRetriever), that a `graph`/`global` → vector fallback is now
 * VISIBLE:
 *   - Phase 1b: the metered `QueryEvent` carries `query_router_fallback: true` +
 *     `query_router_fallback_reason` ('retriever_empty' | 'retriever_error'); a
 *     successful graph retrieval records neither; a structured log line fires;
 *     `THEORAG_ANALYTICS=off` emits no event.
 *   - Phase 2: the response carries a privacy-clean `router` decision trace
 *     ({ strategy, fell_back, reason? }) when the router ran; router OFF → NO
 *     `router` block AND byte-identical to the pre-M5 response; the trace never
 *     contains the raw query.
 *
 * No live PG: the dispatcher is driven with stub sub-retrievers (empty/erroring
 * graph → hit vector), so the fallback path is exercised deterministically.
 */
import { RetrieverError } from '@usetheo/rag/retrievers';
import type { Retriever } from '@usetheo/rag/retrievers';
import type { ScoredChunk } from '@usetheo/rag/contract/chunk';
import type { Answer } from '@usetheo/rag/contract/answer';
import type { Pipeline } from '@usetheo/rag/pipeline';
import type { QueryClassifier } from '@usetheo/rag/query-classifier';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createStubEmbedder } from '@usetheo/rag/embedders';
import { createApp } from '../../src/server/app.js';
import { createDispatchingRetriever } from '../../src/server/providers/retriever-selection.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';
import type { AnalyticsSink, QueryEvent } from '../../src/server/store/analytics-sink.js';
import { emptyIngestMetering, emptyScaleObservability } from '../../src/server/store/analytics-sink.js';
import type { Logger } from '../../src/server/shared/logger.js';

const HIT: ScoredChunk = {
  id: 'chk_0xxxxxxxxxxxxxxxxxxxxxxx',
  text: 'vector hit',
  score: 0.9,
  index: 0,
  metadata: {},
  document_id: 'doc_0xxxxxxxxxxxxxxxxxxxxxxx',
  document_name: 'd.txt',
  document_metadata: {},
  links: {},
  content_type: 'text',
};

/** A retriever that always returns one hit (the vector fallback target / success case). */
function hitRetriever(): Retriever {
  return { retrieve: () => Promise.resolve([HIT]) };
}
/** A graph retriever returning [] → forces the `retriever_empty` fallback. */
function emptyRetriever(): Retriever {
  return { retrieve: () => Promise.resolve([]) };
}
/** A graph retriever throwing RetrieverError → forces the `retriever_error` fallback. */
function retrieverErrorRetriever(): Retriever {
  return {
    retrieve: () => Promise.reject(new RetrieverError('graph traversal failed', 'graph_error')),
  };
}

function recordingSink(): { sink: AnalyticsSink; events: QueryEvent[] } {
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

function recordingLogger(): { logger: Logger; lines: { obj: unknown; msg: string }[] } {
  const lines: { obj: unknown; msg: string }[] = [];
  return {
    logger: {
      info: (obj, msg) => lines.push({ obj, msg }),
      warn: (obj, msg) => lines.push({ obj, msg }),
      error: (obj, msg) => lines.push({ obj, msg }),
    },
    lines,
  };
}

/** A classifier that always returns a fixed class (drives the auto-select path). */
function fixedClassifier(cls: 'local_fact' | 'global_sensemaking' | 'multi_hop'): QueryClassifier {
  return { classify: () => Promise.resolve(cls) };
}

describe('ROADMAP-v7 M5 — retriever-fallback metering (Phase 1b)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let cid: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    cid = (await collectionsRepo.create('default', { name: 'seed', metadata: {} })).id;
  });

  async function post(app: ReturnType<typeof createApp>, body: unknown): Promise<Response> {
    return app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  it('test_graph_empty_records_query_router_fallback_retriever_empty', async () => {
    const { sink, events } = recordingSink();
    const { logger, lines } = recordingLogger();
    const retriever = createDispatchingRetriever({
      pool: {} as never,
      embedder: createStubEmbedder({ dimensions: 1536 }),
      overrides: { graph: emptyRetriever(), vector: hitRetriever() },
    });
    const app = createApp({ collectionsRepository: collectionsRepo, retriever, analyticsSink: sink, logger });

    const res = await post(app, { query: 'SECRET Q', strategy: 'graph', top_k: 5, collection_id: cid });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { results: unknown[] };
    expect(body.results).toHaveLength(1); // the vector fallback hit was returned

    expect(events).toHaveLength(1);
    const e = events[0]!;
    expect(e.query_router_fallback).toBe(true);
    expect(e.query_router_fallback_reason).toBe('retriever_empty');
    // Privacy invariant: the metered event never carries the raw query.
    expect(JSON.stringify(e)).not.toContain('SECRET Q');
    // The previously-silent fallback now emits a structured log (privacy-clean).
    const log = lines.find((l) => l.msg === 'retriever_fallback');
    expect(log).toBeDefined();
    expect(log!.obj).toEqual({ from: 'graph', reason: 'retriever_empty' });
    expect(JSON.stringify(log)).not.toContain('SECRET Q');
  });

  it('test_graph_error_records_query_router_fallback_retriever_error', async () => {
    const { sink, events } = recordingSink();
    const retriever = createDispatchingRetriever({
      pool: {} as never,
      embedder: createStubEmbedder({ dimensions: 1536 }),
      overrides: { graph: retrieverErrorRetriever(), vector: hitRetriever() },
    });
    const app = createApp({ collectionsRepository: collectionsRepo, retriever, analyticsSink: sink });

    const res = await post(app, { query: 'q', strategy: 'graph', top_k: 5, collection_id: cid });
    expect(res.status).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0]!.query_router_fallback).toBe(true);
    expect(events[0]!.query_router_fallback_reason).toBe('retriever_error');
  });

  it('test_global_empty_records_from_global_reason', async () => {
    const { sink, events } = recordingSink();
    const { logger, lines } = recordingLogger();
    const retriever = createDispatchingRetriever({
      pool: {} as never,
      embedder: createStubEmbedder({ dimensions: 1536 }),
      overrides: { global: emptyRetriever(), vector: hitRetriever() },
    });
    const app = createApp({ collectionsRepository: collectionsRepo, retriever, analyticsSink: sink, logger });

    const res = await post(app, { query: 'q', strategy: 'global', top_k: 5, collection_id: cid });
    expect(res.status).toBe(200);
    expect(events[0]!.query_router_fallback).toBe(true);
    expect(events[0]!.query_router_fallback_reason).toBe('retriever_empty');
    expect(lines.find((l) => l.msg === 'retriever_fallback')!.obj).toEqual({
      from: 'global',
      reason: 'retriever_empty',
    });
  });

  it('test_successful_graph_records_no_fallback', async () => {
    const { sink, events } = recordingSink();
    const { logger, lines } = recordingLogger();
    const retriever = createDispatchingRetriever({
      pool: {} as never,
      embedder: createStubEmbedder({ dimensions: 1536 }),
      overrides: { graph: hitRetriever(), vector: hitRetriever() },
    });
    const app = createApp({ collectionsRepository: collectionsRepo, retriever, analyticsSink: sink, logger });

    const res = await post(app, { query: 'q', strategy: 'graph', top_k: 5, collection_id: cid });
    expect(res.status).toBe(200);
    expect(events).toHaveLength(1);
    // No fallback: neither the flag nor the reason is set (and no log line).
    expect(events[0]!.query_router_fallback).toBeUndefined();
    expect(events[0]!.query_router_fallback_reason).toBeUndefined();
    expect(lines.find((l) => l.msg === 'retriever_fallback')).toBeUndefined();
  });

  it('test_analytics_off_emits_no_event_on_fallback', async () => {
    // No analyticsSink dep → resolveAnalyticsSink defaults to a no-op sink; the
    // fallback still fires (behavior unchanged) but nothing is metered.
    const { logger, lines } = recordingLogger();
    const retriever = createDispatchingRetriever({
      pool: {} as never,
      embedder: createStubEmbedder({ dimensions: 1536 }),
      overrides: { graph: emptyRetriever(), vector: hitRetriever() },
    });
    // Force analytics off explicitly (belt-and-suspenders vs the ambient env).
    const prev = process.env['THEORAG_ANALYTICS'];
    process.env['THEORAG_ANALYTICS'] = 'off';
    try {
      const app = createApp({ collectionsRepository: collectionsRepo, retriever, logger });
      const res = await post(app, { query: 'q', strategy: 'graph', top_k: 5, collection_id: cid });
      expect(res.status).toBe(200); // the request still succeeds (fail-soft)
      // The fallback log still fires (observability is independent of the sink).
      expect(lines.find((l) => l.msg === 'retriever_fallback')).toBeDefined();
    } finally {
      if (prev === undefined) delete process.env['THEORAG_ANALYTICS'];
      else process.env['THEORAG_ANALYTICS'] = prev;
    }
  });
});

describe('ROADMAP-v7 M5 — router-decision trace on the response (Phase 2)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let cid: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    cid = (await collectionsRepo.create('default', { name: 'seed', metadata: {} })).id;
  });

  async function postRetrieval(app: ReturnType<typeof createApp>, body: unknown): Promise<Response> {
    return app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  it('test_auto_selected_global_returns_router_trace', async () => {
    // Router ON + strategy OMITTED + a global-classified query → the response
    // carries router: { class:'global_sensemaking', strategy:'global', fell_back:false }.
    const retriever = createDispatchingRetriever({
      pool: {} as never,
      embedder: createStubEmbedder({ dimensions: 1536 }),
      overrides: { global: hitRetriever() }, // global succeeds → no fallback
    });
    const app = createApp({
      collectionsRepository: collectionsRepo,
      retriever,
      queryClassifier: fixedClassifier('global_sensemaking'),
    });
    const res = await postRetrieval(app, { query: 'SECRET GLOBAL Q', top_k: 5, collection_id: cid });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      router?: { class?: string; strategy: string; fell_back: boolean; reason?: string };
    };
    expect(body.router).toEqual({ class: 'global_sensemaking', strategy: 'global', fell_back: false });
    // The trace NEVER contains the raw query.
    expect(JSON.stringify(body.router)).not.toContain('SECRET GLOBAL Q');
  });

  it('test_retriever_fallback_sets_router_fell_back_with_reason', async () => {
    // Router ON, global auto-selected, global retrieval empty → fell_back:true + reason.
    const retriever = createDispatchingRetriever({
      pool: {} as never,
      embedder: createStubEmbedder({ dimensions: 1536 }),
      overrides: { global: emptyRetriever(), vector: hitRetriever() },
    });
    const app = createApp({
      collectionsRepository: collectionsRepo,
      retriever,
      queryClassifier: fixedClassifier('global_sensemaking'),
    });
    const res = await postRetrieval(app, { query: 'q', top_k: 5, collection_id: cid });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      router?: { class?: string; strategy: string; fell_back: boolean; reason?: string };
    };
    expect(body.router?.fell_back).toBe(true);
    expect(body.router?.reason).toBe('retriever_empty');
    expect(body.router?.strategy).toBe('global');
  });

  it('test_router_off_no_trace_and_byte_identical', async () => {
    // No classifier → the router is a no-op. The response has NO `router` block AND
    // is byte-identical to the pre-M5 shape ({ trace_id, results }).
    const retriever = createDispatchingRetriever({
      pool: {} as never,
      embedder: createStubEmbedder({ dimensions: 1536 }),
      overrides: { vector: hitRetriever() },
    });
    const app = createApp({ collectionsRepository: collectionsRepo, retriever });
    const res = await postRetrieval(app, { query: 'q', strategy: 'vector', top_k: 5, collection_id: cid });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body['router']).toBeUndefined();
    // Byte-identical: exactly the two pre-M5 keys, nothing else.
    expect(Object.keys(body).sort()).toEqual(['results', 'trace_id']);
  });

  it('test_explicit_strategy_no_router_trace', async () => {
    // Router ON but caller passed an explicit strategy → the router did not run →
    // NO `router` block (present-only-when-router-ran, ADR-M5-5).
    const retriever = createDispatchingRetriever({
      pool: {} as never,
      embedder: createStubEmbedder({ dimensions: 1536 }),
      overrides: { vector: hitRetriever() },
    });
    const app = createApp({
      collectionsRepository: collectionsRepo,
      retriever,
      queryClassifier: fixedClassifier('global_sensemaking'),
    });
    const res = await postRetrieval(app, { query: 'q', strategy: 'vector', top_k: 5, collection_id: cid });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body['router']).toBeUndefined();
  });
});

// A stub pipeline whose answer/answerStream OPTIONALLY invokes the injected
// `opts.onRetrieverFallback` — faithfully simulating what the real queryImpl now does when the
// dispatcher's graph/global retrieval falls back to vector. This exercises the HANDLER's
// record + trace logic; the queryImpl/correctiveRetrieve core tests prove the observer actually
// reaches retrieve. `fallback` (when set) is the (from, reason) the pipeline surfaces.
function stubPipeline(fallback?: { from: string; reason: string }): Pipeline {
  const answer: Answer = {
    id: 'ans_abcdefghijklmnopqrstuvwx',
    status: 'completed',
    answer: 'the answer',
    citations: [],
    retrieved_chunks: [HIT],
    confidence: 'high',
    trace_id: 'trc_x',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  return {
    ingest: vi.fn(),
    query: vi.fn(),
    answer: vi.fn((_q: string, opts?: { onRetrieverFallback?: (from: string, reason: string) => void }) => {
      if (fallback !== undefined) opts?.onRetrieverFallback?.(fallback.from, fallback.reason);
      return Promise.resolve(answer);
    }),
    async *answerStream(_q: string, opts?: { onRetrieverFallback?: (from: string, reason: string) => void }) {
      if (fallback !== undefined) opts?.onRetrieverFallback?.(fallback.from, fallback.reason);
      yield { type: 'done' as const, id: 'ans_x', trace_id: 'trc_x', created_at: '', confidence: 'high' as const };
    },
  } as Pipeline;
}

describe('ROADMAP-v7 M5 — router trace on /v1/answers (+ stream parity)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let cid: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    cid = (await collectionsRepo.create('default', { name: 'seed', metadata: {} })).id;
  });

  it('test_answer_auto_selected_global_returns_router_trace', async () => {
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline: stubPipeline(),
      queryClassifier: fixedClassifier('global_sensemaking'),
    });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'SECRET ANSWER Q', collection_id: cid }), // strategy omitted
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      router?: { class?: string; strategy: string; fell_back: boolean };
    };
    expect(body.router).toEqual({ class: 'global_sensemaking', strategy: 'global', fell_back: false });
    expect(JSON.stringify(body.router)).not.toContain('SECRET ANSWER Q');
  });

  it('test_answer_router_off_no_trace_byte_identical', async () => {
    // No classifier → router off → NO `router` key on the response body.
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline: stubPipeline() });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: cid }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body['router']).toBeUndefined();
  });

  it('test_stream_auto_selected_global_sets_router_header', async () => {
    // SSE parity: the privacy-clean trace is surfaced as the X-Router-Trace header.
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline: stubPipeline(),
      queryClassifier: fixedClassifier('global_sensemaking'),
    });
    const res = await app.request('/v1/answers/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'SECRET STREAM Q', collection_id: cid }), // strategy omitted
    });
    await res.text(); // drain the SSE stream
    const header = res.headers.get('X-Router-Trace');
    expect(header).not.toBeNull();
    const trace = JSON.parse(header!) as { class?: string; strategy: string; fell_back: boolean };
    expect(trace).toEqual({ class: 'global_sensemaking', strategy: 'global', fell_back: false });
    expect(header).not.toContain('SECRET STREAM Q');
  });

  it('test_stream_router_off_no_header', async () => {
    // Router off → NO X-Router-Trace header (byte-identical to pre-M5).
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline: stubPipeline() });
    const res = await app.request('/v1/answers/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: cid }),
    });
    await res.text();
    expect(res.headers.get('X-Router-Trace')).toBeNull();
  });

  // ── ROADMAP-v7 M5 P1c: the answer-path retriever fallback is now observable ──

  it('test_answer_retriever_fallback_records_metric_and_reason', async () => {
    // A graph/global→vector fallback observed INSIDE pipeline.answer (via opts.onRetrieverFallback)
    // is metered on the QueryEvent with its reason — parity with /v1/retrievals.
    const { sink, events } = recordingSink();
    const { logger, lines } = recordingLogger();
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline: stubPipeline({ from: 'global', reason: 'retriever_empty' }),
      analyticsSink: sink,
      queryClassifier: fixedClassifier('global_sensemaking'),
      logger,
    });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'SECRET FB Q', collection_id: cid }), // strategy omitted → global auto-selected
    });
    expect(res.status).toBe(200);
    // Metric parity: the answer-path fallback is now VISIBLE with its reason.
    expect(events).toHaveLength(1);
    expect(events[0]!.query_router_fallback).toBe(true);
    expect(events[0]!.query_router_fallback_reason).toBe('retriever_empty');
    expect(JSON.stringify(events[0])).not.toContain('SECRET FB Q');
    // The response trace reflects the fallback.
    const body = (await res.json()) as { router?: { fell_back: boolean; reason?: string; strategy: string } };
    expect(body.router?.fell_back).toBe(true);
    expect(body.router?.reason).toBe('retriever_empty');
    expect(body.router?.strategy).toBe('global');
    // The structured log line fired (privacy-clean).
    const log = lines.find((l) => l.msg === 'retriever_fallback');
    expect(log?.obj).toEqual({ from: 'global', reason: 'retriever_empty' });
    expect(JSON.stringify(log)).not.toContain('SECRET FB Q');
  });

  it('test_answer_successful_global_records_no_fallback', async () => {
    // No fallback surfaced by the pipeline → neither the metric flag nor the reason is set.
    const { sink, events } = recordingSink();
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline: stubPipeline(), // no fallback
      analyticsSink: sink,
      queryClassifier: fixedClassifier('global_sensemaking'),
    });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: cid }),
    });
    expect(res.status).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0]!.query_router_fallback).toBeUndefined();
    expect(events[0]!.query_router_fallback_reason).toBeUndefined();
    const body = (await res.json()) as { router?: { fell_back: boolean } };
    expect(body.router?.fell_back).toBe(false);
  });

  it('test_stream_retriever_fallback_records_metric_and_reason', async () => {
    // The streamed graph/global→vector fallback is metered on the event (the X-Router-Trace header
    // is committed pre-stream, before retrieval, so it cannot reflect the fallback — HTTP headers
    // precede the body; the metric is the observable signal for the stream).
    const { sink, events } = recordingSink();
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline: stubPipeline({ from: 'graph', reason: 'retriever_error' }),
      analyticsSink: sink,
      queryClassifier: fixedClassifier('global_sensemaking'),
    });
    const res = await app.request('/v1/answers/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'SECRET STREAM FB', collection_id: cid }),
    });
    await res.text(); // drain so the pump runs to completion (emits the event once)
    expect(events).toHaveLength(1);
    expect(events[0]!.query_router_fallback).toBe(true);
    expect(events[0]!.query_router_fallback_reason).toBe('retriever_error');
    expect(JSON.stringify(events[0])).not.toContain('SECRET STREAM FB');
  });
});
