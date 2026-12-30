/**
 * The Google Drive connector: the whole Drive in the first run, and only the changes after it. It reads
 * what the user of the connection has in My Drive and what was shared with them. The calls are behind
 * `DriveClient`.
 */
import type { Connector, DiscoverResult, SourceContent, SourceRef } from 'looprag-core/connectors';

import { FileParseError } from '../ingest/file-to-text.js';

import { extractConnectorSource } from './_connector-extract.js';
import { SourceUnavailableError } from './connector-sync.js';
import { mimeFromName } from './mime-from-name.js';

/** A Drive file as returned by the API. */
export interface DriveFile {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly modifiedTime?: string;
  /** In bytes. A file of Google itself has none. */
  readonly size?: number;
  readonly trashed?: boolean;
}

/** A Drive change as returned by `changes.list` (a file mutated or removed). */
export interface DriveChange {
  readonly fileId: string;
  readonly removed: boolean;
  readonly file?: DriveFile;
}

/** Narrow port over the googleapis Drive client (the DIP boundary). */
export interface DriveClient {
  /** Every file, with those in the trash. */
  listFiles(): Promise<DriveFile[]>;
  getStartPageToken(): Promise<string>;
  /** Every change since the token. */
  listChanges(pageToken: string): Promise<{ changes: DriveChange[]; newStartPageToken: string }>;
  download(fileId: string): Promise<Buffer>;
  /** A file of Google itself, in another format. */
  export(fileId: string, mimeType: string): Promise<Buffer>;
}

/** Raised on a Drive API failure (429/5xx) — typed, never a bare crash. */
export class DriveApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
  }
}

export class DriveFileTooLargeError extends Error {
  override readonly name = 'DriveFileTooLargeError';
}

const MAX_BYTES = 50 * 1024 * 1024;
/**
 * A cursor without it is from when a run read one page of the Drive, and a PDF as if it were text. That
 * connection lists the whole Drive once more.
 */
const CURSOR = 'v2:';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** Only Google opens its own files, so they are read in another format. */
const EXPORT_AS: Readonly<Record<string, string>> = {
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.presentation': 'text/plain',
  'application/vnd.google-apps.spreadsheet': XLSX,
};
const READ_AS_IS = new Set([
  'text/plain',
  'text/markdown',
  'text/html',
  'text/csv',
  'application/pdf',
  XLSX,
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

/** The kind a file is read as. Undefined for what has no text to read, such as a folder or a video. */
function readableAs({ mimeType, name }: Pick<DriveFile, 'mimeType' | 'name'>): string | undefined {
  if (mimeType in EXPORT_AS) return EXPORT_AS[mimeType];
  if (READ_AS_IS.has(mimeType)) return mimeType;
  if (mimeType.startsWith('application/vnd.google-apps.')) return undefined;
  return mimeFromName(name) ?? (mimeType.startsWith('text/') || mimeType === 'application/json' ? 'text/plain' : undefined);
}

async function* fromArray<T>(items: readonly T[]): AsyncIterable<T> {
  await Promise.resolve(); // satisfy require-await; keeps the AsyncIterable contract
  for (const item of items) yield item;
}

const gone = (externalId: string): SourceRef => ({ externalId, name: '', mimeType: '', removed: true });

function toSource(file: DriveFile): SourceRef[] {
  if (file.trashed === true) return [gone(file.id)];
  if (readableAs(file) === undefined) return [];
  const { id: externalId, name, mimeType, modifiedTime, size = 0 } = file;
  return [
    {
      externalId,
      name,
      mimeType,
      // A new name does not always change the time.
      ...(modifiedTime === undefined ? {} : { modifiedTime, version: `${modifiedTime}:${name}` }),
      ...(size > MAX_BYTES ? { error: new DriveFileTooLargeError(`${size} bytes, over the limit of ${MAX_BYTES}`) } : {}),
      removed: false,
    },
  ];
}

export function createGoogleDriveConnector(client: DriveClient): Connector {
  return {
    providerId: 'google-drive',
    reportsRemovals: true,

    async discover(cursor?: string): Promise<DiscoverResult> {
      if (cursor?.startsWith(CURSOR) !== true) {
        // The token comes first, so a change made during the listing is in the next run.
        const token = await client.getStartPageToken();
        const files = await client.listFiles();
        return { sources: fromArray(files.flatMap(toSource)), nextCursor: CURSOR + token, isComplete: () => true };
      }
      const { changes, newStartPageToken } = await client.listChanges(cursor.slice(CURSOR.length));
      const sources = changes.flatMap(({ fileId, removed, file }) =>
        removed || file === undefined ? [gone(fileId)] : toSource(file),
      );
      return { sources: fromArray(sources), nextCursor: CURSOR + newStartPageToken };
    },

    async fetch(ref: SourceRef): Promise<SourceContent> {
      const kind = readableAs(ref);
      if (kind === undefined) throw new SourceUnavailableError(ref.externalId);
      const bytes = await (ref.mimeType in EXPORT_AS ? client.export(ref.externalId, kind) : client.download(ref.externalId));
      try {
        return { ...(await extractConnectorSource(bytes, kind, ref.name)), mimeType: ref.mimeType };
      } catch (err) {
        if (err instanceof FileParseError) throw new SourceUnavailableError(ref.externalId, err);
        throw err;
      }
    },
  };
}
