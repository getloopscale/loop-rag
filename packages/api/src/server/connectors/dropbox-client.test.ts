/**
 * ROADMAP-v4 M0 (T1.2) — Dropbox raw-fetch client tests (hermetic: injected fetch).
 * No live Dropbox — the HTTP boundary is a stub. Proves request-building + response
 * parsing + typed error mapping without the official SDK (ADR-1).
 */
import { describe, expect, it, vi } from 'vitest';

import { createDropboxClient, DropboxApiError } from './dropbox-client.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('dropbox-client (M0 T1.2)', () => {
  it('test_client_builds_list_folder_request_and_parses_entries', async () => {
    const mockFetch = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.endsWith('/2/files/list_folder')) {
        return jsonResponse({
          entries: [
            { '.tag': 'file', path_lower: '/a.txt', name: 'a.txt', server_modified: '2026-07-01T00:00:00Z' },
            { '.tag': 'folder', path_lower: '/sub', name: 'sub' }, // folders excluded
          ],
          cursor: 'c1',
          has_more: false,
        });
      }
      return jsonResponse({}, 404);
    });

    const client = createDropboxClient({ accessToken: 'tok', fetchImpl: mockFetch as unknown as typeof fetch });
    const files = await client.listFiles();
    expect(files).toHaveLength(1);
    expect(files[0]).toEqual({ path: '/a.txt', name: 'a.txt', modifiedTime: '2026-07-01T00:00:00Z' });
    // Authorization header carried the bearer token.
    const call = mockFetch.mock.calls[0]![1] as RequestInit;
    expect((call.headers as Record<string, string>)['Authorization']).toBe('Bearer tok');
  });

  it('test_client_paginates_list_folder_while_has_more', async () => {
    let page = 0;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/2/files/list_folder')) {
        return jsonResponse({ entries: [{ '.tag': 'file', path_lower: '/1.md', name: '1.md' }], cursor: 'c1', has_more: true });
      }
      if (url.endsWith('/2/files/list_folder/continue')) {
        page += 1;
        return jsonResponse({ entries: [{ '.tag': 'file', path_lower: `/${page + 1}.md`, name: `${page + 1}.md` }], cursor: `c${page + 1}`, has_more: page < 1 });
      }
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;
    const client = createDropboxClient({ accessToken: 'tok', fetchImpl });
    const files = await client.listFiles();
    expect(files.map((f) => f.path)).toEqual(['/1.md', '/2.md']); // page 1 + one continue
  });

  it('test_list_changes_maps_deleted_entries', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        entries: [
          { '.tag': 'file', path_lower: '/b.md', name: 'b.md' },
          { '.tag': 'deleted', path_lower: '/gone.txt', name: 'gone.txt' },
        ],
        cursor: 'c2',
        has_more: false,
      }),
    ) as unknown as typeof fetch;
    const client = createDropboxClient({ accessToken: 'tok', fetchImpl });
    const { changes, newCursor } = await client.listChanges('c1');
    expect(newCursor).toBe('c2');
    expect(changes.find((c) => c.path === '/gone.txt')?.removed).toBe(true);
    expect(changes.find((c) => c.path === '/b.md')?.removed).toBe(false);
  });

  it('test_get_latest_cursor_calls_endpoint_and_returns_cursor', async () => {
    const mockFetch = vi.fn(async (url: string, _init?: RequestInit) => jsonResponse({ cursor: 'BASELINE' }));
    const client = createDropboxClient({ accessToken: 'tok', fetchImpl: mockFetch as unknown as typeof fetch });
    const cursor = await client.getLatestCursor();
    expect(cursor).toBe('BASELINE');
    expect(mockFetch.mock.calls[0]![0]).toContain('/2/files/list_folder/get_latest_cursor');
  });

  it('test_429_maps_to_typed_DropboxApiError', async () => {
    const fetchImpl = vi.fn(async () => new Response('rate limited', { status: 429 })) as unknown as typeof fetch;
    const client = createDropboxClient({ accessToken: 'tok', fetchImpl });
    await expect(client.listFiles()).rejects.toBeInstanceOf(DropboxApiError);
    await expect(client.listFiles()).rejects.toMatchObject({ status: 429 });
  });

  it('test_5xx_maps_to_typed_DropboxApiError', async () => {
    const fetchImpl = vi.fn(async () => new Response('server error', { status: 503 })) as unknown as typeof fetch;
    const client = createDropboxClient({ accessToken: 'tok', fetchImpl });
    await expect(client.getLatestCursor()).rejects.toMatchObject({ status: 503 });
  });

  it('test_download_sends_path_arg_header_and_returns_bytes', async () => {
    const mockFetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(new Uint8Array([104, 105]), { status: 200 }));
    const client = createDropboxClient({ accessToken: 'tok', fetchImpl: mockFetch as unknown as typeof fetch });
    const buf = await client.download('/a.txt');
    expect(buf.toString('utf8')).toBe('hi');
    const call = mockFetch.mock.calls[0]![1] as RequestInit;
    expect((call.headers as Record<string, string>)['Dropbox-API-Arg']).toBe(JSON.stringify({ path: '/a.txt' }));
  });
});
