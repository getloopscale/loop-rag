/**
 * M21 T2.1 — Connectors resource: route-name + payload assertions against the live
 * handler contract (per the "SDK review vs live handlers" convention). Proves `connect`
 * puts the provider in the PATH (not the body) and the credential is forwarded verbatim.
 */
import { describe, expect, it } from 'vitest';

import { RagClient, type FetchLike } from '../client.js';
import { CursorPage } from '../pagination.js';

function recordingFetch(body: unknown, status = 200): { fetch: FetchLike; last: () => { url: string; init?: RequestInit } } {
  let last: { url: string; init?: RequestInit } = { url: '' };
  const fetch: FetchLike = (url, init) => {
    last = { url, ...(init ? { init } : {}) };
    return Promise.resolve(new Response(status === 204 ? null : JSON.stringify(body), { status }));
  };
  return { fetch, last: () => last };
}

const CONN = { id: 'conn_1', workspace_id: 'ws1', collection_id: 'c1', provider_id: 'dropbox', status: 'active', cursor: null, created_at: 't', updated_at: 't' };

describe('Connectors resource (M21 T2.1)', () => {
  it('connect posts to the provider path with the credential body (no provider in body)', async () => {
    const { fetch, last } = recordingFetch(CONN, 201);
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    const out = await c.connectors.connect({ provider: 'dropbox', collection_id: 'c1', refresh_token: 'r' });
    expect(out).toEqual(CONN);
    expect(last().url).toBe('http://h/v1/connectors/dropbox/connect');
    expect(last().init?.method).toBe('POST');
    expect(last().init?.body).toBe(JSON.stringify({ collection_id: 'c1', refresh_token: 'r' }));
  });

  it('sync posts to /v1/connectors/:id/sync', async () => {
    const { fetch, last } = recordingFetch({ status: 'enqueued', connection_id: 'conn_1' }, 202);
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    await c.connectors.sync('conn_1');
    expect(last().url).toBe('http://h/v1/connectors/conn_1/sync');
    expect(last().init?.method).toBe('POST');
  });

  it('sync can read again only the items that failed, and failedItems lists them', async () => {
    const item = { external_id: 'a7', name: 'Plan', failure: { step: 'read', code: 'too_large', message: 'm' } };
    const { fetch, last } = recordingFetch({ items: [item], next_cursor: null });
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    await c.connectors.sync('conn_1', { onlyFailed: true });
    expect(last().url).toBe('http://h/v1/connectors/conn_1/sync?only_failed=true');
    expect(await (await c.connectors.failedItems('conn_1')).toArray()).toEqual([item]);
    expect(last().url).toContain('/v1/connectors/conn_1/failed-items');
  });

  it('readers asks who reads each item, and about one person', async () => {
    const item = { external_id: 'a7', name: 'Plan', document_id: 'doc_1', readers: ['anyone'], unknown: null, can_read: true, refusal: null };
    const { fetch, last } = recordingFetch({ items: [item], next_cursor: null });
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    expect(await (await c.connectors.readers('conn_1', { email: 'ana@example.com', search: 'plan' })).toArray()).toEqual([item]);
    expect(last().url).toContain('/v1/connectors/conn_1/readers?');
    expect(new URL(last().url).searchParams.get('email')).toBe('ana@example.com');
  });

  it('list returns a CursorPage over /v1/connectors', async () => {
    const { fetch, last } = recordingFetch({ items: [CONN] });
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    const page = await c.connectors.list();
    expect(page).toBeInstanceOf(CursorPage);
    expect(await page.toArray()).toEqual([CONN]);
    expect(last().url).toContain('/v1/connectors');
  });

  it('get fetches /v1/connectors/:id', async () => {
    const { fetch, last } = recordingFetch(CONN);
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    await c.connectors.get('conn_1');
    expect(last().url).toBe('http://h/v1/connectors/conn_1');
    expect(last().init?.method).toBe('GET');
  });

  it('del deletes /v1/connectors/:id', async () => {
    const { fetch, last } = recordingFetch(null, 204);
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    await c.connectors.del('conn_1');
    expect(last().url).toBe('http://h/v1/connectors/conn_1');
    expect(last().init?.method).toBe('DELETE');
  });

  it('is attached to the client', () => {
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h' });
    expect(typeof c.connectors.connect).toBe('function');
  });
});
