import { describe, expect, it } from 'vitest';

import { RagClient, type FetchLike } from '../client.js';

describe('Wiki resource', () => {
  it('sends each call of the history to its route', async () => {
    const calls: string[] = [];
    const fetch: FetchLike = (url, init) => {
      calls.push(`${init?.method} ${url}${typeof init?.body === 'string' ? ` ${init.body}` : ''}`);
      return Promise.resolve(new Response('{}', { status: 200 }));
    };
    const { wiki } = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    await wiki.versions('p1');
    await wiki.versions('p1', { limit: 5, before: 9 });
    await wiki.version('p1', 3);
    await wiki.diff('p1', 2);
    await wiki.diff('p1', 2, 4);
    await wiki.restore('p1', 2);
    expect(calls).toEqual([
      'GET http://h/v1/wiki/pages/p1/versions',
      'GET http://h/v1/wiki/pages/p1/versions?limit=5&before=9',
      'GET http://h/v1/wiki/pages/p1/versions/3',
      'GET http://h/v1/wiki/pages/p1/diff?from=2',
      'GET http://h/v1/wiki/pages/p1/diff?from=2&to=4',
      'POST http://h/v1/wiki/pages/p1/restore {"version":2}',
    ]);
  });
});
