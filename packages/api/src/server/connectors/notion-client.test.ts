/**
 * M13 connector (T1.1) — Notion client tests (hermetic, injected fetch).
 */
import { describe, expect, it, vi } from 'vitest';

import { createNotionClient, NotionApiError, type NotionFetch } from './notion-client.js';

function fakeFetch(status: number, body: unknown, capture?: (url: string, init: unknown) => void): NotionFetch {
  return vi.fn(async (url: string, init) => {
    capture?.(url, init);
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  });
}

describe('notion-client (M13 T1.1)', () => {
  it('sets the notion-version header + Bearer auth on a search call', async () => {
    let seen: { url: string; init: { headers: Record<string, string> } } | undefined;
    const fetchImpl = fakeFetch(200, { results: [], next_cursor: null, has_more: false }, (url, init) => {
      seen = { url, init: init as { headers: Record<string, string> } };
    });
    const client = createNotionClient('tok-123', fetchImpl);
    await client.search();
    expect(seen?.url).toContain('/v1/search');
    expect(seen?.init.headers['Notion-Version']).toBe('2022-06-28');
    expect(seen?.init.headers['Authorization']).toBe('Bearer tok-123');
  });

  it('maps a search page (title, last_edited_time, archived) + the cursor', async () => {
    const fetchImpl = fakeFetch(200, {
      results: [
        {
          id: 'page-1',
          last_edited_time: '2026-07-03T10:00:00.000Z',
          archived: false,
          properties: { Name: { type: 'title', title: [{ text: { content: 'My Page' } }] } },
        },
      ],
      next_cursor: 'cur-2',
      has_more: true,
    });
    const client = createNotionClient('t', fetchImpl);
    const res = await client.search();
    expect(res.pages[0]).toMatchObject({ id: 'page-1', title: 'My Page', archived: false });
    expect(res.nextCursor).toBe('cur-2');
    expect(res.hasMore).toBe(true);
  });

  it('flattens block rich_text to plain text', async () => {
    const fetchImpl = fakeFetch(200, {
      results: [
        { id: 'b1', type: 'paragraph', has_children: false, paragraph: { rich_text: [{ text: { content: 'hello ' } }, { text: { content: 'world' } }] } },
      ],
      next_cursor: null,
      has_more: false,
    });
    const client = createNotionClient('t', fetchImpl);
    const res = await client.listBlockChildren('page-1');
    expect(res.blocks[0]?.text).toBe('hello world');
  });

  it('maps a 429 to a typed NotionApiError', async () => {
    const client = createNotionClient('t', fakeFetch(429, {}));
    await expect(client.search()).rejects.toBeInstanceOf(NotionApiError);
  });

  // M13 negative cases — a revoked token (401) + a server fault (503) are typed, carry .status.
  it.each([401, 503])('maps a %i to a typed NotionApiError carrying the status', async (status) => {
    const client = createNotionClient('t', fakeFetch(status, {}));
    await expect(client.listBlockChildren('page-1')).rejects.toMatchObject({
      name: 'NotionApiError',
      status,
    });
  });

  it('encodes the block id into the children URL (no query-string corruption)', async () => {
    let seenUrl = '';
    const client = createNotionClient('t', fakeFetch(200, { results: [], next_cursor: null, has_more: false }, (url) => {
      seenUrl = url;
    }));
    await client.listBlockChildren('id with space');
    expect(seenUrl).toContain('id%20with%20space');
  });
});
