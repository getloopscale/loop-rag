import { describe, expect, it } from 'vitest';

import { RagClient, type FetchLike } from '../client.js';
import { CursorPage } from '../pagination.js';
import { ROUTES } from '../routes.js';

function recordingFetch(body: unknown): { fetch: FetchLike; last: () => { url: string; init?: RequestInit } } {
  let last: { url: string; init?: RequestInit } = { url: '' };
  const fetch: FetchLike = async (url, init) => {
    last = { url, ...(init ? { init } : {}) };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  return { fetch, last: () => last };
}

describe('Collections resource (T2.2)', () => {
  it('test_collections_create_posts_body', async () => {
    const { fetch, last } = recordingFetch({ id: 'c1', name: 'docs' });
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    const out = await c.collections.create({ name: 'docs' } as never);
    expect(out).toEqual({ id: 'c1', name: 'docs' });
    expect(last().url).toBe('http://h/v1/collections');
    expect(last().init?.method).toBe('POST');
    expect(last().init?.body).toBe(JSON.stringify({ name: 'docs' }));
  });

  it('test_collections_list_returns_cursorpage', async () => {
    const { fetch } = recordingFetch({ data: [{ id: 'c1' }], has_more: false, next: null });
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    const page = await c.collections.list();
    expect(page).toBeInstanceOf(CursorPage);
    expect(await page.toArray()).toEqual([{ id: 'c1' }]);
  });

  it('test_resource_methods_attached_to_client', () => {
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h' });
    for (const ns of [
      c.collections,
      c.documents,
      c.chunks,
      c.elements,
      c.retrievals,
      c.answers,
      c.webhookEndpoints,
      c.apiKeys,
      c.members,
    ]) {
      expect(ns).toBeDefined();
    }
  });

  it('test_route_manifest_has_no_duplicate_entries', () => {
    const seen = new Set<string>();
    for (const r of ROUTES) {
      const key = `${r.method} ${r.path}`;
      expect(seen.has(key), `duplicate ${key}`).toBe(false);
      seen.add(key);
    }
  });
});
