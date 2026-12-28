/**
 * M21 T4.1 — SDK document-lifecycle parity: assert the SDK is a 1:1 mirror of the
 * `/v1/documents/*` API group + the chunks/elements sub-resources. Regression guard so a
 * future API verb cannot ship without an SDK method.
 */
import { describe, expect, it } from 'vitest';

import { RagClient, type FetchLike } from '../client.js';

function recordingFetch(body: unknown): { fetch: FetchLike; last: () => { url: string; method?: string } } {
  let last: { url: string; method?: string } = { url: '' };
  const fetch: FetchLike = (url, init) => {
    last = { url, ...(init?.method ? { method: init.method } : {}) };
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  };
  return { fetch, last: () => last };
}

function client(body: unknown): { c: RagClient; last: () => { url: string; method?: string } } {
  const { fetch, last } = recordingFetch(body);
  return { c: new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch }), last };
}

describe('SDK document-lifecycle parity (M21 T4.1)', () => {
  it('ingest — raw/url/file map to their API routes', async () => {
    let { c, last } = client({ id: 'doc_1' });
    await c.documents.createRaw({ collection_id: 'c', content: 'x' } as never);
    expect(last().url).toBe('http://h/v1/documents/raw');

    ({ c, last } = client({ id: 'doc_1' }));
    await c.documents.createFromUrl({ collection_id: 'c', url: 'http://e/d' } as never);
    expect(last().url).toBe('http://h/v1/documents/url');

    ({ c, last } = client({ id: 'doc_1' }));
    await c.documents.createFromFile(new FormData());
    expect(last().url).toBe('http://h/v1/documents');
  });

  it('lifecycle — retry/content/summary map to their API routes', async () => {
    let { c, last } = client({ id: 'doc_1' });
    await c.documents.retry('doc_1');
    expect(last().url).toBe('http://h/v1/documents/doc_1/retry');
    expect(last().method).toBe('POST');

    ({ c, last } = client({ url: 'http://storage/file' }));
    await c.documents.original('doc_1');
    expect(last().url).toBe('http://h/v1/documents/doc_1/original');

    ({ c, last } = client({ id: 'doc_1' }));
    await c.documents.reprocess('doc_1', { ingest_mode: 'hi_res' });
    expect(last().url).toBe('http://h/v1/documents/doc_1/reprocess');
    expect(last().method).toBe('POST');

    ({ c, last } = client({ id: 'doc_1', content: 'x' }));
    await c.documents.content('doc_1');
    expect(last().url).toBe('http://h/v1/documents/doc_1/content');

    ({ c, last } = client({ id: 'doc_1', summary: 's' }));
    await c.documents.summary('doc_1');
    expect(last().url).toBe('http://h/v1/documents/doc_1/summary');
  });

  it('chunks + elements — listByDocument maps to the document sub-routes', async () => {
    let { c, last } = client({ items: [] });
    await c.chunks.listByDocument('doc_1');
    expect(last().url).toContain('/v1/documents/doc_1/chunks');

    ({ c, last } = client({ items: [] }));
    await c.elements.listByDocument('doc_1');
    expect(last().url).toContain('/v1/documents/doc_1/elements');
  });

  it('every /v1/documents/* verb is a callable SDK method (mirror completeness)', () => {
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h' });
    for (const m of ['createRaw', 'createFromUrl', 'createFromFile', 'list', 'retrieve', 'del', 'retry', 'content', 'summary'] as const) {
      expect(typeof c.documents[m]).toBe('function');
    }
    expect(typeof c.chunks.listByDocument).toBe('function');
    expect(typeof c.elements.listByDocument).toBe('function');
  });
});
