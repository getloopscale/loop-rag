/**
 * ROADMAP-v7 M0 (T1.1) — the query router at the HTTP handler boundary. Routing is an
 * HTTP-level concern (classify the query → pick a strategy for the dispatcher), NOT a DB
 * concern, so this exercises the REAL intercept + dep wiring with a stub retriever that
 * captures the strategy it received and a recording analytics sink — deterministic, no PG.
 *
 * Proves: (1) with the router on + strategy OMITTED, a global-shaped query auto-selects
 * 'global'; (2) off → byte-identical (default 'vector', no router metric); (3) an explicit
 * strategy is never overridden; (4) a classifier error fails soft to the default (no 500).
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import type { AnswerDelta, AnswerOptions, Pipeline } from '@usetheo/rag/pipeline';
import type { QueryClassifier } from '@usetheo/rag/query-classifier';
import { createHeuristicQueryClassifier } from '@usetheo/rag/query-classifier';
import type { Retriever } from '@usetheo/rag/retrievers';
import { beforeEach, describe, expect, it } from 'vitest';

import type { Principal } from '../auth/auth-verifier.js';
import { createInMemoryCollectionsRepository } from '../store/collections-store.js';
import type { AnalyticsSink, QueryEvent } from '../store/analytics-sink.js';
import { emptyIngestMetering, emptyScaleObservability } from '../store/analytics-sink.js';
import { registerAnswersStreamRoute } from './answers-stream.js';
import { registerRetrievalsRoutes } from './retrievals.js';

type AppT = OpenAPIHono<{ Variables: { principal: Principal } }>;

const PRINCIPAL: Principal = { workspaceId: 'ws1', userId: 'u1', role: 'member', scopes: ['rag:read'] };

/** A retriever stub that records the strategy it was dispatched with. */
function capturingRetriever(): { retriever: Retriever; lastStrategy: () => string | undefined } {
  const state: { strategy: string | undefined } = { strategy: undefined };
  return {
    retriever: {
      retrieve: (params) => {
        state.strategy = params.strategy;
        return Promise.resolve([]);
      },
    },
    lastStrategy: () => state.strategy,
  };
}

/** An analytics sink that records every QueryEvent for assertions. */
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

/** A classifier that always throws — proves the fail-soft path. */
function throwingClassifier(): QueryClassifier {
  return { classify: () => Promise.reject(new Error('boom')) };
}
/** A classifier returning a fixed class — proves the shared-policy mapping (M2). */
function fixedClassifier(cls: 'local_fact' | 'global_sensemaking' | 'multi_hop'): QueryClassifier {
  return { classify: () => Promise.resolve(cls) };
}

async function buildApp(deps: {
  retriever: Retriever;
  sink: AnalyticsSink;
  classifier?: QueryClassifier;
}): Promise<{ app: AppT; collectionId: string }> {
  const collectionsRepo = createInMemoryCollectionsRepository();
  const collection = await collectionsRepo.create(PRINCIPAL.workspaceId, { name: 'c' });
  const app: AppT = new OpenAPIHono<{ Variables: { principal: Principal } }>();
  app.use('*', async (c, next) => {
    c.set('principal', PRINCIPAL);
    await next();
  });
  registerRetrievalsRoutes(app as unknown as OpenAPIHono, {
    collectionsRepo,
    retriever: deps.retriever,
    analyticsSink: deps.sink,
    ...(deps.classifier !== undefined ? { queryClassifier: deps.classifier } : {}),
  });
  return { app, collectionId: collection.id };
}

