import { describe, expect, it } from 'vitest';

import { RagClient, type FetchLike } from '../client.js';

describe('Retrievals resource — M4 filter operators round-trip', () => {
  it('test_sdk_passes_ne_and_not_filter_verbatim', async () => {
    let body: unknown;
    const fetch: FetchLike = async (_u, init) => {
      body = init?.body;
      return new Response(JSON.stringify({ trace_id: 'trc_1', results: [] }), { status: 200 });
    };
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    const filter = { $not: { color: 'red' }, tag: { $ne: 'draft' } };
    await c.retrievals.create({ collection_id: 'col_1', query: 'q', filter });

    // The SDK must NOT strip/transform filter operators — body.filter deep-equals input.
    const sent = JSON.parse(body as string) as { filter: unknown };
    expect(sent.filter).toEqual(filter);
  });

  it('test_sdk_passes_or_nin_filter_verbatim', async () => {
    let body: unknown;
    const fetch: FetchLike = async (_u, init) => {
      body = init?.body;
      return new Response(JSON.stringify({ trace_id: 'trc_2', results: [] }), { status: 200 });
    };
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    const filter = { $or: [{ tag: { $in: ['a'] } }, { tag: { $nin: ['b'] } }] };
    await c.retrievals.create({ collection_id: 'col_1', query: 'q', filter });

    const sent = JSON.parse(body as string) as { filter: unknown };
    expect(sent.filter).toEqual(filter);
  });
});
