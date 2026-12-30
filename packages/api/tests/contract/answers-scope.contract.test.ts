/** Which collections a question searches, and the turns before it (#375, #376). */
import type { Answer } from 'looprag-contract/answer';
import { createMemoryCache } from 'looprag-core/caches';
import type { AnswerOptions, Pipeline } from 'looprag-core/pipeline';
import { beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';

describe('the scope of a question', () => {
  const received: AnswerOptions[] = [];
  let ids: string[];
  let collections: ReturnType<typeof createInMemoryCollectionsRepository>;
  let ask: (body: object, path?: string) => Promise<{ status: number; body: Record<string, unknown>; text: string }>;

  beforeEach(async () => {
    received.length = 0;
    collections = createInMemoryCollectionsRepository();
    const created = await Promise.all(['people', 'support', 'legal'].map((name) => collections.create('default', { name })));
    await collections.create('another', { name: 'secret' });
    ids = created.map((collection) => collection.id).sort();
    const now = new Date().toISOString();
    const pipeline = {
      answer: (_question: string, opts: AnswerOptions): Promise<Answer> => {
        received.push(opts);
        return Promise.resolve({ id: 'ans_abcdefghijklmnopqrstuvwx', status: 'completed', answer: 'a', outcome: 'answered', citations: [], retrieved_chunks: [], trace_id: 'trc_t', created_at: now, updated_at: now });
      },
      async *answerStream(_question: string, opts: AnswerOptions) {
        received.push(opts);
        yield await Promise.resolve({ type: 'done', id: 'ans_1', trace_id: 'trc_t', created_at: now, outcome: 'answered', has_sources: false });
      },
    } as unknown as Pipeline;
    const app = createApp({ collectionsRepository: collections, pipeline, cache: createMemoryCache() });
    ask = async (body, path = '/v1/answers') => {
      const res = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'q', ...body }) });
      const text = await res.text();
      return { status: res.status, text, body: text.startsWith('{') ? (JSON.parse(text) as Record<string, unknown>) : {} };
    };
  });

  it('is every collection of the workspace when the request names none, and the answer says which', async () => {
    expect((await ask({})).body['collection_ids']).toEqual(ids);
    expect(received[0]).toMatchObject({ collection: ids, workspaceId: 'default' });
    expect((await ask({}, '/v1/answers/stream')).text).toContain(JSON.stringify(ids));
  });

  it('is the collections of the request', async () => {
    expect((await ask({ collection_ids: [ids[2], ids[0]] })).body['collection_ids']).toEqual([ids[0], ids[2]]);
    expect((await ask({ collection_id: ids[1] })).body['collection_ids']).toEqual([ids[1]]);
    expect(received.map((opts) => opts.collection)).toEqual([[ids[0], ids[2]], ids[1]]);
  });

  it('refuses a collection of another workspace, both fields at once, and an empty list', async () => {
    const [other] = await collections.list('another');
    expect(await ask({ collection_ids: [ids[0], other!.id] })).toMatchObject({ status: 404, body: { id: other!.id } });
    expect((await ask({ collection_id: ids[0], collection_ids: ids })).status).toBe(422);
    expect((await ask({ collection_ids: [] })).status).toBe(422);
    expect(received).toHaveLength(0);
  });

  it('is answered again after a document of any of the collections changes', async () => {
    await ask({});
    await ask({});
    expect(received).toHaveLength(1);
    await collections.bumpCacheEpoch('default', ids[1]!);
    await ask({});
    expect(received).toHaveLength(2);
  });

  it('does not take from the cache an answer to other turns, or with another limit for each document', async () => {
    const turns = [{ question: 'Can I bring a dog?', answer: 'No.' }];
    for (const body of [{}, { previous_turns: turns }, { previous_turns: [{ question: 'Can I park?', answer: 'Yes.' }] }, { max_chunks_per_document: 1 }, { recency_bias: true }]) await ask(body);
    expect(received).toHaveLength(5);
    expect(received[1]?.previous_turns).toEqual(turns);
  });
});