async function post(app: AppT, body: unknown): Promise<Response> {
  return app.request('/v1/retrievals', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('query router — HTTP handler boundary (ROADMAP-v7 M0)', () => {
  let cap: ReturnType<typeof capturingRetriever>;
  let rec: ReturnType<typeof recordingSink>;
  beforeEach(() => {
    cap = capturingRetriever();
    rec = recordingSink();
  });

  it('test_omitted_strategy_global_query_auto_selects_global', async () => {
    const { app, collectionId } = await buildApp({
      retriever: cap.retriever,
      sink: rec.sink,
      classifier: createHeuristicQueryClassifier(),
    });
    const res = await post(app, {
      collection_id: collectionId,
      query: 'What are the overarching themes across the documents?',
      // strategy OMITTED
    });
    expect(res.status).toBe(200);
    expect(cap.lastStrategy()).toBe('global'); // the router auto-selected global
    expect(rec.events.at(-1)?.query_router_class).toBe('global_sensemaking');
  });

  it('test_router_off_is_byte_identical', async () => {
    // No classifier dep → the router is a no-op → the schema default 'vector' applies.
    const { app, collectionId } = await buildApp({ retriever: cap.retriever, sink: rec.sink });
    const res = await post(app, { collection_id: collectionId, query: 'What are the overarching themes across the documents?' });
    expect(res.status).toBe(200);
    expect(cap.lastStrategy()).toBe('vector'); // unchanged default
    expect(rec.events.at(-1)?.query_router_class).toBeUndefined(); // no router metric
  });

  it('test_explicit_strategy_is_not_overridden', async () => {
    const { app, collectionId } = await buildApp({
      retriever: cap.retriever,
      sink: rec.sink,
      classifier: createHeuristicQueryClassifier(),
    });
    const res = await post(app, {
      collection_id: collectionId,
      query: 'What are the overarching themes across the documents?',
      strategy: 'hybrid', // explicit → the router must not override
    });
    expect(res.status).toBe(200);
    expect(cap.lastStrategy()).toBe('hybrid');
    expect(rec.events.at(-1)?.query_router_class).toBeUndefined(); // router did not run
  });

  it('test_production_router_uses_shared_policy', async () => {
    // M2: the shared policy maps each class to its strategy — multi_hop → graph, local_fact → hybrid.
    for (const [cls, strategy] of [
      ['multi_hop', 'graph'],
      ['local_fact', 'hybrid'],
      ['global_sensemaking', 'global'],
    ] as const) {
      const c = capturingRetriever();
      const r = recordingSink();
      const { app, collectionId } = await buildApp({ retriever: c.retriever, sink: r.sink, classifier: fixedClassifier(cls) });
      await post(app, { collection_id: collectionId, query: 'any query' }); // strategy omitted
      expect(c.lastStrategy()).toBe(strategy);
      expect(r.events.at(-1)?.query_router_class).toBe(cls);
    }
  });

  it('test_stream_endpoint_has_router_parity', async () => {
    // /v1/answers/stream must route identically to /v1/answers (the review MEDIUM): an omitted-strategy
    // global query auto-selects 'global' on the streaming sibling too.
    let captured: AnswerOptions | undefined;
    const done: AnswerDelta = { type: 'done', id: 'a', trace_id: 't', created_at: '' };
    const pipeline = {
      async *answerStream(_q: string, o?: AnswerOptions): AsyncGenerator<AnswerDelta> {
        captured = o;
        yield done;
      },
    } as unknown as Pipeline;
    const collectionsRepo = createInMemoryCollectionsRepository();
    const collection = await collectionsRepo.create(PRINCIPAL.workspaceId, { name: 'c' });
    const app: AppT = new OpenAPIHono<{ Variables: { principal: Principal } }>();
    app.use('*', async (c, next) => {
      c.set('principal', PRINCIPAL);
      await next();
    });
    registerAnswersStreamRoute(app as unknown as OpenAPIHono, {
      collectionsRepo,
      pipeline,
      analyticsSink: rec.sink,
      queryClassifier: createHeuristicQueryClassifier(),
    });
    const res = await app.request('/v1/answers/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: collection.id, question: 'What are the overarching themes across the documents?' }),
    });
    await res.text(); // drain the SSE stream so the pump runs to completion
    expect(captured?.strategy).toBe('global'); // the router auto-selected global on the stream path
  });

  it('test_classifier_error_fails_soft_to_default', async () => {
    const { app, collectionId } = await buildApp({
      retriever: cap.retriever,
      sink: rec.sink,
      classifier: throwingClassifier(),
    });
    const res = await post(app, { collection_id: collectionId, query: 'What are the overarching themes?' });
    expect(res.status).toBe(200); // never a 500 on a classifier failure
    expect(cap.lastStrategy()).toBe('vector'); // fell back to the default strategy
    expect(rec.events.at(-1)?.query_router_fallback).toBe(true); // the fallback is VISIBLE
  });
});
