/** Paging of the document lists, on the in-memory store. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createInMemoryDocumentsRepository } from '../../src/server/store/documents-store.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

async function setup(documents: number) {
  const documentsRepository = createInMemoryDocumentsRepository();
  for (let n = 0; n < documents; n++) {
    // Documents of the same millisecond are ordered by id, which is random.
    vi.setSystemTime(Date.UTC(2026, 11, 1) + n);
    await documentsRepository.create('default', {
      collection_id: 'col_a',
      name: `${n}.md`,
      source_type: n % 2 === 0 ? 'wiki' : 'raw',
      sha256_hash: `h${n}`,
      metadata: { raw_content: `text ${n}`, team: 'support' },
    });
  }
  const app = createApp({ documentsRepository });
  return async (path: string) => {
    const res = await app.request(path);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- response bodies of two routes
    return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, any> };
  };
}

describe('GET /v1/documents', () => {
  it('returns a page with the cursor of the next one, and null at the end', async () => {
    const get = await setup(5);
    const first = await get('/v1/documents?limit=3');
    expect(first.body['items']).toHaveLength(3);
    expect(first.headers.get('x-total-count')).toBe('5');

    const last = await get(`/v1/documents?limit=3&cursor=${encodeURIComponent(first.body['next_cursor'] as string)}`);
    expect(last.body['items']).toHaveLength(2);
    expect(last.body['next_cursor']).toBeNull();
    const ids = [...first.body['items'], ...last.body['items']].map((d: { id: string }) => d.id);
    expect(new Set(ids).size).toBe(5);
  });

  it('has no next cursor when the last page is full', async () => {
    const get = await setup(4);
    expect((await get('/v1/documents?limit=4')).body['next_cursor']).toBeNull();
  });

  it('leaves the text out of the items', async () => {
    const get = await setup(1);
    expect((await get('/v1/documents')).body['items'][0].metadata).toEqual({ team: 'support' });
  });

  it.each(['/v1/documents?cursor=nonsense', '/v1/wiki/pages?collection_id=col_a&cursor=nonsense'])(
    'refuses a cursor it did not make: %s',
    async (path) => {
      const get = await setup(1);
      const res = await get(path);
      expect(res.status).toBe(400);
      expect(res.body['error']).toBe('invalid_cursor');
    },
  );
});

describe('GET /v1/wiki/pages', () => {
  it('counts only wiki pages in a page of the list', async () => {
    const get = await setup(6);
    const first = await get('/v1/wiki/pages?collection_id=col_a&limit=2');
    expect(first.body['items'].map((p: { name: string }) => p.name)).toEqual(['0.md', '2.md']);
    const rest = await get(
      `/v1/wiki/pages?collection_id=col_a&limit=2&cursor=${encodeURIComponent(first.body['next_cursor'] as string)}`,
    );
    expect(rest.body['items'].map((p: { name: string }) => p.name)).toEqual(['4.md']);
    expect(rest.body['next_cursor']).toBeNull();
  });
});
