/**
 * M9 T4.2 — exact answer-cache contract tests. Proves: a second identical
 * request is a cache HIT (pipeline runs once); an epoch bump INVALIDATES the
 * cached answer (next request is a miss); and a no-op cache disables caching.
 */
import { createMemoryCache, createNoopCache } from 'looprag-core/caches';
import type { Answer } from 'looprag-contract/answer';
import type { Pipeline } from 'looprag-core/pipeline';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';

function spyPipeline(): { pipeline: Pipeline; answer: ReturnType<typeof vi.fn> } {
  const baseAnswer: Answer = {
    id: 'ans_abcdefghijklmnopqrstuvwx',
    status: 'completed',
    answer: 'cached answer body',
    citations: [],
    retrieved_chunks: [],
    trace_id: 'trc_test',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const answer = vi.fn(async () => baseAnswer);
  const pipeline: Pipeline = {
    ingest: vi.fn(),
    query: vi.fn(),
    answer,
    async *answerStream() {
      yield { type: 'done' as const, outcome: 'answered' as const, has_sources: true, id: 'ans_x', trace_id: 'trc_x', created_at: '' };
    },
  };
  return { pipeline, answer };
}

const ask = (body: unknown) =>
  ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }) as const;

describe('POST /v1/answers — exact cache (M9 T4.2)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let colId: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    colId = (await collectionsRepo.create('default', { name: 'c', metadata: {} })).id;
  });

  afterEach(() => vi.unstubAllEnvs());

  it('a second identical request is a cache hit (pipeline runs once)', async () => {
    const { pipeline, answer } = spyPipeline();
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline, cache: createMemoryCache() });
    const req = { question: 'what is loopscale?', collection_id: colId, top_k: 5 };
    const r1 = await app.request('/v1/answers', ask(req));
    const r2 = await app.request('/v1/answers', ask(req));
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(answer).toHaveBeenCalledTimes(1); // second served from cache
  });

  it('an epoch bump invalidates the cached answer (next request is a miss)', async () => {
    const { pipeline, answer } = spyPipeline();
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline, cache: createMemoryCache() });
    const req = { question: 'what is loopscale?', collection_id: colId, top_k: 5 };
    await app.request('/v1/answers', ask(req)); // miss → compute (epoch 0)
    await collectionsRepo.bumpCacheEpoch('default', colId); // corpus mutation
    await app.request('/v1/answers', ask(req)); // epoch 1 → miss → compute
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it.each([['LOOPRAG_ANSWER_MODEL'], ['LOOPRAG_CHOICE_MODEL']])('does not serve the answer of another model (%s)', async (setting) => {
    const { pipeline, answer } = spyPipeline();
    const cache = createMemoryCache();
    const req = { question: 'what is loopscale?', collection_id: colId, top_k: 5 };
    const askWith = async (model: string): Promise<void> => {
      vi.stubEnv(setting, model);
      const app = createApp({ collectionsRepository: collectionsRepo, pipeline, cache });
      expect((await app.request('/v1/answers', ask(req))).status).toBe(200);
    };
    await askWith('');
    await askWith('gpt-6-luna');
    expect(answer, 'the default, by its name').toHaveBeenCalledTimes(1);
    await askWith('gpt-6.1-sol');
    expect(answer).toHaveBeenCalledTimes(2);
    await askWith('gpt-6.1-sol');
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it('does not serve the answer of before to a change that is being measured', async () => {
    const { pipeline, answer } = spyPipeline();
    const cache = createMemoryCache();
    for (const trials of ['', 'closest', 'closest, joined', 'joined,closest']) {
      vi.stubEnv('LOOPRAG_TRIALS', trials);
      const app = createApp({ collectionsRepository: collectionsRepo, pipeline, cache });
      await app.request('/v1/answers', ask({ question: 'q', collection_id: colId }));
    }
    expect(answer, 'the last two are the same changes').toHaveBeenCalledTimes(3);

    vi.stubEnv('LOOPRAG_TRIALS', 'closets');
    expect(() => createApp({ collectionsRepository: collectionsRepo, pipeline, cache })).toThrow(/LOOPRAG_TRIALS.*closets/u);
  });

  it('a no-op cache disables caching (pipeline runs every time)', async () => {
    const { pipeline, answer } = spyPipeline();
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline, cache: createNoopCache() });
    const req = { question: 'what is loopscale?', collection_id: colId, top_k: 5 };
    await app.request('/v1/answers', ask(req));
    await app.request('/v1/answers', ask(req));
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it('a different question is a separate cache entry (no false hit)', async () => {
    const { pipeline, answer } = spyPipeline();
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline, cache: createMemoryCache() });
    await app.request('/v1/answers', ask({ question: 'q1', collection_id: colId, top_k: 5 }));
    await app.request('/v1/answers', ask({ question: 'q2', collection_id: colId, top_k: 5 }));
    expect(answer).toHaveBeenCalledTimes(2);
  });
});
