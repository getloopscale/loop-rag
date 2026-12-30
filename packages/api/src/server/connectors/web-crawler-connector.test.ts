/**
 * M16 — WebCrawlerConnector unit tests (hermetic: fake PageFetcher + fake robots).
 * Proves: bounded same-host BFS (maxDepth + maxPages), SourceRefs by external_id=url,
 * visited-set dedup (fragment / trailing-slash), link extraction from the HTML,
 * robots-disallowed / SSRF-blocked / 404 pages skipped (sweep continues), cached fetch.
 */
import { describe, expect, it, vi } from 'vitest';

import type { SourceRef } from 'looprag-core/connectors';

import { SourceUnavailableError } from './connector-sync.js';
import { SsrfBlockedError } from './ssrf-guard.js';
import { createWebCrawlerConnector, normalizeUrl, parseWebConfig } from './web-crawler-connector.js';
import type { FetchedPage, PageFetcher, RobotsChecker } from './web-page-fetcher.js';

/** A fake site: map url → HTML (or a thrown error). Content-type text/html. */
function fakeSite(pages: Record<string, string | Error>): PageFetcher {
  return {
    fetchPage: vi.fn(async (url: string): Promise<FetchedPage | null> => {
      const key = url.replace(/#.*$/, '');
      const v = pages[key] ?? pages[key.replace(/\/$/, '')] ?? pages[`${key}/`];
      if (v === undefined) throw new SourceUnavailableError(url); // 404-equivalent
      if (v instanceof Error) throw v;
      return { status: 200, contentType: 'text/html', body: v };
    }),
  };
}

const allowAllRobots: RobotsChecker = { isAllowed: () => true };

/** What the crawl could read. */
const readable = (refs: SourceRef[]): string[] => refs.filter((ref) => ref.error === undefined && ref.removed !== true).map((ref) => ref.externalId);

async function collect(sources: AsyncIterable<SourceRef>): Promise<SourceRef[]> {
  const out: SourceRef[] = [];
  for await (const s of sources) out.push(s);
  return out;
}

const SEED = 'https://example.com/';
const cfg = (over: Partial<{ maxDepth: number; maxPages: number }> = {}) => ({
  seedUrl: SEED, maxDepth: 2, maxPages: 50, ...over,
});

describe('WebCrawlerConnector', () => {
  it('test_first_discover_crawls_seed_and_yields_sourceref', async () => {
    const site = fakeSite({
      'https://example.com/': '<html><body><a href="/a">A</a> <a href="/b">B</a></body></html>',
      'https://example.com/a': '<html><body>page a</body></html>',
      'https://example.com/b': '<html><body>page b</body></html>',
    });
    const conn = createWebCrawlerConnector(cfg(), { fetcher: site, robotsFor: async () => allowAllRobots });
    const { sources, nextCursor } = await conn.discover();
    const refs = await collect(sources);
    expect(refs.map((r) => r.externalId).sort()).toEqual([
      'https://example.com/', 'https://example.com/a', 'https://example.com/b',
    ]);
    expect(refs.every((r) => r.mimeType === 'text/html' && r.removed === false)).toBe(true);
    expect(nextCursor).toBe(''); // full bounded sweep
  });

  it('gives each page as Markdown, without the menu', async () => {
    const site = fakeSite({ 'https://example.com/': '<nav><a href="/a">Menu</a></nav><h1>Férias</h1><p>30 dias.</p>' });
    const conn = createWebCrawlerConnector(cfg({ maxPages: 1 }), { fetcher: site, robotsFor: async () => allowAllRobots });
    const [seed] = await collect((await conn.discover()).sources);
    expect(await conn.fetch(seed!)).toMatchObject({ text: '# Férias\n\n30 dias.' });
  });

  it('skips a page in a compression it cannot read and goes on with the others', async () => {
    const site = fakeSite({
      'https://example.com/': '<a href="/zstd">1</a><a href="/good">2</a>',
      'https://example.com/zstd': Object.assign(new Error('unsupported content-encoding: zstd'), { code: 'UNSUPPORTED_ENCODING' }),
      'https://example.com/good': '<p>ok</p>',
    });
    const conn = createWebCrawlerConnector(cfg(), { fetcher: site, robotsFor: async () => allowAllRobots });
    const refs = await collect((await conn.discover()).sources);
    expect(readable(refs)).toEqual(['https://example.com/', 'https://example.com/good']);
  });

  it('follows the links of a page with many lines in little time', async () => {
    const site = fakeSite({
      'https://example.com/': `${'<p>word</p>\n'.repeat(100_000)}<a href="/good">2</a>`,
      'https://example.com/good': '<p>ok</p>',
    });
    const conn = createWebCrawlerConnector(cfg(), { fetcher: site, robotsFor: async () => allowAllRobots });
    const start = performance.now();
    expect(await collect((await conn.discover()).sources)).toHaveLength(2);
    expect(performance.now() - start).toBeLessThan(3_000);
  });

  it('skips a page it cannot read and goes on with the others', async () => {
    const onSkip = vi.fn();
    const site = fakeSite({
      'https://example.com/': '<a href="/broken">1</a><a href="/good">2</a>',
      'https://example.com/broken': '<div>'.repeat(100_000),
      'https://example.com/good': '<p>ok</p>',
    });
    const conn = createWebCrawlerConnector(cfg(), { fetcher: site, robotsFor: async () => allowAllRobots, onSkip });
    const refs = await collect((await conn.discover()).sources);
    expect(readable(refs)).toEqual(['https://example.com/', 'https://example.com/good']);
    expect(onSkip).toHaveBeenCalledWith({ reason: 'page_unreadable', url: 'https://example.com/broken' });
  });

  it('test_bfs_respects_max_depth', async () => {
    const site = fakeSite({
      'https://example.com/': '<a href="/d1">1</a>',
      'https://example.com/d1': '<a href="/d2">2</a>',
      'https://example.com/d2': 'deep',
    });
    const conn = createWebCrawlerConnector(cfg({ maxDepth: 1 }), { fetcher: site, robotsFor: async () => allowAllRobots });
    const refs = await collect((await conn.discover()).sources);
    // depth 0 (seed) + depth 1 (d1); d2 is depth 2 > maxDepth=1 → not crawled
    expect(refs.map((r) => r.externalId).sort()).toEqual(['https://example.com/', 'https://example.com/d1']);
  });

  it('test_bfs_respects_max_pages', async () => {
    const site = fakeSite({
      'https://example.com/': '<a href="/p1">1</a><a href="/p2">2</a><a href="/p3">3</a>',
      'https://example.com/p1': 'x', 'https://example.com/p2': 'x', 'https://example.com/p3': 'x',
    });
    const conn = createWebCrawlerConnector(cfg({ maxPages: 2 }), { fetcher: site, robotsFor: async () => allowAllRobots });
    const refs = await collect((await conn.discover()).sources);
    expect(refs.length).toBe(2); // capped at maxPages
  });

  it('test_same_host_constraint', async () => {
    const site = fakeSite({
      'https://example.com/': '<a href="https://evil.com/x">off</a><a href="/in">in</a>',
      'https://example.com/in': 'in',
    });
    const conn = createWebCrawlerConnector(cfg(), { fetcher: site, robotsFor: async () => allowAllRobots });
    const refs = await collect((await conn.discover()).sources);
    expect(refs.map((r) => r.externalId).sort()).toEqual(['https://example.com/', 'https://example.com/in']);
  });

  it('test_visited_dedup_normalizes', async () => {
    const site = fakeSite({
      'https://example.com/': '<a href="/a">1</a><a href="/a#frag">2</a><a href="/a/">3</a>',
      'https://example.com/a': 'a',
    });
    const conn = createWebCrawlerConnector(cfg(), { fetcher: site, robotsFor: async () => allowAllRobots });
    const refs = await collect((await conn.discover()).sources);
    // /a, /a#frag, /a/ all normalize to the same page → crawled once
    const a = refs.filter((r) => r.externalId.includes('/a'));
    expect(a.length).toBe(1);
  });

  it('test_robots_disallowed_page_skipped', async () => {
    const site = fakeSite({
      'https://example.com/': '<a href="/private">p</a><a href="/ok">o</a>',
      'https://example.com/private': 'secret', 'https://example.com/ok': 'ok',
    });
    const robots: RobotsChecker = { isAllowed: (url) => !url.includes('/private') };
    const conn = createWebCrawlerConnector(cfg(), { fetcher: site, robotsFor: async () => robots });
    const refs = await collect((await conn.discover()).sources);
    expect(refs.map((r) => r.externalId)).not.toContain('https://example.com/private');
    expect(refs.map((r) => r.externalId)).toContain('https://example.com/ok');
  });

  it('test_ssrf_blocked_link_skipped_sweep_continues', async () => {
    const site: PageFetcher = {
      fetchPage: vi.fn(async (url: string): Promise<FetchedPage | null> => {
        if (url.includes('/blocked')) throw new SsrfBlockedError('private IP', url);
        if (url === SEED) return { status: 200, contentType: 'text/html', body: '<a href="/blocked">b</a><a href="/ok">o</a>' };
        return { status: 200, contentType: 'text/html', body: 'ok' };
      }),
    };
    const conn = createWebCrawlerConnector(cfg(), { fetcher: site, robotsFor: async () => allowAllRobots });
    const refs = await collect((await conn.discover()).sources);
    // the SSRF-blocked link is skipped; the seed + /ok are still yielded
    expect(readable(refs).sort()).toEqual(['https://example.com/', 'https://example.com/ok']);
  });

  it('test_per_page_404_skipped', async () => {
    const site = fakeSite({
      'https://example.com/': '<a href="/missing">m</a><a href="/ok">o</a>',
      'https://example.com/ok': 'ok',
      // /missing is absent → fetchPage throws SourceUnavailableError
    });
    const conn = createWebCrawlerConnector(cfg(), { fetcher: site, robotsFor: async () => allowAllRobots });
    const refs = await collect((await conn.discover()).sources);
    expect(readable(refs)).not.toContain('https://example.com/missing');
    expect(refs.map((r) => r.externalId)).toContain('https://example.com/ok');
  });

  it('test_non_html_page_skipped', async () => {
    const site: PageFetcher = {
      fetchPage: vi.fn(async (url: string): Promise<FetchedPage | null> =>
        url === SEED ? { status: 200, contentType: 'text/html', body: '<a href="/x.pdf">pdf</a>' } : null,
      ), // /x.pdf → null (non-HTML)
    };
    const conn = createWebCrawlerConnector(cfg(), { fetcher: site, robotsFor: async () => allowAllRobots });
    const refs = await collect((await conn.discover()).sources);
    expect(refs.map((r) => r.externalId)).toEqual(['https://example.com/']); // pdf skipped
  });

  it('test_fetch_returns_cached_page_text', async () => {
    const site = fakeSite({ 'https://example.com/': '<html><body>Hello Crawler</body></html>' });
    const conn = createWebCrawlerConnector(cfg(), { fetcher: site, robotsFor: async () => allowAllRobots });
    const { sources } = await conn.discover();
    const [seed] = await collect(sources);
    const content = await conn.fetch(seed!);
    expect(content.text).toContain('Hello Crawler');
    expect(content.mimeType).toBe('text/html');
    // fetch used the CACHE — the fetcher was called once (during discover), not again.
    expect((site.fetchPage as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });

  it('test_seed_unavailable_fails_closed (a blocked/404 SEED throws, not an empty active run)', async () => {
    const site: PageFetcher = { fetchPage: vi.fn(async (url: string) => { throw new SourceUnavailableError(url); }) };
    const conn = createWebCrawlerConnector(cfg(), { fetcher: site, robotsFor: async () => allowAllRobots });
    // the seed itself is unavailable → the sweep FAILS CLOSED (propagates → sync flips to 'error').
    await expect(collect((await conn.discover()).sources)).rejects.toBeInstanceOf(SourceUnavailableError);
  });

  it('a robots-disallowed SEED fails closed (throws, never a silent empty run)', async () => {
    const site = fakeSite({ 'https://example.com/': '<html>x</html>' });
    const robots: RobotsChecker = { isAllowed: () => false }; // disallow everything incl. the seed
    const conn = createWebCrawlerConnector(cfg(), { fetcher: site, robotsFor: async () => robots });
    await expect(collect((await conn.discover()).sources)).rejects.toThrow(/disallowed by robots/);
  });

  it('an SSRF-blocked SEED fails closed (throws)', async () => {
    const site: PageFetcher = { fetchPage: vi.fn(async (url: string) => { throw new SsrfBlockedError('private', url); }) };
    const conn = createWebCrawlerConnector(cfg(), { fetcher: site, robotsFor: async () => allowAllRobots });
    await expect(collect((await conn.discover()).sources)).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('a per-page onSkip event is emitted for a skipped LINK (observability of the SSRF control)', async () => {
    const site: PageFetcher = {
      fetchPage: vi.fn(async (url: string) => {
        if (url.includes('/blocked')) throw new SsrfBlockedError('private', url);
        return { status: 200, contentType: 'text/html', body: url === SEED ? '<a href="/blocked">b</a>' : 'ok' };
      }),
    };
    const skips: { reason: string; url: string }[] = [];
    const conn = createWebCrawlerConnector(cfg(), { fetcher: site, robotsFor: async () => allowAllRobots, onSkip: (e) => skips.push(e) });
    await collect((await conn.discover()).sources);
    expect(skips.some((s) => s.reason === 'ssrf_blocked' && s.url.includes('/blocked'))).toBe(true);
  });

  it('an oversized/too-many-redirects LINK is a per-source skip (sweep continues)', async () => {
    const { PageTooLargeError } = await import('./web-page-fetcher.js');
    const site: PageFetcher = {
      fetchPage: vi.fn(async (url: string) => {
        if (url.includes('/big')) throw new PageTooLargeError(url, 100);
        return { status: 200, contentType: 'text/html', body: url === SEED ? '<a href="/big">b</a><a href="/ok">o</a>' : 'ok' };
      }),
    };
    const conn = createWebCrawlerConnector(cfg(), { fetcher: site, robotsFor: async () => allowAllRobots });
    const refs = await collect((await conn.discover()).sources);
    // the oversized page is skipped; the seed + /ok are still yielded (not a whole-run abort)
    expect(readable(refs).sort()).toEqual(['https://example.com/', 'https://example.com/ok']);
  });

  it('fetch() on a cache MISS surfaces a typed skip; a connection-scoped fetcher error propagates', async () => {
    const conn = createWebCrawlerConnector(cfg(), { fetcher: fakeSite({}), robotsFor: async () => allowAllRobots });
    await expect(conn.fetch({ externalId: 'https://example.com/never', name: 'x', mimeType: 'text/html' }))
      .rejects.toBeInstanceOf(SourceUnavailableError);
  });
});

describe('normalizeUrl', () => {
  it('lowercases the host, strips the fragment + default port + trailing slash', () => {
    expect(normalizeUrl('HTTP://Example.COM:80/a/#frag')).toBe('http://example.com/a');
    expect(normalizeUrl('https://Example.com:443/b/')).toBe('https://example.com/b');
    expect(normalizeUrl('https://example.com/')).toBe('https://example.com/'); // root slash kept
    expect(normalizeUrl('/rel', 'https://example.com/base/')).toBe('https://example.com/rel');
  });
});

describe('parseWebConfig', () => {
  it('parses a valid config', () => {
    expect(parseWebConfig(JSON.stringify({ seedUrl: 'https://x.com', maxDepth: 3, maxPages: 100 })))
      .toEqual({ seedUrl: 'https://x.com', maxDepth: 3, maxPages: 100 });
  });
  it('applies defaults for missing bounds', () => {
    expect(parseWebConfig(JSON.stringify({ seedUrl: 'https://x.com' })))
      .toEqual({ seedUrl: 'https://x.com', maxDepth: 2, maxPages: 50 });
  });
  it('re-clamps bounds to the hard ceilings (SEC-04)', () => {
    const cfg = parseWebConfig(JSON.stringify({ seedUrl: 'https://x.com', maxDepth: 999, maxPages: 999999 }));
    expect(cfg.maxDepth).toBe(5);
    expect(cfg.maxPages).toBe(500);
  });
  it('throws on malformed JSON / non-object / missing seedUrl (negative cases)', () => {
    expect(() => parseWebConfig('not-json')).toThrow(/malformed/);
    expect(() => parseWebConfig('42')).toThrow(/not an object/);
    expect(() => parseWebConfig('null')).toThrow(/not an object/);
    expect(() => parseWebConfig(JSON.stringify({ maxDepth: 1 }))).toThrow(/missing seedUrl/);
  });

  it('tells that a page is gone, that one failed, and that the listing was complete', async () => {
    const answers: Record<string, FetchedPage> = {
      [SEED]: { status: 200, contentType: 'text/html', body: '<a href="/gone">1</a><a href="/down">2</a>' },
      'https://example.com/gone': { status: 410, contentType: '', body: '' },
      'https://example.com/down': { status: 503, contentType: '', body: '' },
    };
    const fetcher: PageFetcher = { fetchPage: (url) => Promise.resolve(answers[url] ?? null) };
    const { sources, isComplete } = await createWebCrawlerConnector(cfg(), { fetcher, robotsFor: async () => allowAllRobots }).discover();
    const refs = await collect(sources);
    expect(refs[1]).toMatchObject({ externalId: 'https://example.com/gone', removed: true });
    expect(refs[2]?.error).toMatchObject({ status: 503 });
    expect(isComplete?.()).toBe(true);
  });

  it('does not call the listing complete when it stops at the limit of pages', async () => {
    const site = fakeSite({ [SEED]: '<a href="/a">a</a><a href="/b">b</a>', 'https://example.com/a': 'a', 'https://example.com/b': 'b' });
    const { sources, isComplete } = await createWebCrawlerConnector(cfg({ maxPages: 2 }), { fetcher: site, robotsFor: async () => allowAllRobots }).discover();
    expect(await collect(sources)).toHaveLength(2);
    expect(isComplete?.()).toBe(false);
  });

  it('reads a page that is not in this crawl', async () => {
    const conn = createWebCrawlerConnector(cfg(), { fetcher: fakeSite({ 'https://example.com/old': '<p>still here</p>' }), robotsFor: async () => allowAllRobots });
    expect(await conn.fetch({ externalId: 'https://example.com/old', name: 'old', mimeType: 'text/html' })).toMatchObject({ text: 'still here' });
  });
});
