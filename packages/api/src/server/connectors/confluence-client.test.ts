/**
 * M18 (T3.1) — ConfluenceClient adapter unit tests (hermetic, injected fetch).
 * Proves: lazy-cached cloudId, CQL search + `_links.next` cursor pagination, export_view
 * body fetch, and the typed error taxonomy (401 fatal / 404 skippable / 429 retryable).
 */
import { describe, expect, it, vi } from 'vitest';

import { AtlassianApiError, type AtlassianFetch } from './atlassian-error.js';
import { createConfluenceClient } from './confluence-client.js';

/** A fake fetch routing by URL substring: accessible-resources → sites; else → the handler. */
function fakeFetch(handler: (url: string) => { status?: number; headers?: Record<string, string>; body: unknown }): AtlassianFetch {
  return vi.fn(async (url: string) => {
    const r = url.includes('accessible-resources')
      ? { status: 200, headers: {}, body: [{ id: 'cid', url: 'https://acme.atlassian.net' }] }
      : handler(url);
    const headers = new Map(Object.entries(r.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    return { status: r.status ?? 200, headers: { get: (n: string) => headers.get(n.toLowerCase()) ?? null }, json: async () => r.body };
  });
}

const TOKEN = 'atlassian-access-token';

describe('ConfluenceClient', () => {
  it('searches pages and follows the _links.next cursor across pages', async () => {
    const fetchImpl = fakeFetch((url) =>
      url.includes('cursor=PAGE2')
        ? { body: { results: [{ id: 'p2', title: 'Second', version: { when: '2026-02-02T00:00:00Z' } }], _links: {} } }
        : { body: { results: [{ id: 'p1', title: 'First', version: { when: '2026-01-01T00:00:00Z' } }], _links: { next: '/rest/api/content/search?cursor=PAGE2&limit=100' } } },
    );
    const client = createConfluenceClient(TOKEN, fetchImpl);
    const first = await client.searchPages({ cql: 'type=page' });
    expect(first.pages).toMatchObject([{ id: 'p1', title: 'First', lastModified: '2026-01-01T00:00:00Z' }]);
    expect(first.nextCursor).toBe('PAGE2');
    const second = await client.searchPages({ cql: 'type=page', cursor: 'PAGE2' });
    expect(second.pages[0]!.id).toBe('p2');
    expect(second.nextCursor).toBe('');
  });

  it('fetches a page body from export_view', async () => {
    const client = createConfluenceClient(TOKEN, fakeFetch(() => ({ body: { body: { export_view: { value: '<p>Hello</p>' } } } })));
    expect(await client.getPageBody('p1')).toBe('<p>Hello</p>');
  });

  it('resolves the cloudId once and caches it across calls', async () => {
    const fetchImpl = fakeFetch(() => ({ body: { results: [], _links: {} } }));
    const client = createConfluenceClient(TOKEN, fetchImpl);
    await client.searchPages({ cql: 'type=page' });
    await client.getPageBody('p1');
    const calls = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as string);
    expect(calls.filter((u) => u.includes('accessible-resources')).length).toBe(1); // resolved once, cached
    expect(calls.some((u) => u.includes('/ex/confluence/cid/wiki/rest/api'))).toBe(true);
  });

  it('sends the access token as a Bearer header', async () => {
    const fetchImpl = fakeFetch(() => ({ body: { results: [], _links: {} } }));
    await createConfluenceClient(TOKEN, fetchImpl).searchPages({ cql: 'type=page' });
    const contentCall = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls.find((c) => (c[0] as string).includes('/content/search')) as [string, { headers: Record<string, string> }];
    expect(contentCall[1].headers['Authorization']).toBe(`Bearer ${TOKEN}`);
  });

  // NEGATIVE — a 401 → fatal; 404 → skippable; 429 → retryable with Retry-After.
  it('maps a 401 to a fatal AtlassianApiError', async () => {
    const client = createConfluenceClient(TOKEN, fakeFetch(() => ({ status: 401, body: {} })));
    await expect(client.searchPages({ cql: 'x' })).rejects.toMatchObject({ name: 'AtlassianApiError', fatal: true, retryable: false });
  });

  it('maps a 403 (permission lost) to a fatal AtlassianApiError', async () => {
    const client = createConfluenceClient(TOKEN, fakeFetch(() => ({ status: 403, body: {} })));
    await expect(client.searchPages({ cql: 'x' })).rejects.toMatchObject({ name: 'AtlassianApiError', fatal: true, retryable: false });
  });

  it('maps a 404 to a skippable AtlassianApiError', async () => {
    const client = createConfluenceClient(TOKEN, fakeFetch(() => ({ status: 404, body: {} })));
    await expect(client.getPageBody('gone')).rejects.toMatchObject({ name: 'AtlassianApiError', skippable: true });
  });

  it('maps a 429 to a retryable AtlassianApiError with Retry-After', async () => {
    const client = createConfluenceClient(TOKEN, fakeFetch(() => ({ status: 429, headers: { 'retry-after': '4' }, body: {} })));
    await expect(client.searchPages({ cql: 'x' })).rejects.toMatchObject({ name: 'AtlassianApiError', retryable: true, retryAfter: 4 });
  });

  it('a 5xx is retryable', async () => {
    const client = createConfluenceClient(TOKEN, fakeFetch(() => ({ status: 503, body: {} })));
    const err = await client.searchPages({ cql: 'x' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AtlassianApiError);
    expect((err as AtlassianApiError).retryable).toBe(true);
  });
});
