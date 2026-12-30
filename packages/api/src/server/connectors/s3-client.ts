/**
 * M15 — the S3 source client: a narrow, hermetically-testable port over the
 * official `@aws-sdk/client-s3` (blueprint ADR-3 / Rule 9 — the SDK's typed
 * models, error taxonomy, adaptive `SlowDown`/503 retry, and stream transforms
 * are the correctness surface we must not hand-roll). The SDK's broad `Body`
 * types + error classes are QUARANTINED here (ADR-4); the connector depends only
 * on the `S3SourceClient` port. Tests inject the `send` seam — zero test-only dep.
 *
 * Static IAM credentials only (ADR-3): a literal `credentials` object disables the
 * ambient AWS provider chain (tenant-config-only creds). Role-ARN is deferred.
 *
 * @see .claude/knowledge-base/discoveries/blueprints/s3-connector-blueprint.md § 5-6
 */
import {
  GetObjectCommand,
  ListObjectsV2Command,
  S3Client,
  type GetObjectCommandOutput,
  type ListObjectsV2CommandOutput,
} from '@aws-sdk/client-s3';

/** S3 keyset page size (S3 hard-caps a page at 1000 keys). */
const LIST_PAGE_SIZE = 1000;
/** Default per-object byte cap (OOM guard, ADR-2 / M15 risk R3) — 50 MiB. */
const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;

/**
 * Static-credential + bucket config for one S3 connection.
 *
 * NOTE: an S3-compatible endpoint override (e.g. MinIO) is DELIBERATELY NOT
 * accepted here — a tenant-supplied endpoint URL is an SSRF vector (the worker
 * would send SigV4-signed requests + reflect the body into the tenant's
 * collection; CWE-918). S3-compatible endpoints are deferred to a future
 * milestone behind an operator egress allowlist, never a tenant request field.
 */
export interface S3ConnectorConfig {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  readonly region: string;
  readonly bucket: string;
  readonly prefix?: string;
}

/** One object in a bucket listing (the fields M15 consumes). */
export interface S3ObjectRef {
  readonly key: string;
  readonly size: number;
  readonly lastModified?: Date;
}

/** One list pass: the objects on this page + the cursor to resume the next page. */
export interface S3ListResult {
  readonly objects: S3ObjectRef[];
  /** Present while the sweep is truncated — the S3 `NextContinuationToken` (ADR-2). */
  readonly nextCursor?: string;
}

/** Narrow port over S3 (the DIP boundary; the connector depends on THIS, not the SDK). */
export interface S3SourceClient {
  /** One keyset page; `cursor` resumes via a stored `NextContinuationToken`. */
  list(input: { cursor?: string }): Promise<S3ListResult>;
  /** Download one object's raw bytes (byte-capped). */
  fetch(key: string): Promise<Buffer>;
}

/** Raised on an S3 API failure — typed, never a bare crash. `retryable` marks `SlowDown`/503. */
export class S3ApiError extends Error {
  readonly status: number;
  readonly retryable: boolean;
  constructor(message: string, status: number, retryable = false) {
    super(message);
    this.name = 'S3ApiError';
    this.status = status;
    this.retryable = retryable;
  }
}

/** A `GetObject` on a key that no longer exists (concurrently deleted) — a per-object skip. */
export class S3ObjectNotFoundError extends Error {
  readonly key: string;
  constructor(key: string) {
    super(`S3 object not found: ${key}`);
    this.name = 'S3ObjectNotFoundError';
    this.key = key;
  }
}

/** An object whose `ContentLength` exceeds the byte cap — refused before buffering (OOM guard). */
export class S3ObjectTooLargeError extends Error {
  readonly key: string;
  readonly size: number;
  constructor(key: string, size: number, cap: number) {
    super(`S3 object ${key} is ${size} bytes, exceeding the ${cap}-byte cap`);
    this.name = 'S3ObjectTooLargeError';
    this.key = key;
    this.size = size;
  }
}

/** Injected send seam for hermetic tests (defaults to the real `S3Client.send`). */
export type S3Send = (command: ListObjectsV2Command | GetObjectCommand) => Promise<unknown>;

/** A `Body` that exposes the SDK v3 Node stream transform. */
interface TransformableBody {
  transformToByteArray(): Promise<Uint8Array>;
}

/** Map an SDK error to a typed domain error (single choke point — avoids the M14 DRY finding). */
function mapS3Error(err: unknown, key?: string): never {
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  const status = e.$metadata?.httpStatusCode ?? 0;
  const name = e.name ?? '';
  // A missing object on GetObject (or a 404 masked as one) → a per-object skip signal.
  if (key !== undefined && (name === 'NoSuchKey' || (name === 'NotFound' && status === 404))) {
    throw new S3ObjectNotFoundError(key);
  }
  // Throttling / transient unavailability is retryable (the SDK's adaptive retry
  // absorbs transient throttles; this surfaces the TERMINAL escape as retryable).
  const retryable = name === 'SlowDown' || name === 'ServiceUnavailable' || status === 503;
  throw new S3ApiError(`S3 API error (${name || status}): ${e.name ?? 'unknown'}`, status, retryable);
}

