/**
 * M16 — web-page-fetcher tests: the robots.txt policy wrapper + the redirect/byte-cap/
 * content-type logic of the fetch adapter, all via an injected fetch (no network, no undici).
 */
import { describe, expect, it, vi } from 'vitest';

import {
  createRobotsChecker,
  fetchPageVia,
  pinPublicIp,
  SsrfBlockedError,
  PageTooLargeError,
  TooManyRedirectsError,
  type RawFetch,
} from './web-page-fetcher.js';

/** Build a fake `RawFetch` returning scripted responses per URL. */
function fakeFetch(handler: (url: string) => { status: number; headers: Record<string, string>; body: string }): RawFetch {
  return vi.fn(async (url: string) => {
    const r = handler(url);
    const headers = new Map(Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), v]));
    let cancelled = false;
    return {
      status: r.status,
      headers: { get: (n: string) => headers.get(n.toLowerCase()) ?? null },
      body: {
        getReader() {
          let done = false;
          return {
            read: async () => {
              if (done || cancelled) return { done: true, value: undefined };
              done = true;
              return { done: false, value: new TextEncoder().encode(r.body) };
            },
            releaseLock: () => undefined,
          };
        },
        cancel: async () => { cancelled = true; },
      },
    };
  });
}

const OK_HTML = { status: 200, headers: { 'content-type': 'text/html' }, body: '<html><body>hi</body></html>' };

describe('createRobotsChecker', () => {
  it('test_robots_2xx_honored', async () => {
    const rawFetch = fakeFetch(() => ({ status: 200, headers: { 'content-type': 'text/plain' }, body: 'User-agent: *\nDisallow: /private' }));
    const robots = await createRobotsChecker('https://example.com', 'LoopKnowledgeBot', { rawFetch });
    expect(robots.isAllowed('https://example.com/public')).toBe(true);
    expect(robots.isAllowed('https://example.com/private/secret')).toBe(false);
  });

  it('test_robots_404_allow_all', async () => {
    const rawFetch = fakeFetch(() => ({ status: 404, headers: {}, body: '' }));
    const robots = await createRobotsChecker('https://example.com', 'LoopKnowledgeBot', { rawFetch });
    expect(robots.isAllowed('https://example.com/anything')).toBe(true);
  });

  it('test_robots_5xx_disallow_all (conservative)', async () => {
    const rawFetch = fakeFetch(() => ({ status: 503, headers: {}, body: '' }));
    const robots = await createRobotsChecker('https://example.com', 'LoopKnowledgeBot', { rawFetch });
    expect(robots.isAllowed('https://example.com/anything')).toBe(false);
  });
});

