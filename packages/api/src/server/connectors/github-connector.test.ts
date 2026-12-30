/**
 * ROADMAP-v4 M2 (T1.2) — GitHub connector unit tests (hermetic: fake GithubClient).
 * No live GitHub, no env — the client port is injected.
 */
import { describe, expect, it, vi } from 'vitest';

import type { SourceRef } from 'looprag-core/connectors';

import { createGithubConnector, parseGithubConfig, serializeGithubConfig, GithubApiError, type GithubClient } from './github-connector.js';

async function collect(stream: AsyncIterable<SourceRef>): Promise<SourceRef[]> {
  const out: SourceRef[] = [];
  for await (const s of stream) out.push(s);
  return out;
}

function fakeClient(over: Partial<GithubClient>): GithubClient {
  return {
    listPaths: vi.fn(async () => []),
    download: vi.fn(async (_repo: string, path: string) => Buffer.from(`content-of-${path}`)),
    ...over,
  };
}

describe('github-connector (M2 T1.2)', () => {
  it('test_discover_lists_text_files_across_repos', async () => {
    const client = fakeClient({ listPaths: vi.fn(async () => [{ path: 'README.md', sha: 'a1' }, { path: 'docs/guide.md', sha: 'b1' }, { path: 'logo.png', sha: 'c1' }]) });
    const conn = createGithubConnector(client, ['o/r']);
    const sources = await collect((await conn.discover()).sources);
    expect(sources.map((s) => s.externalId)).toEqual(['o/r:README.md', 'o/r:docs/guide.md']); // .png skipped
    expect(sources[0]!.mimeType).toBe('text/markdown');
  });

  it('test_unsupported_extension_is_skipped', async () => {
    const client = fakeClient({ listPaths: vi.fn(async () => [{ path: 'image.png', sha: 'a1' }, { path: 'bin.exe', sha: 'b1' }]) });
    const conn = createGithubConnector(client, ['o/r']);
    expect(await collect((await conn.discover()).sources)).toHaveLength(0);
  });

  it('test_fetch_downloads_and_converts_to_text', async () => {
    const client = fakeClient({ download: vi.fn(async () => Buffer.from('the file content here')) });
    const conn = createGithubConnector(client, ['o/r']);
    const content = await conn.fetch({ externalId: 'o/r:README.md', name: 'README.md', mimeType: 'text/markdown' });
    expect(content.text).toContain('the file content here');
    expect(client.download).toHaveBeenCalledWith('o/r', 'README.md');
  });

  it('test_fetch_splits_external_id_on_first_colon_only', async () => {
    // A path can contain a colon; only the repo/path boundary (first colon) must split.
    const client = fakeClient({ download: vi.fn(async () => Buffer.from('x')) });
    const conn = createGithubConnector(client, ['o/r']);
    await conn.fetch({ externalId: 'o/r:docs/weird:name.md', name: 'weird:name.md', mimeType: 'text/markdown' });
    expect(client.download).toHaveBeenCalledWith('o/r', 'docs/weird:name.md');
  });

  it('test_parse_github_config_validates_token_and_repos', () => {
    expect(parseGithubConfig('{"token":"t","repos":["o/r"]}')).toEqual({ token: 't', repos: ['o/r'] });
    expect(() => parseGithubConfig('{"repos":["o/r"]}')).toThrow(GithubApiError); // missing token
    expect(() => parseGithubConfig('{"token":"t","repos":[]}')).toThrow(GithubApiError); // empty repos
    expect(() => parseGithubConfig('not json')).toThrow(GithubApiError);
    // serialize/parse round-trip (the contract cannot drift).
    expect(parseGithubConfig(serializeGithubConfig({ token: 't', repos: ['o/r'] }))).toEqual({ token: 't', repos: ['o/r'] });
  });
});
