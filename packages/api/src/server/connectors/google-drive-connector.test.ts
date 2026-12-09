/**
 * M12 connector-foundation (T3.1) — Google Drive connector tests (hermetic).
 * A fake DriveClient — no live Drive / no googleapis.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  createGoogleDriveConnector,
  DriveApiError,
  type DriveClient,
  type DriveChange,
  type DriveFile,
} from './google-drive-connector.js';

import type { SourceRef } from 'looprag-core/connectors';

function fakeClient(over: Partial<DriveClient> = {}): DriveClient {
  return {
    listFiles: vi.fn(async () => [] as DriveFile[]),
    getStartPageToken: vi.fn(async () => 'tok-0'),
    listChanges: vi.fn(async () => ({ changes: [] as DriveChange[], newStartPageToken: 'tok-1' })),
    exportText: vi.fn(async () => 'content'),
    ...over,
  };
}

async function collect(it: AsyncIterable<SourceRef>): Promise<SourceRef[]> {
  const out: SourceRef[] = [];
  for await (const x of it) out.push(x);
  return out;
}

describe('google-drive-connector (M12 T3.1)', () => {
  it('first sync lists files and returns a start page token as the cursor', async () => {
    const client = fakeClient({
      listFiles: vi.fn(async () => [
        { id: 'f1', name: 'a.gdoc', mimeType: 'application/vnd.google-apps.document' },
        { id: 'f2', name: 'b.gdoc', mimeType: 'application/vnd.google-apps.document' },
      ]),
      getStartPageToken: vi.fn(async () => 'START-42'),
    });
    const conn = createGoogleDriveConnector(client);
    const res = await conn.discover();
    const sources = await collect(res.sources);
    expect(sources.map((s) => s.externalId)).toEqual(['f1', 'f2']);
    expect(res.nextCursor).toBe('START-42');
    expect(client.listChanges).not.toHaveBeenCalled();
  });

  it('incremental sync uses changes.list with the prior cursor and returns the new token', async () => {
    const client = fakeClient({
      listChanges: vi.fn(async () => ({
        changes: [{ fileId: 'f3', removed: false, file: { id: 'f3', name: 'c', mimeType: 'text/plain' } }],
        newStartPageToken: 'START-99',
      })),
    });
    const conn = createGoogleDriveConnector(client);
    const res = await conn.discover('START-42');
    const sources = await collect(res.sources);
    expect(client.listChanges).toHaveBeenCalledWith('START-42');
    expect(client.listFiles).not.toHaveBeenCalled();
    expect(sources[0]?.externalId).toBe('f3');
    expect(res.nextCursor).toBe('START-99');
  });

  it('marks a removed source with removed=true (drives a document delete)', async () => {
    const client = fakeClient({
      listChanges: vi.fn(async () => ({
        changes: [{ fileId: 'gone', removed: true }],
        newStartPageToken: 'START-100',
      })),
    });
    const conn = createGoogleDriveConnector(client);
    const sources = await collect((await conn.discover('c')).sources);
    expect(sources[0]).toMatchObject({ externalId: 'gone', removed: true });
  });

  it('fetch exports the source to text', async () => {
    const client = fakeClient({ exportText: vi.fn(async () => 'the body text') });
    const conn = createGoogleDriveConnector(client);
    const content = await conn.fetch({ externalId: 'f1', name: 'a', mimeType: 'text/plain' });
    expect(content.text).toBe('the body text');
    expect(client.exportText).toHaveBeenCalledWith('f1', 'text/plain');
  });

  it('propagates a typed DriveApiError from the client (429/5xx, no bare crash)', async () => {
    const client = fakeClient({
      listFiles: vi.fn(async () => {
        throw new DriveApiError('rate limited', 429);
      }),
    });
    const conn = createGoogleDriveConnector(client);
    await expect(conn.discover()).rejects.toBeInstanceOf(DriveApiError);
  });
});