/**
 * Serialize an `S3ConnectorConfig` to the credential JSON stored in the vault.
 * Paired with `parseS3Config` so the credential-blob contract lives in ONE module
 * (DRY) — adding a field fails to compile on both the write and read paths.
 */
export function serializeS3Config(config: S3ConnectorConfig): string {
  return JSON.stringify({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    region: config.region,
    bucket: config.bucket,
    ...(config.prefix !== undefined ? { prefix: config.prefix } : {}),
    ...(config.sessionToken !== undefined ? { sessionToken: config.sessionToken } : {}),
  });
}

/**
 * Parse + validate a decrypted credential JSON string into an `S3ConnectorConfig`.
 * Fails LOUD (typed) on malformed JSON or a missing required field — defense in
 * depth at the composition root (the connect route already validated on write).
 */
export function parseS3Config(json: string): S3ConnectorConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new S3ApiError('malformed S3 credential JSON', 0);
  }
  if (raw === null || typeof raw !== 'object') {
    throw new S3ApiError('S3 credential is not an object', 0);
  }
  const r = raw as Record<string, unknown>;
  for (const field of ['accessKeyId', 'secretAccessKey', 'region', 'bucket'] as const) {
    if (typeof r[field] !== 'string' || r[field] === '') {
      throw new S3ApiError(`S3 credential missing required field: ${field}`, 0);
    }
  }
  return {
    accessKeyId: r['accessKeyId'] as string,
    secretAccessKey: r['secretAccessKey'] as string,
    region: r['region'] as string,
    bucket: r['bucket'] as string,
    ...(typeof r['prefix'] === 'string' ? { prefix: r['prefix'] } : {}),
    ...(typeof r['sessionToken'] === 'string' ? { sessionToken: r['sessionToken'] } : {}),
  };
}

export function createS3Client(
  config: S3ConnectorConfig,
  deps: { send?: S3Send; maxBytes?: number } = {},
): S3SourceClient {
  const maxBytes = deps.maxBytes ?? DEFAULT_MAX_BYTES;
  // A literal `credentials` object disables the ambient AWS provider chain (ADR-3).
  const client = new S3Client({
    region: config.region,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      ...(config.sessionToken !== undefined ? { sessionToken: config.sessionToken } : {}),
    },
    maxAttempts: 5,
    retryMode: 'adaptive',
  });
  // The command union resolves the right SDK overload via the GetObjectCommand narrow.
  const send = deps.send ?? ((command) => client.send(command as GetObjectCommand));

  return {
    async list(input: { cursor?: string }): Promise<S3ListResult> {
      let out: ListObjectsV2CommandOutput;
      try {
        out = (await send(
          new ListObjectsV2Command({
            Bucket: config.bucket,
            MaxKeys: LIST_PAGE_SIZE,
            ...(config.prefix !== undefined ? { Prefix: config.prefix } : {}),
            ...(input.cursor !== undefined ? { ContinuationToken: input.cursor } : {}),
          }),
        )) as ListObjectsV2CommandOutput;
      } catch (err) {
        mapS3Error(err);
      }
      const objects: S3ObjectRef[] = [];
      for (const obj of out.Contents ?? []) {
        const key = obj.Key;
        // Skip pseudo-folder keys (a trailing '/') — they carry no content.
        if (typeof key !== 'string' || key === '' || key.endsWith('/')) continue;
        objects.push({
          key,
          size: obj.Size ?? 0,
          ...(obj.LastModified !== undefined ? { lastModified: obj.LastModified } : {}),
        });
      }
      if (out.IsTruncated === true && typeof out.NextContinuationToken !== 'string') {
        throw new S3ApiError('S3 cut the listing and did not say where it goes on', 0);
      }
      return {
        objects,
        ...(out.IsTruncated === true && typeof out.NextContinuationToken === 'string'
          ? { nextCursor: out.NextContinuationToken }
          : {}),
      };
    },

    async fetch(key: string): Promise<Buffer> {
      let out: GetObjectCommandOutput;
      try {
        out = (await send(new GetObjectCommand({ Bucket: config.bucket, Key: key }))) as GetObjectCommandOutput;
      } catch (err) {
        mapS3Error(err, key);
      }
      // Fail-fast on the server-reported size (avoids buffering a huge object)...
      const size = out.ContentLength ?? 0;
      if (size > maxBytes) {
        throw new S3ObjectTooLargeError(key, size, maxBytes);
      }
      if (out.Body === undefined) {
        throw new S3ApiError(`S3 GetObject for ${key} returned no body`, 0);
      }
      const bytes = await (out.Body as unknown as TransformableBody).transformToByteArray();
      // ...and re-check the ACTUAL byte length (a server that under-reports or omits
      // ContentLength must not bypass the OOM guard — CWE-770 defense in depth).
      if (bytes.byteLength > maxBytes) {
        throw new S3ObjectTooLargeError(key, bytes.byteLength, maxBytes);
      }
      return Buffer.from(bytes);
    },
  };
}
