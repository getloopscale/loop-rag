import { describe, expect, it, vi } from 'vitest';

import { ScoredChunkSchema } from '../../contract/chunk/scored-chunk.js';
import { createTavilyWebSearch } from './tavily-web-search.js';

/** Build a fake `fetch` returning a fixed Response-like object. */
function fakeFetch(body: unknown, init?: { ok?: boolean; status?: number }): typeof fetch {
  const ok = init?.ok ?? true;
  const status = init?.status ?? 200;
  return vi.fn(() =>
    Promise.resolve({
      ok,
      status,
      json: () => Promise.resolve(body),
    } as unknown as Response),
  );
}

describe('createTavilyWebSearch', () => {
  it('maps_results_to_scored_chunks', async () => {
    const ws = createTavilyWebSearch({
      apiKey: 'tvly-x',
      fetchImpl: fakeFetch({
        results: [
          { content: 'A', url: 'https://u1' },
          { content: 'B', url: 'https://u2' },
        ],
      }),
    });
    const chunks = await ws.search('who won', { maxResults: 2 });
    expect(chunks).toHaveLength(2);
    // valid ScoredChunk shape
    expect(() => ScoredChunkSchema.parse(chunks[0])).not.toThrow();
    expect(chunks[0]?.text).toBe('A');
    expect(chunks[0]?.document_name).toBe('https://u1');
    expect(chunks[0]?.metadata['source']).toBe('web');
    expect(chunks[0]?.metadata['url']).toBe('https://u1');
    expect(chunks[0]?.index).toBe(-1);
    // descending synthetic score
    expect((chunks[0]?.score ?? 0) > (chunks[1]?.score ?? 0)).toBe(true);
  });

  it('sends_the_expected_tavily_request', async () => {
    const spy = fakeFetch({ results: [] });
    const ws = createTavilyWebSearch({ apiKey: 'tvly-secret', fetchImpl: spy });
    await ws.search('q', { maxResults: 3, searchDepth: 'advanced' });
    const call = (spy as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call).toBeDefined();
    expect(String(call![0])).toBe('https://api.tavily.com/search');
    const sent = JSON.parse((call![1] as { body: string }).body) as Record<string, unknown>;
    expect(sent).toMatchObject({ api_key: 'tvly-secret', query: 'q', max_results: 3, search_depth: 'advanced' });
  });

  it('truncates_long_content', async () => {
    const long = 'x'.repeat(100_001);
    const ws = createTavilyWebSearch({
      apiKey: 'tvly-x',
      fetchImpl: fakeFetch({ results: [{ content: long, url: 'https://u' }] }),
    });
    const chunks = await ws.search('q');
    const marker = '...FURTHER CONTENT TRUNCATED...';
    expect(chunks[0]?.text.endsWith(marker)).toBe(true);
    // the content portion (before the marker) is capped at 100k
    expect(chunks[0]?.text.slice(0, -marker.length).length).toBe(100_000);
  });

  it('fails_soft_on_5xx', async () => {
    const ws = createTavilyWebSearch({ apiKey: 'x', fetchImpl: fakeFetch({}, { ok: false, status: 503 }) });
    await expect(ws.search('q')).resolves.toEqual([]);
  });

  it('fails_soft_on_429', async () => {
    const ws = createTavilyWebSearch({ apiKey: 'x', fetchImpl: fakeFetch({}, { ok: false, status: 429 }) });
    await expect(ws.search('q')).resolves.toEqual([]);
  });

  it('fails_soft_on_bad_json', async () => {
    const ws = createTavilyWebSearch({ apiKey: 'x', fetchImpl: fakeFetch({ no_results: true }) });
    await expect(ws.search('q')).resolves.toEqual([]);
  });

  it('fails_soft_on_empty_results', async () => {
    const ws = createTavilyWebSearch({ apiKey: 'x', fetchImpl: fakeFetch({ results: [] }) });
    await expect(ws.search('q')).resolves.toEqual([]);
  });

  it('skips_malformed_results_keeps_valid', async () => {
    // EC-3: 1 good + 1 missing url → 1 chunk, not [].
    const ws = createTavilyWebSearch({
      apiKey: 'x',
      fetchImpl: fakeFetch({ results: [{ content: 'A', url: 'https://u' }, { content: 'B' }] }),
    });
    const chunks = await ws.search('q');
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.text).toBe('A');
  });

  it('fails_soft_on_thrown_fetch', async () => {
    const throwing = vi.fn(async () => Promise.reject(new Error('network'))) as unknown as typeof fetch;
    const ws = createTavilyWebSearch({ apiKey: 'x', fetchImpl: throwing });
    await expect(ws.search('q')).resolves.toEqual([]);
  });

  it('honors_a_pre_aborted_signal', async () => {
    const spy = fakeFetch({ results: [{ content: 'A', url: 'https://u' }] });
    const ws = createTavilyWebSearch({ apiKey: 'x', fetchImpl: spy });
    const ac = new AbortController();
    ac.abort();
    const chunks = await ws.search('q', { signal: ac.signal });
    expect(chunks).toEqual([]);
    expect((spy as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(0);
  });

  it('logs_on_failure_without_leaking_the_api_key', async () => {
    // ADR D4 / M-1: a Tavily outage is logged (observable), and the API key is
    // NEVER present in the log message or metadata.
    const logs: { message: string; meta?: Record<string, unknown> }[] = [];
    const logger = { warn: (message: string, meta?: Record<string, unknown>) => logs.push(meta === undefined ? { message } : { message, meta }) };
    const ws = createTavilyWebSearch({
      apiKey: 'tvly-super-secret',
      fetchImpl: fakeFetch({}, { ok: false, status: 503 }),
      logger,
    });
    const chunks = await ws.search('q');
    expect(chunks).toEqual([]); // still fail-soft
    expect(logs).toHaveLength(1);
    expect(logs[0]?.meta).toMatchObject({ status: 503 });
    // no key leak anywhere in the log
    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain('tvly-super-secret');
  });

  it('cancellation_propagation_aborting_the_caller_signal_stops_the_search', async () => {
    // The caller aborts mid-flight → fetch sees the aborted signal → fail-soft [].
    const abortingFetch = vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }) as unknown as typeof fetch;
    const ws = createTavilyWebSearch({ apiKey: 'x', fetchImpl: abortingFetch });
    const ac = new AbortController();
    const p = ws.search('q', { signal: ac.signal });
    ac.abort();
    await expect(p).resolves.toEqual([]);
  });
});

