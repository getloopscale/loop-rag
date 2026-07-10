/**
 * ROADMAP-v4 M0 (T1.2) — the Dropbox connector.
 *
 * Implements the domain `Connector` port over the `DropboxClient` port (DIP, hermetic-
 * testable with a fake). Mirrors the Google Drive incremental model: first sync = full
 * `list_folder` + a baseline cursor from `get_latest_cursor`; later syncs =
 * `list_folder/continue(cursor)` (deltas only). The stable `external_id` is the Dropbox
 * PATH (`path_lower`), NOT the file id — a `deleted` delta entry carries only a path, so
 * path identity is the only one that lets deletions match a stored document (see the
 * `DropboxFile` doc below). A `deleted` delta entry maps to `removed: true` (drives a
 * document delete). Dropbox `list_folder` returns no Content-Type, so the MIME is
 * derived from the file name (same approach as the S3 connector).
 */
import { extname, basename } from 'node:path';

import type { Connector, DiscoverResult, SourceContent, SourceRef } from '@usetheo/rag/connectors';

import { fileToText, FileParseError } from '../ingest/file-to-text.js';

import { SourceUnavailableError } from './connector-sync.js';

/**
 * A Dropbox file entry (from `list_folder`). Identity is `path` (path_lower), NOT the
 * Dropbox file id: Dropbox delta `deleted` entries carry ONLY a path (no id), so a
 * path-based `external_id` is the only way deletions can be matched to a stored
 * document. Trade-off: a rename/move is a delete(old path) + add(new path) — acceptable
 * (a moved file is a new source). Dropbox returns no MIME — derived from `name`.
 */
export interface DropboxFile {
  readonly path: string;
  readonly name: string;
  readonly modifiedTime?: string;
}

/** A Dropbox delta entry (from `list_folder/continue`): a file mutated or a path deleted. */
export interface DropboxChange {
  readonly path: string;
  readonly removed: boolean;
  readonly file?: DropboxFile;
}

/** Narrow port over the Dropbox REST API (the DIP boundary; raw-fetch impl in `dropbox-client.ts`). */
export interface DropboxClient {
  listFiles(): Promise<DropboxFile[]>;
  getLatestCursor(): Promise<string>;
  listChanges(cursor: string): Promise<{ changes: DropboxChange[]; newCursor: string }>;
  download(path: string): Promise<Buffer>;
}

/**
 * Extension → MIME map for the supported formats (Dropbox `list_folder` returns no
 * Content-Type). A tiny map (Rule 9 rung 4/5 — a `mime-types` dep is redundant); this is
 * the 2nd connector needing it (S3 is the 1st) — rule-of-three not yet triggered.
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
};

function mimeFromName(name: string): string | undefined {
  return EXT_TO_MIME[extname(name).toLowerCase()];
}

async function* fromArray<T>(items: readonly T[]): AsyncIterable<T> {
  await Promise.resolve(); // satisfy require-await; keeps the AsyncIterable contract
  for (const item of items) yield item;
}

function toSourceRef(f: DropboxFile): SourceRef | undefined {
  const mimeType = mimeFromName(f.name);
  if (mimeType === undefined) return undefined; // unsupported type — skip
  return {
    externalId: f.path,
    name: basename(f.name),
    mimeType,
    ...(f.modifiedTime !== undefined ? { modifiedTime: f.modifiedTime } : {}),
    removed: false,
  };
}

export function createDropboxConnector(client: DropboxClient): Connector {
  return {
    providerId: 'dropbox',

    async discover(cursor?: string): Promise<DiscoverResult> {
      if (cursor === undefined || cursor === '') {
        // First sync: enumerate all files + capture a baseline cursor for deltas.
        const [files, nextCursor] = await Promise.all([client.listFiles(), client.getLatestCursor()]);
        const sources = files.map(toSourceRef).filter((s): s is SourceRef => s !== undefined);
        return { sources: fromArray(sources), nextCursor };
      }
      // Incremental sync: only the deltas since the cursor.
      const { changes, newCursor } = await client.listChanges(cursor);
      const sources: SourceRef[] = [];
      for (const c of changes) {
        if (c.removed || c.file === undefined) {
          sources.push({ externalId: c.path, name: '', mimeType: '', removed: true });
          continue;
        }
        const ref = toSourceRef(c.file);
        if (ref !== undefined) sources.push(ref);
      }
      return { sources: fromArray(sources), nextCursor: newCursor };
    },

    async fetch(ref: SourceRef): Promise<SourceContent> {
      // A single vanished/undecodable file must not poison the whole sweep — map to a
      // per-source skip so the cursor still advances (mirrors the S3 connector).
      try {
        const buf = await client.download(ref.externalId);
        const text = await fileToText(buf, ref.mimeType, ref.name);
        return { text, mimeType: ref.mimeType };
      } catch (err) {
        if (err instanceof FileParseError) {
          throw new SourceUnavailableError(ref.externalId, err);
        }
        throw err;
      }
    },
  };
}
