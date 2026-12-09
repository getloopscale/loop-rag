/**
 * ROADMAP-v4 M0 (T1.2) — Dropbox connector unit tests (hermetic: fake DropboxClient).
 * No live Dropbox, no DROPBOX_* env — the client port is injected.
 */
import { describe, expect, it, vi } from 'vitest';

import type { SourceRef } from 'looprag-core/connectors';

import { createDropboxConnector, type DropboxClient } from './dropbox-connector.js';

async function collect(stream: AsyncIterable<SourceRef>): Promise<SourceRef[]> {
  const out: SourceRef[] = [];
  for await (const s of stream) out.push(s);
  return out;
}

function fakeClient(overrides: Partial<DropboxClient>): DropboxClient {
  return {
    listFiles: vi.fn(async () => []),
    getLatestCursor: vi.fn(async () => 'CUR0'),
    listChanges: vi.fn(async () => ({ changes: [], newCursor: 'CUR0' })),
    download: vi.fn(async () => Buffer.from('')),
    ...overrides,
  };
}

describe('dropbox-connector (M0 T1.2)', () => {
  it('test_first_sync_lists_files_and_captures_cursor', async () => {
    const client = fakeClient({
      listFiles: vi.fn(async () => [{ path: '/a.txt', name: 'a.txt' }]),
      getLatestCursor: vi.fn(async () => 'CUR1'),
    });
    const conn = createDropboxConnector(client);
    const res = await conn.discover();
    const sources = await collect(res.sources);
    expect(sources[0]!.externalId).toBe('/a.txt'); // path identity (delta-native)
    expect(sources[0]!.mimeType).toBe('text/plain'); // derived from .txt
    expect(res.nextCursor).toBe('CUR1');
  });

  it('test_incremental_sync_uses_listChanges_with_prior_cursor', async () => {
    const client = fakeClient({
      listChanges: vi.fn(async () => ({
        changes: [
          { path: '/b.md', removed: false, file: { path: '/b.md', name: 'b.md' } },
          { path: '/gone.txt', removed: true }, // deleted delta carries only a path (no id)
        ],
        newCursor: 'CUR2',
      })),
    });
    const conn = createDropboxConnector(client);
    const res = await conn.discover('CUR1');
    const sources = await collect(res.sources);
    expect(client.listChanges).toHaveBeenCalledWith('CUR1');
    expect(sources.find((s) => s.externalId === '/gone.txt')?.removed).toBe(true);
    expect(sources.find((s) => s.externalId === '/b.md')?.removed).toBe(false);
    expect(res.nextCursor).toBe('CUR2');
  });

  it('test_fetch_downloads_and_converts_to_text', async () => {
    const client = fakeClient({ download: vi.fn(async () => Buffer.from('hello dropbox body')) });
    const conn = createDropboxConnector(client);
    const content = await conn.fetch({ externalId: '/a.txt', name: 'a.txt', mimeType: 'text/plain' });
    expect(content.text).toContain('hello dropbox body');
    expect(client.download).toHaveBeenCalledWith('/a.txt');
  });

  it('test_unsupported_extension_is_skipped', async () => {
    const client = fakeClient({ listFiles: vi.fn(async () => [{ path: '/archive.zip', name: 'archive.zip' }]) });
    const conn = createDropboxConnector(client);
    const sources = await collect((await conn.discover()).sources);
    expect(sources).toHaveLength(0); // .zip has no supported MIME → skipped
  });
});
