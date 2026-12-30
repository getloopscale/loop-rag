/**
 * M9 review absorption — handler-level cache negative/edge cases + semantic
 * opt-in + M5 cache_hit recording. Closes review findings H4 (EC-2 bad-shape
 * → miss, EC-4 saved_latency clamp), H5 (semantic on/off path), and the M5
 * cache_hit/saved_latency_ms emission.
 */
import type { Cache } from 'looprag-core/caches';
import { createMemoryCache } from 'looprag-core/caches';
import type { Answer } from 'looprag-contract/answer';
import type { Embedder } from 'looprag-core/embedders';
import type { Pipeline } from 'looprag-core/pipeline';
import type { AnalyticsSink, QueryEvent } from '../../src/server/store/analytics-sink.js';
import { emptyIngestMetering, emptyScaleObservability } from '../../src/server/store/analytics-sink.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';

function spyPipeline(): { pipeline: Pipeline; answer: ReturnType<typeof vi.fn> } {
  const base: Answer = {
    id: 'ans_abcdefghijklmnopqrstuvwx',
    status: 'completed',
    answer: 'body',
    citations: [],
    retrieved_chunks: [],
    trace_id: 'trc_orig',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const answer = vi.fn(async () => base);
  return {
    answer,
    pipeline: {
      ingest: vi.fn(),
      query: vi.fn(),
      answer,
      async *answerStream() {
        yield { type: 'done' as const, outcome: 'answered' as const, has_sources: true, id: 'ans_x', trace_id: 'trc_x', created_at: '' };
      },
    },
  };
}

function recordingSink(): { sink: AnalyticsSink; events: QueryEvent[] } {
  const events: QueryEvent[] = [];
  return {
    events,
    sink: {
      record: (e) => {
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
  };
}

const ask = (body: unknown) =>
  ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) as const;

describe('POST /v1/answers — M9 review absorption', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let colId: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    colId = (await collectionsRepo.create('default', { name: 'c', metadata: {} })).id;
  });

  it('EC-2: a bad-shape cached value falls through to live (miss, never throws)', async () => {
    const { pipeline, answer } = spyPipeline();
    // A cache that always returns a structurally-invalid Answer for any get.
    const badCache: Cache = {
      get: () => Promise.resolve({ answer: { not: 'an answer' }, baseline_ms: 1 } as never),
      set: () => Promise.resolve(),
      delete: () => Promise.resolve(),
    };
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline, cache: badCache });
    const res = await app.request('/v1/answers', ask({ question: 'q', collection_id: colId, top_k: 5 }));
    expect(res.status).toBe(200); // no throw — fell through to live
    expect(answer).toHaveBeenCalledTimes(1); // treated as a miss
  });

  it('EC-4 + M5: a cache hit records cache_hit:true with saved_latency_ms >= 0', async () => {
    const { pipeline } = spyPipeline();
    const { sink, events } = recordingSink();
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline,
      cache: createMemoryCache(),
      analyticsSink: sink,
    });
    const req = { question: 'q', collection_id: colId, top_k: 5 };
    await app.request('/v1/answers', ask(req)); // miss → cache_hit:false
    await app.request('/v1/answers', ask(req)); // hit → cache_hit:true
    const hit = events.find((e) => e.cache_hit === true);
    expect(hit).toBeDefined();
    expect(hit!.saved_latency_ms).toBeGreaterThanOrEqual(0); // EC-4 clamp
    expect(events.some((e) => e.cache_hit === false)).toBe(true); // miss recorded too
  });

  it('a cache hit returns a FRESH trace_id (not the cached one)', async () => {
    const { pipeline } = spyPipeline();
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline, cache: createMemoryCache() });
    const req = { question: 'q', collection_id: colId, top_k: 5 };
    await app.request('/v1/answers', ask(req));
    const r2 = await app.request('/v1/answers', ask(req));
    const body = (await r2.json()) as Answer;
    expect(body.trace_id).not.toBe('trc_orig'); // minted fresh on hit
    expect(body.trace_id.startsWith('trc')).toBe(true);
  });

  it('H5: semantic cache OFF by default — a similar (not exact) query still computes', async () => {
    const { pipeline, answer } = spyPipeline();
    // No semanticEmbedder passed (LOOPRAG_SEMANTIC_CACHE unset) → semantic OFF.
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline, cache: createMemoryCache() });
    await app.request('/v1/answers', ask({ question: 'what is loopscale?', collection_id: colId, top_k: 5 }));
    await app.request('/v1/answers', ask({ question: 'what is loopscale??', collection_id: colId, top_k: 5 }));
    // different exact keys + semantic OFF → both compute
    expect(answer).toHaveBeenCalledTimes(2);
  });
});

describe('POST /v1/answers — semantic cache ON (review H5)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let colId: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    colId = (await collectionsRepo.create('default', { name: 'c', metadata: {} })).id;
    vi.stubEnv('LOOPRAG_SEMANTIC_CACHE', 'on');
  });

  it('a near-identical query is served from the semantic cache (pipeline runs once)', async () => {
    const { pipeline, answer } = spyPipeline();
    // Stub embedder: every "loopscale" query maps to the same vector → cosine 1.0 ≥ 0.97.
    const stubEmbedder: Embedder = {
      provider: 'stub',
      model: 'stub',
      embed: () => Promise.resolve([1, 0, 0]),
      embedBatch: (ts) => Promise.resolve(ts.map(() => [1, 0, 0])),
    };
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline,
      cache: createMemoryCache(),
      embedder: stubEmbedder,
    });
    // Two DIFFERENT exact keys (distinct punctuation) → exact miss → semantic hit.
    await app.request('/v1/answers', ask({ question: 'what is loopscale?', collection_id: colId, top_k: 5 }));
    await app.request('/v1/answers', ask({ question: 'what is loopscale!', collection_id: colId, top_k: 5 }));
    expect(answer).toHaveBeenCalledTimes(1); // second served semantically
  });
});
