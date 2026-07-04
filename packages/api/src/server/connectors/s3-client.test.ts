/**
 * M15 — S3SourceClient adapter unit tests (hermetic, injected `send` seam).
 * Proves: ListObjectsV2 pagination threads ContinuationToken, folder keys skipped,
 * empty page → [], GetObject bytes → Buffer, oversized → typed error, and the
 * S3 error taxonomy (NoSuchBucket/AccessDenied/SlowDown → S3ApiError; NoSuchKey →
 * S3ObjectNotFoundError). No AWS network.
 */
import type { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';

import {
  createS3Client,
  parseS3Config,
  serializeS3Config,
  S3ApiError,
  S3ObjectNotFoundError,
  S3ObjectTooLargeError,
  type S3ConnectorConfig,
} from './s3-client.js';

const CONFIG: S3ConnectorConfig = {
  accessKeyId: 'AKIA',
  secretAccessKey: 'skritt',
  region: 'us-east-1',
  bucket: 'my-bucket',
};

/** An SDK-shaped error: `name` === S3 Code, `$metadata.httpStatusCode` === HTTP status. */
function s3Error(name: string, status: number): Error {
  const e = new Error(name) as Error & { $metadata: { httpStatusCode: number } };
  e.name = name;
  e.$metadata = { httpStatusCode: status };
  return e;
}

describe('S3SourceClient', () => {
  it('test_list_maps_objects_and_skips_folder_keys', async () => {
    const send = vi.fn(async () => ({
      Contents: [
        { Key: 'a.txt', Size: 3, LastModified: new Date('2026-07-01T00:00:00Z') },
        { Key: 'sub/', Size: 0 }, // a pseudo-folder — must be skipped
      ],
      IsTruncated: false,
    }));
    const client = createS3Client(CONFIG, { send });
    const { objects, nextCursor } = await client.list({});
    expect(objects.map((o) => o.key)).toEqual(['a.txt']);
    expect(nextCursor).toBeUndefined();
  });

  it('test_list_threads_continuation_token', async () => {
    const send = vi.fn(async (command: ListObjectsV2Command | GetObjectCommand) => {
      const input = (command as ListObjectsV2Command).input;
      if (input.ContinuationToken === undefined) {
        return { Contents: [{ Key: 'a.txt', Size: 1 }], IsTruncated: true, NextContinuationToken: 'CT' };
      }
      return { Contents: [{ Key: 'b.txt', Size: 1 }], IsTruncated: false };
    });
    const client = createS3Client(CONFIG, { send });
    const first = await client.list({});
    expect(first.nextCursor).toBe('CT');
    const second = await client.list({ cursor: 'CT' });
    expect(second.objects.map((o) => o.key)).toEqual(['b.txt']);
    // the second call passed ContinuationToken:'CT' to the command
    const secondInput = (send.mock.calls[1]![0] as ListObjectsV2Command).input;
    expect(secondInput.ContinuationToken).toBe('CT');
    expect(secondInput.Bucket).toBe('my-bucket');
  });

  it('test_list_empty_page_no_contents', async () => {
    const send = vi.fn(async () => ({ IsTruncated: false })); // Contents undefined
    const client = createS3Client(CONFIG, { send });
    const { objects, nextCursor } = await client.list({});
    expect(objects).toEqual([]);
    expect(nextCursor).toBeUndefined();
  });

  it('test_fetch_returns_object_bytes', async () => {
    const payload = new TextEncoder().encode('hello file');
    const send = vi.fn(async (_command: ListObjectsV2Command | GetObjectCommand) => ({
      Body: { transformToByteArray: async () => payload },
      ContentLength: payload.byteLength,
    }));
    const client = createS3Client(CONFIG, { send });
    const buf = await client.fetch('a.txt');
    expect(buf.toString('utf-8')).toBe('hello file');
    // GetObject was called with the bucket + key
    const input = (send.mock.calls[0]![0] as GetObjectCommand).input;
    expect(input.Bucket).toBe('my-bucket');
    expect(input.Key).toBe('a.txt');
  });

  it('test_fetch_oversized_object_throws_typed', async () => {
    const send = vi.fn(async () => ({
      Body: { transformToByteArray: async () => new Uint8Array(0) },
      ContentLength: 999_999_999,
    }));
    const client = createS3Client(CONFIG, { send, maxBytes: 1024 });
    await expect(client.fetch('huge.txt')).rejects.toBeInstanceOf(S3ObjectTooLargeError);
  });

  it('test_error_mapping_list_NoSuchBucket_404', async () => {
    const send = vi.fn(async () => { throw s3Error('NoSuchBucket', 404); });
    const client = createS3Client(CONFIG, { send });
    await expect(client.list({})).rejects.toMatchObject({ name: 'S3ApiError', status: 404 });
  });

  it('test_error_mapping_list_AccessDenied_403', async () => {
    const send = vi.fn(async () => { throw s3Error('AccessDenied', 403); });
    const client = createS3Client(CONFIG, { send });
    await expect(client.list({})).rejects.toMatchObject({ name: 'S3ApiError', status: 403 });
  });

  it('test_error_mapping_list_SlowDown_503_is_retryable', async () => {
    const send = vi.fn(async () => { throw s3Error('SlowDown', 503); });
    const client = createS3Client(CONFIG, { send });
    await expect(client.list({})).rejects.toMatchObject({ name: 'S3ApiError', status: 503, retryable: true });
  });

  it('test_error_mapping_fetch_NoSuchKey_is_object_not_found', async () => {
    const send = vi.fn(async () => { throw s3Error('NoSuchKey', 404); });
    const client = createS3Client(CONFIG, { send });
    await expect(client.fetch('gone.txt')).rejects.toBeInstanceOf(S3ObjectNotFoundError);
  });

  it('maps a NotFound/404 alias on fetch to S3ObjectNotFoundError', async () => {
    const send = vi.fn(async () => { throw s3Error('NotFound', 404); });
    const client = createS3Client(CONFIG, { send });
    await expect(client.fetch('gone.txt')).rejects.toBeInstanceOf(S3ObjectNotFoundError);
  });

  it('maps a ServiceUnavailable/503 to a retryable S3ApiError (alias of SlowDown)', async () => {
    const send = vi.fn(async () => { throw s3Error('ServiceUnavailable', 503); });
    const client = createS3Client(CONFIG, { send });
    await expect(client.list({})).rejects.toMatchObject({ name: 'S3ApiError', status: 503, retryable: true });
  });

  it('fetch throws a typed error when the GetObject Body is undefined', async () => {
    const send = vi.fn(async (_c: ListObjectsV2Command | GetObjectCommand) => ({ ContentLength: 3, Body: undefined }));
    const client = createS3Client(CONFIG, { send });
    await expect(client.fetch('a.txt')).rejects.toMatchObject({ name: 'S3ApiError' });
  });

  it('DOS: enforces the byte cap on the ACTUAL bytes even when ContentLength under-reports (CWE-770)', async () => {
    // server reports a tiny size but the body is huge → the post-buffer check must catch it.
    const bodySpy = vi.fn(async () => new Uint8Array(5000));
    const send = vi.fn(async (_c: ListObjectsV2Command | GetObjectCommand) => ({
      Body: { transformToByteArray: bodySpy },
      ContentLength: 10, // lies
    }));
    const client = createS3Client(CONFIG, { send, maxBytes: 1024 });
    await expect(client.fetch('sneaky.txt')).rejects.toBeInstanceOf(S3ObjectTooLargeError);
  });

  it('DOS: the oversized guard refuses BEFORE buffering the body (ContentLength honored)', async () => {
    const bodySpy = vi.fn(async () => new Uint8Array(0));
    const send = vi.fn(async (_c: ListObjectsV2Command | GetObjectCommand) => ({
      Body: { transformToByteArray: bodySpy },
      ContentLength: 999_999,
    }));
    const client = createS3Client(CONFIG, { send, maxBytes: 1024 });
    await expect(client.fetch('huge.txt')).rejects.toBeInstanceOf(S3ObjectTooLargeError);
    expect(bodySpy).not.toHaveBeenCalled(); // never buffered
  });

  it('list skips empty-string + missing Key entries (defensive)', async () => {
    const send = vi.fn(async (_c: ListObjectsV2Command | GetObjectCommand) => ({
      Contents: [{ Key: 'ok.txt', Size: 1 }, { Key: '' }, { Size: 5 }],
      IsTruncated: false,
    }));
    const client = createS3Client(CONFIG, { send });
    const { objects } = await client.list({});
    expect(objects.map((o) => o.key)).toEqual(['ok.txt']);
  });

  it('list returns no cursor when truncated but NextContinuationToken is absent (no re-sweep loop)', async () => {
    const send = vi.fn(async (_c: ListObjectsV2Command | GetObjectCommand) => ({ Contents: [], IsTruncated: true }));
    const client = createS3Client(CONFIG, { send });
    const { nextCursor } = await client.list({});
    expect(nextCursor).toBeUndefined();
  });

  describe('parseS3Config', () => {
    it('parses a valid credential JSON with optional fields (no tenant-supplied endpoint — SSRF guard)', () => {
      const cfg = parseS3Config(JSON.stringify({
        accessKeyId: 'AKIA', secretAccessKey: 's', region: 'us-east-1', bucket: 'b',
        prefix: 'docs/', sessionToken: 'tok', endpointUrl: 'https://evil.example',
      }));
      // endpointUrl is NOT parsed — a tenant cannot point the S3 client at an arbitrary host.
      expect(cfg).toEqual({
        accessKeyId: 'AKIA', secretAccessKey: 's', region: 'us-east-1', bucket: 'b',
        prefix: 'docs/', sessionToken: 'tok',
      });
      expect((cfg as unknown as Record<string, unknown>)['endpointUrl']).toBeUndefined();
    });

    it('throws a typed error on malformed JSON', () => {
      expect(() => parseS3Config('not-json')).toThrow(S3ApiError);
    });

    it('throws a typed error on a null / non-object payload', () => {
      expect(() => parseS3Config('null')).toThrow(/not an object/);
      expect(() => parseS3Config('5')).toThrow(/not an object/);
    });

    it('throws a typed error when a required field is missing', () => {
      expect(() => parseS3Config(JSON.stringify({ accessKeyId: 'a', secretAccessKey: 's', region: 'r' }))).toThrow(/bucket/);
    });

    it('throws a typed error when a required field is present but empty', () => {
      expect(() => parseS3Config(JSON.stringify({ accessKeyId: 'a', secretAccessKey: 's', region: '', bucket: 'b' }))).toThrow(/region/);
    });

    it('round-trips via serializeS3Config', () => {
      const cfg = { accessKeyId: 'AKIA', secretAccessKey: 's', region: 'r', bucket: 'b', prefix: 'p/', sessionToken: 't' };
      expect(parseS3Config(serializeS3Config(cfg))).toEqual(cfg);
    });
  });

  it('applies the prefix to the list command', async () => {
    const send = vi.fn(async (_command: ListObjectsV2Command | GetObjectCommand) => ({ Contents: [], IsTruncated: false }));
    const client = createS3Client({ ...CONFIG, prefix: 'docs/' }, { send });
    await client.list({});
    const input = (send.mock.calls[0]![0] as ListObjectsV2Command).input;
    expect(input.Prefix).toBe('docs/');
  });
});
