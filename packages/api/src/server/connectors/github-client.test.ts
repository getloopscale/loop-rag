/**
 * ROADMAP-v4 M2 (T1.2) — GitHub raw-fetch client tests (hermetic: injected fetch).
 * No live GitHub — the HTTP boundary is a stub. Proves request-building + parsing +
 * typed error mapping without the @octokit SDK (ADR-2).
 */
import { describe, expect, it, vi } from 'vitest';

import { createGithubClient } from './github-client.js';
import { GithubApiError } from './github-connector.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('github-client (M2 T1.2)', () => {
  it('test_client_builds_trees_request_and_parses_blobs', async () => {
    const mockFetch = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.endsWith('/repos/o/r')) return jsonResponse({ default_branch: 'main' });
      if (url.includes('/git/trees/main')) {
        return jsonResponse({
          tree: [
            { path: 'README.md', type: 'blob' },
            { path: 'docs', type: 'tree' }, // a tree (folder) is excluded
            { path: 'docs/guide.md', type: 'blob' },
          ],
        });
      }
      return jsonResponse({}, 404);
    });
    const client = createGithubClient({ token: 'tok', fetchImpl: mockFetch as unknown as typeof fetch });
    const paths = await client.listPaths('o/r');
    expect(paths.map((file) => file.path)).toEqual(['README.md', 'docs/guide.md']); // folder excluded
    const init = mockFetch.mock.calls[0]![1] as RequestInit;
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer tok');
    expect((init.headers as Record<string, string>)['User-Agent']).toBe('looprag-connector');
  });

  it('test_download_decodes_base64_content', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ content: Buffer.from('hello gh', 'utf8').toString('base64'), encoding: 'base64' })) as unknown as typeof fetch;
    const client = createGithubClient({ token: 'tok', fetchImpl });
    const buf = await client.download('o/r', 'README.md');
    expect(buf.toString('utf8')).toBe('hello gh');
  });

  it('test_403_maps_to_typed_GithubApiError', async () => {
    const fetchImpl = vi.fn(async () => new Response('rate limited', { status: 403 })) as unknown as typeof fetch;
    const client = createGithubClient({ token: 'tok', fetchImpl });
    await expect(client.listPaths('o/r')).rejects.toBeInstanceOf(GithubApiError);
    await expect(client.listPaths('o/r')).rejects.toMatchObject({ status: 403 });
  });

  it('test_429_maps_to_typed_GithubApiError', async () => {
    const fetchImpl = vi.fn(async () => new Response('secondary rate limit', { status: 429 })) as unknown as typeof fetch;
    const client = createGithubClient({ token: 'tok', fetchImpl });
    await expect(client.listPaths('o/r')).rejects.toMatchObject({ status: 429 });
  });

  it('test_truncated_tree_fails_loud', async () => {
    // Review-fix: a truncated (partial) tree must NOT silently drop files — fail loud.
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/repos/o/r')) return jsonResponse({ default_branch: 'main' });
      return jsonResponse({ tree: [{ path: 'a.md', type: 'blob' }], truncated: true });
    }) as unknown as typeof fetch;
    const client = createGithubClient({ token: 'tok', fetchImpl });
    await expect(client.listPaths('o/r')).rejects.toBeInstanceOf(GithubApiError);
  });

  it('test_empty_repo_returns_no_paths', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/repos/o/r')) return jsonResponse({ default_branch: 'main' });
      return jsonResponse({ tree: [], truncated: false });
    }) as unknown as typeof fetch;
    const client = createGithubClient({ token: 'tok', fetchImpl });
    expect(await client.listPaths('o/r')).toEqual([]);
  });
});
