/**
 * M15 connector (T3.1) — the Amazon S3 connector.
 *
 * Implements the domain `Connector` port over the `S3SourceClient` (DIP, hermetic-
 * testable). Each run lists the whole bucket, page after page, and the date and size
 * of an object tell whether it has to be read again. The object `Key` is the stable
 * `external_id`. A vanished object (`NoSuchKey`) at fetch time → a per-source skip.
 */
import { extname, basename } from 'node:path';

import type {
  Connector,
  DiscoverResult,
  SourceContent,
  SourceRef,
} from 'looprag-core/connectors';

import { FileParseError } from '../ingest/file-to-text.js';

import { extractConnectorSource } from './_connector-extract.js';
import { SourceUnavailableError } from './connector-sync.js';
import { S3ObjectNotFoundError, S3ObjectTooLargeError, type S3SourceClient } from './s3-client.js';

/**
 * Extension → MIME map for the M8-supported formats (S3 `ListObjectsV2` does NOT
 * return a reliable Content-Type, so the connector derives the MIME from the key).
 * A tiny map (Rule 9 rung 4/5 — a `mime-types` dep is redundant for ~11 types).
 */
const EXT_TO_MIME: Record<string, string> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.csv': 'text/csv',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

/** Resolve an object key to a supported MIME, or `undefined` (→ skip). */
function mimeFromKey(key: string): string | undefined {
  return EXT_TO_MIME[extname(key).toLowerCase()];
}

async function* fromArray<T>(items: readonly T[]): AsyncIterable<T> {
  await Promise.resolve(); // satisfy require-await; keeps the AsyncIterable contract
  for (const item of items) yield item;
}

export function createS3Connector(client: S3SourceClient): Connector {
  return {
    providerId: 's3',

    async discover(): Promise<DiscoverResult> {
      const sources: SourceRef[] = [];
      let page: string | undefined;
      do {
        const result = await client.list(page === undefined ? {} : { cursor: page });
        for (const obj of result.objects) {
          const mimeType = mimeFromKey(obj.key);
          if (mimeType === undefined) continue; // unsupported type — skip
          const modified = obj.lastModified?.toISOString();
          sources.push({
            externalId: obj.key,
            name: basename(obj.key),
            mimeType,
            origin: { path: obj.key },
            ...(modified === undefined ? {} : { modifiedTime: modified, version: `${modified}:${String(obj.size)}` }),
            removed: false,
          });
        }
        page = result.nextCursor;
      } while (page !== undefined);
      return { sources: fromArray(sources), nextCursor: '', isComplete: () => true };
    },

    async fetch(ref: SourceRef): Promise<SourceContent> {
      // A single bad OBJECT must not poison the whole sweep (it would freeze the
      // cursor + re-hit the same object every run). Object-scoped failures — a
      // vanished object (NoSuchKey), an oversized object, or an unparseable object —
      // are downgraded to a per-source skip (SourceUnavailableError); the sync loop
      // continues. Connection-scoped failures (403/NoSuchBucket/throttle) still
      // propagate and fail the run fail-closed (cursor intact for a retry).
      try {
        const buf = await client.fetch(ref.externalId);
        return await extractConnectorSource(buf, ref.mimeType, ref.name);
      } catch (err) {
        if (
          err instanceof S3ObjectNotFoundError ||
          err instanceof S3ObjectTooLargeError ||
          err instanceof FileParseError
        ) {
          throw new SourceUnavailableError(ref.externalId, err);
        }
        throw err;
      }
    },
  };
}
