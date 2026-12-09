/**
 * M14 — Microsoft365Connector unit tests (hermetic, fake Microsoft365Client).
 * Proves: multi-drive full/incremental delta, {driveId:deltaLink} JSON cursor,
 * composite externalId (first-colon split, EC-1), skip folders (EC-2) +
 * unsupported MIME, deleted→removed, 410 resync drops the stale link,
 * unparseable cursor → first-sync (EC-3), empty drives/delta (EC-5),
 * bounded Retry-After retry then a typed error propagates.
 */
import { describe, expect, it, vi } from 'vitest';

import type { SourceRef } from 'looprag-core/connectors';

import {
  createMicrosoft365Connector,
} from './microsoft365-connector.js';
import {
  Microsoft365ApiError,
  type DeltaResult,
  type DriveDescriptor,
  type GraphDriveItem,
  type Microsoft365Client,
} from './microsoft365-client.js';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** A stub client whose responses are scripted per method. */
function fakeClient(overrides: Partial<Microsoft365Client> = {}): Microsoft365Client {
  return {
    listDrives: vi.fn(async () => [] as DriveDescriptor[]),
    delta: vi.fn(async (): Promise<DeltaResult> => ({ items: [] })),
    downloadContent: vi.fn(async () => Buffer.from('')),
    ...overrides,
  };
}

async function collect(sources: AsyncIterable<SourceRef>): Promise<SourceRef[]> {
  const out: SourceRef[] = [];
  for await (const s of sources) out.push(s);
  return out;
}

const noSleep = { sleep: async (): Promise<void> => undefined };

