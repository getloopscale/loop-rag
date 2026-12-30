/**
 * Where the uploaded files are kept: a bucket that speaks the S3 protocol, set by whoever runs the
 * service (#423). The connector that reads the bucket of a customer (`connectors/s3-client.ts`) is
 * another matter: it never writes, and its credentials belong to the customer.
 */
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Pool } from 'pg';

export interface OriginalStorage {
  /** The storage refuses bytes that do not have this SHA-256. */
  put(key: string, bytes: Uint8Array, file: { readonly mime: string; readonly sha256: string }): Promise<void>;
  get(key: string): Promise<Uint8Array>;
  /** Removing a key that is not there is not an error. */
  remove(key: string): Promise<void>;
  /** An address that downloads the file without another credential, for `seconds`. */
  signedUrl(key: string, file: { readonly mime: string; readonly name: string }, seconds: number): Promise<string>;
}

export interface OriginalStorageConfig {
  readonly bucket: string;
  readonly region: string;
  /** For a storage other than AWS. Whoever downloads has to reach it. */
  readonly endpoint?: string;
  /** Without them the SDK looks for the credentials of the machine, as an IAM role. */
  readonly credentials?: { readonly accessKeyId: string; readonly secretAccessKey: string };
}

/** Null when no bucket is set: the service then keeps only the text, as it always did. */
export function originalStorageConfig(env: NodeJS.ProcessEnv): OriginalStorageConfig | null {
  const read = (name: string): string | undefined => env[`LOOPRAG_ORIGINALS_${name}`]?.trim() || undefined;
  const bucket = read('S3_BUCKET');
  if (bucket === undefined) return null;
  const endpoint = read('S3_ENDPOINT');
  const accessKeyId = read('S3_ACCESS_KEY_ID');
  const secretAccessKey = read('S3_SECRET_ACCESS_KEY');
  if ((accessKeyId === undefined) !== (secretAccessKey === undefined)) {
    throw new Error('LOOPRAG_ORIGINALS_S3_ACCESS_KEY_ID and LOOPRAG_ORIGINALS_S3_SECRET_ACCESS_KEY go together: set both, or neither');
  }
  return {
    bucket,
    region: read('S3_REGION') ?? 'us-east-1',
    ...(endpoint === undefined ? {} : { endpoint }),
    ...(accessKeyId === undefined || secretAccessKey === undefined ? {} : { credentials: { accessKeyId, secretAccessKey } }),
  };
}

export function originalStorageFrom(env: NodeJS.ProcessEnv): OriginalStorage | undefined {
  const config = originalStorageConfig(env);
  return config === null ? undefined : createS3OriginalStorage(config);
}

/**
 * Holds a file in the database until the worker reads it, for a service without a bucket (#540). The
 * key is `<workspace>/<id>`, and the row of the file is there before its bytes.
 */
export function createWaitingStorage(pool: Pick<Pool, 'query'>): OriginalStorage {
  const partsOf = (key: string): [string, string] => [key.slice(0, key.lastIndexOf('/')), key.slice(key.lastIndexOf('/') + 1)];
  return {
    async put(key, bytes) {
      await pool.query('INSERT INTO waiting_file_contents (workspace_id, id, bytes) VALUES ($1, $2, $3)', [
        ...partsOf(key),
        Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      ]);
    },
    async get(key) {
      const { rows } = await pool.query<{ bytes: Buffer }>(
        'SELECT bytes FROM waiting_file_contents WHERE workspace_id = $1 AND id = $2',
        partsOf(key),
      );
      if (rows[0] === undefined) throw new Error(`no file waits under ${key}`);
      return rows[0].bytes;
    },
    async remove(key) {
      await pool.query('DELETE FROM waiting_file_contents WHERE workspace_id = $1 AND id = $2', partsOf(key));
    },
    signedUrl: () => Promise.reject(new Error('a file that waits in the database has no address')),
  };
}

export function createS3OriginalStorage(config: OriginalStorageConfig): OriginalStorage {
  const client = new S3Client({
    region: config.region,
    // Other servers rarely answer at `bucket.host`.
    ...(config.endpoint === undefined ? {} : { endpoint: config.endpoint, forcePathStyle: true }),
    ...(config.credentials === undefined ? {} : { credentials: config.credentials }),
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  const Bucket = config.bucket;

  return {
    async put(Key, bytes, { mime, sha256 }) {
      await client.send(
        new PutObjectCommand({
          Bucket, Key, Body: bytes, ContentType: mime, ContentLength: bytes.byteLength,
          ChecksumSHA256: Buffer.from(sha256, 'hex').toString('base64'),
        }),
      );
    },
    async get(Key) {
      const { Body } = await client.send(new GetObjectCommand({ Bucket, Key }));
      if (Body === undefined) throw new Error(`the storage returned no body for ${Key}`);
      return Body.transformToByteArray();
    },
    async remove(Key) {
      await client.send(new DeleteObjectCommand({ Bucket, Key }));
    },
    signedUrl(Key, { mime, name }, expiresIn) {
      return getSignedUrl(
        client,
        // Always a download: an HTML file that a customer sent must not run as a page of the storage.
        new GetObjectCommand({
          Bucket, Key, ResponseContentType: mime, ResponseContentDisposition: `attachment; filename*=UTF-8''${encodeName(name)}`,
        }),
        { expiresIn },
      );
    },
  };
}

/** RFC 5987, which is stricter than `encodeURIComponent`. */
const encodeName = (name: string): string =>
  encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
