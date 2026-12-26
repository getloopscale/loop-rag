import { describe, expect, it } from 'vitest';

import { RagClient, type FetchLike } from '../client.js';

describe('Trash resource', () => {
  it('sends each call to its route, and removes at once only when asked to', async () => {
    const calls: string[] = [];
    const fetch: FetchLike = (url, init) => {
      calls.push(`${init?.method} ${url}`);
      return Promise.resolve(new Response('{}', { status: 200 }));
    };
    const { collections, documents, trash } = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    await trash.list();
    await trash.list({ limit: 5, offset: 10 });
    await trash.restore('p1');
    await trash.del('p1');
    await documents.del('p1');
    await documents.del('p1', { permanent: true });
    await collections.del('c1');
    await collections.del('c1', { permanent: true });
    expect(calls).toEqual([
      'GET http://h/v1/trash',
      'GET http://h/v1/trash?limit=5&offset=10',
      'POST http://h/v1/trash/p1/restore',
      'DELETE http://h/v1/trash/p1',
      'DELETE http://h/v1/documents/p1',
      'DELETE http://h/v1/documents/p1?permanent=true',
      'DELETE http://h/v1/collections/c1',
      'DELETE http://h/v1/collections/c1?permanent=true',
    ]);
  });
});