describe('Microsoft365Connector', () => {
  it('test_first_sync_enumerates_all_drives_full_delta', async () => {
    const listDrives = vi.fn(async () => [
      { id: 'd1', name: 'OneDrive' },
      { id: 'd2', name: 'Docs' },
    ]);
    const delta = vi.fn(async (driveId: string): Promise<DeltaResult> => {
      const item: GraphDriveItem = { id: `${driveId}item`, name: 'f.docx', file: { mimeType: DOCX } };
      return { items: [item], deltaLink: `link-${driveId}` };
    });
    const conn = createMicrosoft365Connector(fakeClient({ listDrives, delta }), noSleep);

    const { sources, nextCursor } = await conn.discover();
    const refs = await collect(sources);

    // full delta per drive (no saved link on first sync)
    expect(delta).toHaveBeenCalledWith('d1', undefined);
    expect(delta).toHaveBeenCalledWith('d2', undefined);
    expect(refs.map((r) => r.externalId).sort()).toEqual(['d1:d1item', 'd2:d2item']);
    expect(JSON.parse(nextCursor)).toEqual({ d1: 'link-d1', d2: 'link-d2' });
  });

  it('test_incremental_sync_uses_saved_deltalink_per_drive', async () => {
    const listDrives = vi.fn(async () => [{ id: 'd1', name: 'OneDrive' }]);
    const delta = vi.fn(async (): Promise<DeltaResult> => ({ items: [], deltaLink: 'link-new' }));
    const conn = createMicrosoft365Connector(fakeClient({ listDrives, delta }), noSleep);

    const { nextCursor } = await conn.discover(JSON.stringify({ d1: 'link-old' }));

    expect(delta).toHaveBeenCalledWith('d1', 'link-old');
    expect(JSON.parse(nextCursor)).toEqual({ d1: 'link-new' });
  });

  it('test_deleted_facet_maps_to_removed_sourceref', async () => {
    const listDrives = vi.fn(async () => [{ id: 'd1', name: 'OneDrive' }]);
    const delta = vi.fn(async (): Promise<DeltaResult> => ({
      items: [{ id: 'gone', name: '', deleted: { state: 'deleted' } }],
      deltaLink: 'l',
    }));
    const conn = createMicrosoft365Connector(fakeClient({ listDrives, delta }), noSleep);

    const refs = await collect((await conn.discover()).sources);

    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ externalId: 'd1:gone', removed: true });
  });

  it('test_resync_drops_drive_deltalink', async () => {
    const listDrives = vi.fn(async () => [{ id: 'd1', name: 'OneDrive' }]);
    const delta = vi.fn(async (): Promise<DeltaResult> => ({ items: [], resync: true }));
    const conn = createMicrosoft365Connector(fakeClient({ listDrives, delta }), noSleep);

    const { nextCursor } = await conn.discover(JSON.stringify({ d1: 'stale' }));

    expect(JSON.parse(nextCursor)).toEqual({}); // d1's stale link dropped → full re-enum next run
  });

  it('test_fetch_splits_composite_id_downloads_and_extracts_text', async () => {
    const downloadContent = vi.fn(async () => Buffer.from('plain body'));
    const conn = createMicrosoft365Connector(fakeClient({ downloadContent }), noSleep);

    const content = await conn.fetch({ externalId: 'd1:i1', name: 'f.txt', mimeType: 'text/plain' });

    expect(downloadContent).toHaveBeenCalledWith('d1', 'i1');
    expect(content.text).toContain('plain body');
    expect(content.mimeType).toBe('text/plain');
  });

  it('test_unsupported_mime_is_skipped_in_discover', async () => {
    const listDrives = vi.fn(async () => [{ id: 'd1', name: 'OneDrive' }]);
    const delta = vi.fn(async (): Promise<DeltaResult> => ({
      items: [{ id: 'z', name: 'a.zip', file: { mimeType: 'application/zip' } }],
      deltaLink: 'l',
    }));
    const conn = createMicrosoft365Connector(fakeClient({ listDrives, delta }), noSleep);

    const refs = await collect((await conn.discover()).sources);

    expect(refs).toHaveLength(0);
  });

  it('test_folder_item_is_skipped_in_discover (EC-2)', async () => {
    const listDrives = vi.fn(async () => [{ id: 'd1', name: 'OneDrive' }]);
    const delta = vi.fn(async (): Promise<DeltaResult> => ({
      items: [{ id: 'fold', name: 'Reports', folder: { childCount: 3 } }],
      deltaLink: 'l',
    }));
    const conn = createMicrosoft365Connector(fakeClient({ listDrives, delta }), noSleep);

    const refs = await collect((await conn.discover()).sources);

    expect(refs).toHaveLength(0);
  });

  it('test_fetch_splits_composite_id_on_first_colon (EC-1)', async () => {
    const downloadContent = vi.fn(async () => Buffer.from('x'));
    const conn = createMicrosoft365Connector(fakeClient({ downloadContent }), noSleep);

    await conn.fetch({ externalId: 'd1:item:with:colons', name: 'f.txt', mimeType: 'text/plain' });

    expect(downloadContent).toHaveBeenCalledWith('d1', 'item:with:colons');
  });

  it('test_discover_treats_unparseable_cursor_as_first_sync (EC-3)', async () => {
    const listDrives = vi.fn(async () => [{ id: 'd1', name: 'OneDrive' }]);
    const delta = vi.fn(async (): Promise<DeltaResult> => ({ items: [], deltaLink: 'fresh' }));
    const conn = createMicrosoft365Connector(fakeClient({ listDrives, delta }), noSleep);

    const { nextCursor } = await conn.discover('not-json');

    expect(delta).toHaveBeenCalledWith('d1', undefined); // treated as first sync
    expect(JSON.parse(nextCursor)).toEqual({ d1: 'fresh' });
  });

  it('test_discover_empty_drives_and_empty_delta (EC-5)', async () => {
    const conn = createMicrosoft365Connector(fakeClient({ listDrives: vi.fn(async () => []) }), noSleep);

    const { sources, nextCursor } = await conn.discover();
    const refs = await collect(sources);

    expect(refs).toHaveLength(0);
    expect(nextCursor).toBe('{}'); // valid empty cursor, no crash
  });

  it('XVAL-01: a 403 on ONE drive is skipped (warned); the other drives continue', async () => {
    const listDrives = vi.fn(async () => [
      { id: 'd1', name: 'Forbidden' },
      { id: 'd2', name: 'OK' },
    ]);
    const delta = vi.fn(async (driveId: string): Promise<DeltaResult> => {
      if (driveId === 'd1') throw new Microsoft365ApiError('forbidden', 403);
      return { items: [{ id: 'i2', name: 'b.txt', file: { mimeType: 'text/plain' } }], deltaLink: 'l2' };
    });
    const warnings: string[] = [];
    const conn = createMicrosoft365Connector(fakeClient({ listDrives, delta }), {
      ...noSleep,
      onWarn: (m) => warnings.push(m),
    });

    const { sources, nextCursor } = await conn.discover();
    const refs = await collect(sources);

    // d1 skipped (warned, cursor untouched); d2's item emitted + its link recorded.
    expect(refs.map((r) => r.externalId)).toEqual(['d2:i2']);
    expect(JSON.parse(nextCursor)).toEqual({ d2: 'l2' }); // d1 not present
    expect(warnings.some((w) => w.includes('d1') && w.includes('403'))).toBe(true);
  });

  it('XVAL-01b: a NON-403 delta error fails the whole sync closed (propagates)', async () => {
    const listDrives = vi.fn(async () => [{ id: 'd1', name: 'OneDrive' }]);
    const delta = vi.fn(async (): Promise<DeltaResult> => {
      throw new Microsoft365ApiError('server error', 500);
    });
    const conn = createMicrosoft365Connector(fakeClient({ listDrives, delta }), noSleep);
    await expect(conn.discover()).rejects.toBeInstanceOf(Microsoft365ApiError);
  });

  it('DOM-01: a driveId containing a colon fails loud at externalId build (invariant guard)', async () => {
    const listDrives = vi.fn(async () => [{ id: 'bad:drive', name: 'X' }]);
    const delta = vi.fn(async (): Promise<DeltaResult> => ({
      items: [{ id: 'i1', name: 'a.txt', file: { mimeType: 'text/plain' } }],
      deltaLink: 'l',
    }));
    const conn = createMicrosoft365Connector(fakeClient({ listDrives, delta }), noSleep);
    await expect(conn.discover()).rejects.toThrow(/driveId must not contain/);
  });

  it('fetch: a malformed (colon-less) externalId fails loud', async () => {
    const conn = createMicrosoft365Connector(fakeClient(), noSleep);
    await expect(
      conn.fetch({ externalId: 'no-colon-here', name: 'f.txt', mimeType: 'text/plain' }),
    ).rejects.toThrow(/malformed externalId/);
  });

  it('TQ-03: the bounded retry sleeps for Retry-After and stops at maxRetries on persistent throttle', async () => {
    const listDrives = vi.fn(async () => [{ id: 'd1', name: 'OneDrive' }]);
    const alwaysThrottled = vi.fn(async (): Promise<DeltaResult> => {
      throw new Microsoft365ApiError('throttled', 429, 7);
    });
    const sleeps: number[] = [];
    const conn = createMicrosoft365Connector(fakeClient({ listDrives, delta: alwaysThrottled }), {
      sleep: async (ms: number): Promise<void> => {
        sleeps.push(ms);
      },
      maxRetries: 4,
    });
    await expect(conn.discover()).rejects.toBeInstanceOf(Microsoft365ApiError);
    // 4 attempts → 3 sleeps, each honoring Retry-After (7s → 7000ms).
    expect(alwaysThrottled).toHaveBeenCalledTimes(4);
    expect(sleeps).toEqual([7000, 7000, 7000]);
  });

  it('test_throttle_retry_then_typed_error', async () => {
    const listDrives = vi.fn(async () => [{ id: 'd1', name: 'OneDrive' }]);
    // 429 twice then success → discover completes (bounded retry).
    let calls = 0;
    const delta = vi.fn(async (): Promise<DeltaResult> => {
      calls += 1;
      if (calls <= 2) throw new Microsoft365ApiError('throttled', 429, 1);
      return { items: [], deltaLink: 'ok' };
    });
    const conn = createMicrosoft365Connector(fakeClient({ listDrives, delta }), noSleep);
    const { nextCursor } = await conn.discover();
    expect(JSON.parse(nextCursor)).toEqual({ d1: 'ok' });
    expect(calls).toBe(3);

    // persistent 429 → propagate the typed error.
    const alwaysThrottled = vi.fn(async (): Promise<DeltaResult> => {
      throw new Microsoft365ApiError('throttled', 429, 1);
    });
    const conn2 = createMicrosoft365Connector(
      fakeClient({ listDrives, delta: alwaysThrottled }),
      noSleep,
    );
    await expect(conn2.discover()).rejects.toBeInstanceOf(Microsoft365ApiError);
  });
});
