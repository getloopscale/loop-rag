/**
 * Issue #68 (T1.1) — URL-fetch typed-error tests.
 *
 * A failing server-side URL fetch MUST surface as a typed `UrlFetchError`
 * (never a generic Error that reaches Hono's onError → 500). Covers the three
 * failure modes: network rejection, non-2xx upstream, oversized body.
 */
import { describe, expect, it, vi } from 'vitest';

import type { PinnedUrl } from '../webhooks/url-safety.js';

import { fetchDocumentContent, fetchPinned, UrlFetchError } from './documents-url-fetch.js';

const PINNED: PinnedUrl = { url: new URL('https://example.com/doc'), pinnedIp: undefined };
const SAFE = new URL('https://example.com/doc');

/** Build a minimal fake Response for fetchPinned's injected fetchImpl. */
function fakeResponse(over: { ok?: boolean; status?: number; contentLength?: string | null; contentType?: string; body?: string }): Response {
  const headers = new Map<string, string>();
  if (over.contentLength !== undefined && over.contentLength !== null) headers.set('content-length', over.contentLength);
  if (over.contentType !== undefined) headers.set('content-type', over.contentType);
  return {
    ok: over.ok ?? true,
    status: over.status ?? 200,
    headers: { get: (k: string) => headers.get(k.toLowerCase()) ?? null },
    body: new Response(over.body ?? '').body,
  } as unknown as Response;
}

describe('UrlFetchError + fetchDocumentContent (issue #68 T1.1)', () => {
  it('wraps a rejecting fetcher as UrlFetchError kind=network', async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(fetchDocumentContent(fetcher, PINNED, SAFE, 1_000)).rejects.toMatchObject({
      name: 'UrlFetchError',
      kind: 'network',
    });
  });

  it('returns content unchanged on the happy path (no regression)', async () => {
    const fetcher = vi.fn(async () => 'hello world');
    await expect(fetchDocumentContent(fetcher, PINNED, SAFE, 1_000)).resolves.toBe('hello world');
    expect(fetcher).toHaveBeenCalledWith('https://example.com/doc');
  });

  it('a UrlFetchError from the inner path is propagated as-is (not double-wrapped)', async () => {
    // fetcher path throws a typed error already → must not become kind=network
    const fetcher = vi.fn(async () => {
      throw new UrlFetchError('too_large', undefined, 'boom');
    });
    await expect(fetchDocumentContent(fetcher, PINNED, SAFE, 1_000)).rejects.toMatchObject({ kind: 'too_large' });
  });
});

describe('what a fetched page leaves in the document', () => {
  const fetchPage = (contentType: string, body: string) =>
    fetchPinned(PINNED, 1_000, undefined, async () => fakeResponse({ contentType, body }));
  const html = '<!doctype html><html><head><style>a{}</style></head><body><nav>Menu</nav><h1>Férias</h1><p>30 dias.</p><script>x()</script></body></html>';

  it.each(['text/html; charset=utf-8', 'TEXT/HTML', 'application/xhtml+xml'])('is Markdown for %s', async (type) => {
    await expect(fetchPage(type, html)).resolves.toBe('# Férias\n\n30 dias.');
  });

  it('is refused as too large when the page has too many elements', async () => {
    const page = '<b><i><p>'.repeat(200_000);
    const response = async () => fakeResponse({ contentType: 'text/html', body: page });
    await expect(fetchPinned(PINNED, 10_000_000, undefined, response)).rejects.toMatchObject({ kind: 'too_large' });
  });

  it('is the same text for anything else', async () => {
    await expect(fetchPage('text/plain', '<b>literal</b>')).resolves.toBe('<b>literal</b>');
  });
});

describe('fetchPinned typed throws (issue #68 T1.1)', () => {
  it('stops reading a body of undeclared size at the limit', async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        if (sent > 100) controller.close();
        else controller.enqueue(new Uint8Array(1_000));
      },
    });
    await expect(fetchPinned(PINNED, 5_000, undefined, async () => new Response(endless))).rejects.toMatchObject({ kind: 'too_large' });
    expect(sent).toBeLessThan(20);
  });

  it('throws UrlFetchError kind=upstream_status on a non-2xx response', async () => {
    const fetchImpl = vi.fn(async () => fakeResponse({ ok: false, status: 503 }));
    await expect(fetchPinned(PINNED, 1_000, undefined, fetchImpl)).rejects.toMatchObject({
      name: 'UrlFetchError',
      kind: 'upstream_status',
      status: 503,
    });
  });

  it('throws UrlFetchError kind=too_large when content-length exceeds the cap', async () => {
    const fetchImpl = vi.fn(async () => fakeResponse({ ok: true, contentLength: '2000' }));
    await expect(fetchPinned(PINNED, 1_000, undefined, fetchImpl)).rejects.toMatchObject({ kind: 'too_large' });
  });

  it('throws UrlFetchError kind=too_large when the decoded body exceeds the cap', async () => {
    const fetchImpl = vi.fn(async () => fakeResponse({ ok: true, contentLength: null, body: 'x'.repeat(2000) }));
    await expect(fetchPinned(PINNED, 1_000, undefined, fetchImpl)).rejects.toMatchObject({ kind: 'too_large' });
  });

  it('returns the body text on a 2xx within the cap', async () => {
    const fetchImpl = vi.fn(async () => fakeResponse({ ok: true, body: 'ok' }));
    await expect(fetchPinned(PINNED, 1_000, undefined, fetchImpl)).resolves.toBe('ok');
  });
});
