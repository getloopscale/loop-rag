/**
 * ROADMAP-v4 M4 (T1.2) — the Box connector.
 *
 * Implements the domain `Connector` port over the `BoxClient` port (DIP, hermetic-testable).
 * Box is OAuth2-refresh (rotating refresh_token — the shared token service handles it, ADR-1).
 * `discover` full-sweeps the account's text/markdown files (recursive folder walk); the M11
 * sha-dedup makes unchanged files cheap no-ops (S3 model), so no delta cursor (`nextCursor:''`).
 * The Box file `id` is the stable `external_id`.
 */
import { basename } from 'node:path';

import type { Connector, DiscoverResult, SourceContent, SourceOrigin, SourceRef } from 'looprag-core/connectors';

import { FileParseError } from '../ingest/file-to-text.js';

import { extractConnectorSource } from './_connector-extract.js';
import { SourceUnavailableError } from './connector-sync.js';
import { mimeFromName } from './mime-from-name.js';

/** A Box file (from the folder-items walk). */
export interface BoxFile {
  readonly id: string;
  readonly name: string;
  readonly sha1?: string;
  readonly origin?: SourceOrigin;
}

/** Narrow port over the Box REST API (the DIP boundary; raw-fetch impl in `box-client.ts`). */
export interface BoxClient {
  /** Every file in the account (recursive folder walk). */
  listFiles(): Promise<BoxFile[]>;
  /** Download one file's bytes. */
  download(id: string): Promise<Buffer>;
}

/** Raised on a Box API failure (401/403/429/5xx) — typed, carries the HTTP status. */
export class BoxApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'BoxApiError';
    this.status = status;
  }
}

async function* fromArray<T>(items: readonly T[]): AsyncIterable<T> {
  await Promise.resolve(); // satisfy require-await; keeps the AsyncIterable contract
  for (const item of items) yield item;
}

export function createBoxConnector(client: BoxClient): Connector {
  return {
    providerId: 'box',

    async discover(): Promise<DiscoverResult> {
      const files = await client.listFiles();
      const sources: SourceRef[] = [];
      for (const f of files) {
        const mimeType = mimeFromName(f.name);
        if (mimeType === undefined) continue; // unsupported type — skip
        sources.push({ externalId: f.id, name: basename(f.name), mimeType, ...(f.sha1 === undefined ? {} : { version: `${f.sha1}:${f.name}` }), ...(f.origin === undefined ? {} : { origin: f.origin }), removed: false });
      }
      return { sources: fromArray(sources), nextCursor: '', isComplete: () => true };
    },

    async fetch(ref: SourceRef): Promise<SourceContent> {
      try {
        const buf = await client.download(ref.externalId);
        return await extractConnectorSource(buf, ref.mimeType, ref.name);
      } catch (err) {
        if (err instanceof FileParseError) throw new SourceUnavailableError(ref.externalId, err);
        throw err;
      }
    },
  };
}