describe('fetchPageVia', () => {
  const publicResolve = vi.fn(async () => [{ address: '93.184.216.34' }]);

  it('returns the page body + content-type on a 200 text/html', async () => {
    const rawFetch = fakeFetch(() => OK_HTML);
    const page = await fetchPageVia('https://example.com/', { rawFetch, resolve: publicResolve });
    expect(page?.status).toBe(200);
    expect(page?.contentType).toContain('text/html');
    expect(page?.body).toContain('hi');
  });

  it('test_fetcher_skips_non_html_content_type', async () => {
    const rawFetch = fakeFetch(() => ({ status: 200, headers: { 'content-type': 'application/pdf' }, body: '%PDF' }));
    const page = await fetchPageVia('https://example.com/x.pdf', { rawFetch, resolve: publicResolve });
    expect(page).toBeNull(); // non-HTML skipped
  });

  it('test_fetcher_aborts_oversized_body', async () => {
    const big = 'x'.repeat(2000);
    const rawFetch = fakeFetch(() => ({ status: 200, headers: { 'content-type': 'text/html' }, body: big }));
    await expect(fetchPageVia('https://example.com/big', { rawFetch, resolve: publicResolve, maxBytes: 1000 }))
      .rejects.toThrow(/too large/i);
  });

  it('test_fetcher_rejects_redirect_to_internal_host', async () => {
    // a 302 whose Location resolves to a private IP → SsrfBlockedError on the hop re-check.
    const rawFetch = fakeFetch((url) =>
      url === 'https://example.com/start'
        ? { status: 302, headers: { location: 'http://internal.evil/' }, body: '' }
        : OK_HTML,
    );
    const resolve = vi.fn(async (host: string) => [{ address: host === 'internal.evil' ? '169.254.169.254' : '93.184.216.34' }]);
    await expect(fetchPageVia('https://example.com/start', { rawFetch, resolve })).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('follows a redirect to a public host and returns the final page', async () => {
    const rawFetch = fakeFetch((url) =>
      url === 'https://example.com/start'
        ? { status: 301, headers: { location: 'https://example.com/final' }, body: '' }
        : OK_HTML,
    );
    const page = await fetchPageVia('https://example.com/start', { rawFetch, resolve: publicResolve });
    expect(page?.body).toContain('hi');
  });

  it('caps the redirect chain (too many hops → TooManyRedirectsError)', async () => {
    let n = 0;
    const rawFetch = fakeFetch(() => ({ status: 302, headers: { location: `https://example.com/hop${n++}` }, body: '' }));
    await expect(fetchPageVia('https://example.com/start', { rawFetch, resolve: publicResolve, maxRedirects: 3 }))
      .rejects.toBeInstanceOf(TooManyRedirectsError);
  });

  it('oversized body throws a typed PageTooLargeError', async () => {
    const rawFetch = fakeFetch(() => ({ status: 200, headers: { 'content-type': 'text/html' }, body: 'x'.repeat(2000) }));
    await expect(fetchPageVia('https://example.com/big', { rawFetch, resolve: publicResolve, maxBytes: 1000 }))
      .rejects.toBeInstanceOf(PageTooLargeError);
  });

  it('a redirect with no Location returns null', async () => {
    const rawFetch = fakeFetch(() => ({ status: 302, headers: {}, body: '' }));
    const page = await fetchPageVia('https://example.com/x', { rawFetch, resolve: publicResolve });
    expect(page).toBeNull();
  });

  it('a non-2xx/non-3xx returns a status object with an empty body', async () => {
    const rawFetch = fakeFetch(() => ({ status: 404, headers: { 'content-type': 'text/html' }, body: '' }));
    const page = await fetchPageVia('https://example.com/missing', { rawFetch, resolve: publicResolve });
    expect(page).toMatchObject({ status: 404, body: '' });
  });

  it('blocks a seed whose host resolves to a private IP (pre-fetch guard)', async () => {
    const rawFetch = fakeFetch(() => OK_HTML);
    const resolve = vi.fn(async () => [{ address: '10.0.0.5' }]);
    await expect(fetchPageVia('http://internal.test/', { rawFetch, resolve })).rejects.toBeInstanceOf(SsrfBlockedError);
    expect(rawFetch).not.toHaveBeenCalled(); // never fetched
  });
});

describe('pinPublicIp (the production undici SSRF-pinning callback)', () => {
  it('pins a validated public address', async () => {
    const resolve = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const pinned = await pinPublicIp('example.com', resolve);
    expect(pinned.address).toBe('93.184.216.34');
    expect(pinned.family).toBe(4);
  });

  it('rejects when the host resolves to a private IP (no pin to an internal target)', async () => {
    const resolve = vi.fn(async () => [{ address: '169.254.169.254', family: 4 }]);
    await expect(pinPublicIp('metadata.test', resolve)).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('rejects when ANY resolved address is private (mixed-record parity with assertPublicUrl)', async () => {
    const resolve = vi.fn(async () => [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }]);
    await expect(pinPublicIp('mixed.test', resolve)).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('rejects when the host does not resolve', async () => {
    const resolve = vi.fn(async () => []);
    await expect(pinPublicIp('nxdomain.test', resolve)).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('infers the IP family when the resolver omits it', async () => {
    const resolve = vi.fn(async () => [{ address: '2606:4700:4700::1111' }]);
    const pinned = await pinPublicIp('v6.test', resolve);
    expect(pinned.family).toBe(6);
  });
});

describe('createRobotsChecker — SSRF guard + fetch-throws', () => {
  it('a robots fetch that throws → conservative disallow-all', async () => {
    const rawFetch = vi.fn(async () => { throw new Error('network down'); }) as unknown as RawFetch;
    const robots = await createRobotsChecker('https://example.com', 'LoopKnowledgeBot', { rawFetch, resolve: async () => [{ address: '8.8.8.8' }] });
    expect(robots.isAllowed('https://example.com/x')).toBe(false);
  });

  it('a robots origin resolving to a private IP → guarded → conservative disallow-all', async () => {
    const rawFetch = fakeFetch(() => ({ status: 200, headers: {}, body: 'User-agent: *\nAllow: /' }));
    const robots = await createRobotsChecker('http://internal.test', 'LoopKnowledgeBot', { rawFetch, resolve: async () => [{ address: '10.0.0.1' }] });
    expect(robots.isAllowed('http://internal.test/x')).toBe(false); // guard blocked → disallow
  });
});
