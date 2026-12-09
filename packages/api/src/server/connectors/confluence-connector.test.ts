/**
 * M18 (T3.2) — ConfluenceConnector unit tests (hermetic, fake ConfluenceClient).
 * Proves: first discover emits refs + watermark, incremental CQL, fetch export_view→text,
 * bounded retry, per-source skip on a deleted page, fail-closed on a fatal token error.
 */
import { describe, expect, it, vi } from 'vitest';

import type { SourceRef } from 'looprag-core/connectors';

import { AtlassianApiError } from './atlassian-error.js';
import { type ConfluenceClient, type ConfluencePage } from './confluence-client.js';
import { createConfluenceConnector } from './confluence-connector.js';
import { SourceUnavailableError } from './connector-sync.js';

function fakeClient(over: Partial<ConfluenceClient> = {}): ConfluenceClient {
  return {
    searchPages: vi.fn(async () => ({ pages: [] as ConfluencePage[], nextCursor: '' })),
    getPageBody: vi.fn(async () => '<p>body</p>'),
    ...over,
  };
}

async function collect(sources: AsyncIterable<SourceRef>): Promise<SourceRef[]> {
  const out: SourceRef[] = [];
  for await (const s of sources) out.push(s);
  return out;
}

const noSleep = { sleep: async (): Promise<void> => undefined };

function apiError(status: number): AtlassianApiError {
  return new AtlassianApiError({
    status, detail: 't',
    fatal: status === 401 || status === 403, skippable: status === 404, retryable: status === 429 || status >= 500,
    retryAfter: 1,
  });
}

describe('ConfluenceConnector', () => {
  it('first discover emits a ref per page and advances the lastModified watermark', async () => {
    const searchPages = vi.fn(async () => ({
      pages: [
        { id: 'p1', title: 'One', lastModified: '2026-01-01T00:00:00Z' },
        { id: 'p2', title: 'Two', lastModified: '2026-03-03T00:00:00Z' },
      ] as ConfluencePage[],
      nextCursor: '',
    }));
    const conn = createConfluenceConnector(fakeClient({ searchPages }), noSleep);
    const { sources, nextCursor } = await conn.discover();
    const refs = await collect(sources);
    expect(refs.map((r) => r.externalId)).toEqual(['p1', 'p2']);
    expect(refs[0]!.mimeType).toBe('text/html');
    expect(JSON.parse(nextCursor)).toEqual({ since: '2026-03-03T00:00:00Z' }); // max version.when
    // first sync uses the unfiltered CQL, ascending
    expect(searchPages).toHaveBeenCalledWith({ cql: 'type=page order by lastModified asc' });
  });

  it('incremental discover filters by the watermark in CQL', async () => {
    const searchPages = vi.fn(async () => ({ pages: [] as ConfluencePage[], nextCursor: '' }));
    const conn = createConfluenceConnector(fakeClient({ searchPages }), noSleep);
    await conn.discover(JSON.stringify({ since: '2026-02-02T00:00:00Z' }));
    expect(searchPages).toHaveBeenCalledWith({ cql: 'type=page and lastModified >= "2026-02-02T00:00:00Z" order by lastModified asc' });
  });

  it('paginates a search across cursor pages', async () => {
    const searchPages = vi.fn(async (opts: { cursor?: string }) =>
      opts.cursor === 'P2'
        ? { pages: [{ id: 'p3', title: 'c', lastModified: '2026-01-01T00:00:00Z' }] as ConfluencePage[], nextCursor: '' }
        : { pages: [{ id: 'p1', title: 'a', lastModified: '2026-01-01T00:00:00Z' }] as ConfluencePage[], nextCursor: 'P2' },
    );
    const conn = createConfluenceConnector(fakeClient({ searchPages }), noSleep);
    const refs = await collect((await conn.discover()).sources);
    expect(refs.map((r) => r.externalId).sort()).toEqual(['p1', 'p3']);
  });

  it('fetch flattens the export_view HTML to text (via the shared fileToText, ADR-3)', async () => {
    const getPageBody = vi.fn(async () => '<p>Body <strong>text</strong> here</p>');
    const conn = createConfluenceConnector(fakeClient({ getPageBody }), noSleep);
    const content = await conn.fetch({ externalId: 'p1', name: 'One', mimeType: 'text/html' });
    expect(content.mimeType).toBe('text/plain');
    expect(content.text).toContain('Body');
    expect(content.text).toContain('text');
    expect(content.text).toContain('here');
    expect(content.text).not.toContain('<'); // HTML stripped by fileToText
    expect(getPageBody).toHaveBeenCalledWith('p1');
  });

  // NEGATIVE — a bounded 429 retry then success; a persistent 429 propagates the typed error.
  it('bounded-retries a 429 then succeeds', async () => {
    let calls = 0;
    const searchPages = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw apiError(429);
      return { pages: [{ id: 'p1', title: 'a', lastModified: '2026-01-01T00:00:00Z' }] as ConfluencePage[], nextCursor: '' };
    });
    const conn = createConfluenceConnector(fakeClient({ searchPages }), noSleep);
    const refs = await collect((await conn.discover()).sources);
    expect(refs.map((r) => r.externalId)).toEqual(['p1']);
    expect(calls).toBe(2);
  });

  it('propagates a persistent 429 as a typed AtlassianApiError (discover is eager)', async () => {
    const searchPages = vi.fn(async () => { throw apiError(429); });
    const conn = createConfluenceConnector(fakeClient({ searchPages }), { ...noSleep, maxRetries: 2 });
    await expect(conn.discover()).rejects.toBeInstanceOf(AtlassianApiError);
  });

  // TQ-02 — the connector HONORS the Retry-After duration (sleeps retryAfter*1000), not a fixed backoff.
  it('sleeps the advised Retry-After duration on a throttle', async () => {
    const sleepSpy = vi.fn(async () => undefined);
    let calls = 0;
    const throttled = new AtlassianApiError({ status: 429, detail: 't', fatal: false, skippable: false, retryable: true, retryAfter: 5 });
    const searchPages = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw throttled;
      return { pages: [{ id: 'p1', title: 'a', lastModified: '2026-01-01T00:00:00Z' }] as ConfluencePage[], nextCursor: '' };
    });
    const conn = createConfluenceConnector(fakeClient({ searchPages }), { sleep: sleepSpy });
    await collect((await conn.discover()).sources);
    expect(sleepSpy).toHaveBeenCalledWith(5000); // retryAfter (5s) → 5000ms
  });

  // NEGATIVE — a deleted page (404 skippable) at fetch → per-source SourceUnavailableError.
  it('fetch throws SourceUnavailableError on a deleted page (404)', async () => {
    const getPageBody = vi.fn(async () => { throw apiError(404); });
    const conn = createConfluenceConnector(fakeClient({ getPageBody }), noSleep);
    await expect(conn.fetch({ externalId: 'gone', name: 'x', mimeType: 'text/html' })).rejects.toBeInstanceOf(SourceUnavailableError);
  });

  // NEGATIVE — a fatal token error (401) fails the whole run closed (not skipped).
  it('discover fails closed on a fatal token error (401)', async () => {
    const searchPages = vi.fn(async () => { throw apiError(401); });
    const conn = createConfluenceConnector(fakeClient({ searchPages }), noSleep);
    await expect(conn.discover()).rejects.toMatchObject({ name: 'AtlassianApiError', fatal: true });
  });
});
