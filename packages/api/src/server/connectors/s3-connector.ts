/**
 * M15 connector (T3.1) — the Amazon S3 connector.
 *
 * Implements the domain `Connector` port over the `S3SourceClient` (DIP, hermetic-
 * testable). S3 keyset pagination maps directly onto the port's opaque cursor
 * (blueprint ADR-2): `discover(cursor)` returns ONE `ListObjectsV2` page,
 * `nextCursor = NextContinuationToken` while truncated, else `''` (sweep complete;
 * next run restarts a full sweep — the `resolveIngest` sha256 dedup makes unchanged
 * objects a cheap no-op). The object `Key` is the stable `external_id`. Change
 * detection is delegated to the sha-dedup, so the connector carries NO watermark.
 * A vanished object (`NoSuchKey`) at fetch time → a per-source skip (ADR-5).
 *
 * @see .claude/knowledge-base/discoveries/blueprints/s3-connector-blueprint.md § 1
 */
import { extname, basename } from 'node:path';

import type {
  Connector,
  DiscoverResult,
  SourceContent,
  SourceRef,
} from '@usetheo/rag/connectors';

import { fileToText } from '../ingest/file-to-text.js';

import { SourceUnavailableError } from './connector-sync.js';
import { S3ObjectNotFoundError, type S3SourceClient } from './s3-client.js';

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

    async discover(cursor?: string): Promise<DiscoverResult> {
      const result = await client.list(cursor !== undefined && cursor !== '' ? { cursor } : {});
      const sources: SourceRef[] = [];
      for (const obj of result.objects) {
        const mimeType = mimeFromKey(obj.key);
        if (mimeType === undefined) continue; // unsupported type — skip
        sources.push({
          externalId: obj.key,
          name: basename(obj.key),
          mimeType,
          ...(obj.lastModified !== undefined ? { modifiedTime: obj.lastModified.toISOString() } : {}),
          removed: false,
        });
      }
      // Empty nextCursor = the sweep is complete (S3 was not truncated).
      return { sources: fromArray(sources), nextCursor: result.nextCursor ?? '' };
    },

    async fetch(ref: SourceRef): Promise<SourceContent> {
      let buf: Buffer;
      try {
        buf = await client.fetch(ref.externalId);
      } catch (err) {
        // An object deleted between the listing and this fetch → skip this source
        // (the sweep continues); the sync loop treats SourceUnavailableError as a skip.
        if (err instanceof S3ObjectNotFoundError) {
          throw new SourceUnavailableError(ref.externalId, err);
        }
        throw err;
      }
      const text = await fileToText(buf, ref.mimeType, ref.name);
      return { text, mimeType: ref.mimeType };
    },
  };
}
