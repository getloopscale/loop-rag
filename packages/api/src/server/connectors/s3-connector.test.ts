/**
 * M15 — S3Connector unit tests (hermetic, fake S3SourceClient).
 * Proves: list objects → SourceRefs by external_id=Key, continuation-cursor
 * threading, unsupported-MIME skip, fetch→fileToText, a vanished object (NoSuchKey)
 * surfaces a typed skip, empty bucket → [] + nextCursor:''.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import type { SourceRef } from 'looprag-core/connectors';

import { SourceUnavailableError } from './connector-sync.js';
import { createS3Connector } from './s3-connector.js';
import { S3ObjectNotFoundError, S3ObjectTooLargeError, type S3ListResult, type S3SourceClient } from './s3-client.js';

const fixture = (name: string): Buffer =>
  readFileSync(fileURLToPath(new URL(`../../../tests/fixtures/${name}`, import.meta.url)));

function fakeClient(over: Partial<S3SourceClient> = {}): S3SourceClient {
  return {
    list: vi.fn(async (): Promise<S3ListResult> => ({ objects: [] })),
    fetch: vi.fn(async () => Buffer.from('')),
    ...over,
  };
}

async function collect(sources: AsyncIterable<SourceRef>): Promise<SourceRef[]> {
  const out: SourceRef[] = [];
  for await (const s of sources) out.push(s);
  return out;
}

describe('S3Connector', () => {
  it('test_first_discover_lists_objects_as_sourcerefs', async () => {
    const list = vi.fn(async (): Promise<S3ListResult> => ({
      objects: [
        { key: 'docs/a.txt', size: 3, lastModified: new Date('2026-07-01T00:00:00Z') },
        { key: 'b.md', size: 5 },
      ],
    }));
    const conn = createS3Connector(fakeClient({ list }));
    const refs = await collect((await conn.discover()).sources);
    expect(refs.map((r) => r.externalId)).toEqual(['docs/a.txt', 'b.md']);
    expect(refs[0]).toMatchObject({ name: 'a.txt', mimeType: 'text/plain', removed: false });
    expect(refs[0]?.modifiedTime).toBe('2026-07-01T00:00:00.000Z');
  });

  it('test_discover_threads_continuation_cursor', async () => {
    const list = vi.fn(async (input: { cursor?: string }): Promise<S3ListResult> =>
      input.cursor === undefined
        ? { objects: [{ key: 'a.txt', size: 1 }], nextCursor: 'CT' }
        : { objects: [{ key: 'b.txt', size: 1 }] },
    );
    const conn = createS3Connector(fakeClient({ list }));
    const first = await conn.discover();
    expect(first.nextCursor).toBe('CT');
    const second = await conn.discover('CT');
    expect(list).toHaveBeenLastCalledWith({ cursor: 'CT' });
    expect(second.nextCursor).toBe(''); // sweep complete
  });

  it('test_discover_skips_unsupported_mime', async () => {
    const list = vi.fn(async (): Promise<S3ListResult> => ({
      objects: [{ key: 'archive.zip', size: 10 }, { key: 'ok.txt', size: 2 }],
    }));
    const conn = createS3Connector(fakeClient({ list }));
    const refs = await collect((await conn.discover()).sources);
    expect(refs.map((r) => r.externalId)).toEqual(['ok.txt']); // .zip skipped
  });

  it('test_fetch_downloads_and_extracts_text', async () => {
    const fetch = vi.fn(async () => Buffer.from('plain body'));
    const conn = createS3Connector(fakeClient({ fetch }));
    const content = await conn.fetch({ externalId: 'a.txt', name: 'a.txt', mimeType: 'text/plain' });
    expect(fetch).toHaveBeenCalledWith('a.txt');
    expect(content.text).toContain('plain body');
    expect(content.mimeType).toBe('text/plain');
  });

  it('test_fetch_missing_object_surfaces_typed_skip', async () => {
    const fetch = vi.fn(async () => { throw new S3ObjectNotFoundError('gone.txt'); });
    const conn = createS3Connector(fakeClient({ fetch }));
    await expect(
      conn.fetch({ externalId: 'gone.txt', name: 'gone.txt', mimeType: 'text/plain' }),
    ).rejects.toBeInstanceOf(SourceUnavailableError);
  });

  it('an OVERSIZED object surfaces a per-source skip (poison-pill guard, not a whole-run failure)', async () => {
    const fetch = vi.fn(async () => { throw new S3ObjectTooLargeError('big.txt', 999, 100); });
    const conn = createS3Connector(fakeClient({ fetch }));
    await expect(
      conn.fetch({ externalId: 'big.txt', name: 'big.txt', mimeType: 'text/plain' }),
    ).rejects.toBeInstanceOf(SourceUnavailableError);
  });

  it('an UNPARSEABLE object (FileParseError) surfaces a per-source skip', async () => {
    // a .pdf key whose bytes are not a valid PDF → fileToText throws FileParseError.
    const fetch = vi.fn(async () => Buffer.from('not a pdf'));
    const conn = createS3Connector(fakeClient({ fetch }));
    await expect(
      conn.fetch({ externalId: 'corrupt.pdf', name: 'corrupt.pdf', mimeType: 'application/pdf' }),
    ).rejects.toBeInstanceOf(SourceUnavailableError);
  });

  // #104 — a connector-fetched PDF that OCR cannot read carries ocr_gap end-to-end (real helper +
  // real detection over the committed #103 fixtures), threaded to metadata by connector-sync.
  it('a PDF object that OCR cannot read surfaces ocr_gap in SourceContent (#104)', async () => {
    const conn = createS3Connector(fakeClient({ fetch: vi.fn(async () => fixture('picture-without-words.pdf')) }));
    const content = await conn.fetch({ externalId: 'scan.pdf', name: 'scan.pdf', mimeType: 'application/pdf' });
    expect(content.ocr_gap).toBe(true);
  }, 30_000);

  it('a text-layer PDF object does NOT surface ocr_gap (#104)', async () => {
    const conn = createS3Connector(fakeClient({ fetch: vi.fn(async () => fixture('text-layer.pdf')) }));
    const content = await conn.fetch({ externalId: 'doc.pdf', name: 'doc.pdf', mimeType: 'application/pdf' });
    expect(content.ocr_gap).toBeUndefined();
    expect(content.text.length).toBeGreaterThan(0);
  });

  it('a CONNECTION-scoped error (not object-scoped) still propagates (fail-closed)', async () => {
    // A generic error (e.g. a throttle/auth failure surfaced by the client) is NOT a
    // per-source skip — it must fail the whole run so the cursor is not advanced.
    const fetch = vi.fn(async () => { throw new Error('boom'); });
    const conn = createS3Connector(fakeClient({ fetch }));
    await expect(
      conn.fetch({ externalId: 'a.txt', name: 'a.txt', mimeType: 'text/plain' }),
    ).rejects.not.toBeInstanceOf(SourceUnavailableError);
  });

  it('test_discover_empty_bucket', async () => {
    const conn = createS3Connector(fakeClient());
    const { sources, nextCursor } = await conn.discover();
    expect(await collect(sources)).toHaveLength(0);
    expect(nextCursor).toBe('');
  });

  it('maps common office/pdf extensions to their MIME types', async () => {
    const list = vi.fn(async (): Promise<S3ListResult> => ({
      objects: [{ key: 'r.pdf', size: 1 }, { key: 'd.docx', size: 1 }, { key: 't.csv', size: 1 }],
    }));
    const conn = createS3Connector(fakeClient({ list }));
    const refs = await collect((await conn.discover()).sources);
    expect(refs.map((r) => r.mimeType)).toEqual([
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/csv',
    ]);
  });
});