/**
 * EC-7 (v9-M3 T1.1) — the never-throws contract survives the `withTimeout` promotion.
 *
 * `search` NEVER throws: every failure path resolves to `[]` (ADR D4). That contract is
 * load-bearing — the corrective-web-fallback caller relies on it to keep the corpus
 * result on ANY web failure — and it is exactly the kind of invariant a "pure move" can
 * break silently, because the pre-aborted case short-circuits BEFORE `withTimeout` is
 * ever reached (`tavily-web-search.ts:101`). Four paths, asserted together.
 */
describe('createTavilyWebSearch — never throws, across every failure path (EC-7)', () => {
  it('resolves to [] on a pre-aborted caller signal, a timeout, a non-2xx, and malformed JSON', async () => {
    const ac = new AbortController();
    ac.abort();

    // 1. pre-aborted caller signal (short-circuits ahead of withTimeout)
    await expect(
      createTavilyWebSearch({ apiKey: 'x', fetchImpl: fakeFetch({ results: [] }) }).search('q', { signal: ac.signal }),
    ).resolves.toEqual([]);

    // 2. the timeout fires: a transport that only settles when its signal aborts
    const hanging: typeof fetch = vi.fn((_u: unknown, init?: { signal?: AbortSignal }) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
    ) as unknown as typeof fetch;
    await expect(
      createTavilyWebSearch({ apiKey: 'x', fetchImpl: hanging, timeoutMs: 5 }).search('q'),
    ).resolves.toEqual([]);

    // 3. non-2xx response
    await expect(
      createTavilyWebSearch({ apiKey: 'x', fetchImpl: fakeFetch({}, { ok: false, status: 503 }) }).search('q'),
    ).resolves.toEqual([]);

    // 4. malformed JSON body
    const badJson: typeof fetch = vi.fn(() =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.reject(new Error('bad json')) } as unknown as Response),
    );
    await expect(
      createTavilyWebSearch({ apiKey: 'x', fetchImpl: badJson }).search('q'),
    ).resolves.toEqual([]);
  });
});
