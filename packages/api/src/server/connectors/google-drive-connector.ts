/**
 * The Google Drive connector: the whole Drive in the first run, and only the changes after it. It reads
 * what the user of the connection has in My Drive and what was shared with them. The calls are behind
 * `DriveClient`.
 */
import type { Connector, DiscoverResult, ItemReaders, SourceContent, SourceOrigin, SourceRef } from 'looprag-core/connectors';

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
  readonly origin?: SourceOrigin;
  /** In bytes. A file of Google itself has none. */
  readonly size?: number;
  readonly trashed?: boolean;
  /** Only there when the user of the connection can share the file. */
  readonly permissions?: readonly DrivePermission[];
}

export interface DrivePermission {
  readonly type: string;
  readonly emailAddress?: string;
  readonly domain?: string;
  /** Whether a search finds it, for `domain` and `anyone`. Without it, only who has the link gets there. */
  readonly allowFileDiscovery?: boolean;
  readonly expirationTime?: string;
  readonly deleted?: boolean;
  /** Set when it gives only a part, such as the published version. */
  readonly view?: string;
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
  /** The address of the user of the connection. */
  accountEmail(): Promise<string>;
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
const CURSOR = /^v(?:2|3:(\d*)):(.+)$/;
/**
 * `files.list` showed a file two minutes after somebody shared it, and `changes.list` after seconds. A file
 * shared just before the first run is then in neither, so the Drive is listed once more after this time.
 */
const LIST_AGAIN_AFTER_MS = 30 * 60 * 1000;
/** Where the changes go on from, and when the Drive was first listed while it has to be listed again. */
const cursorOf = (token: string, listedAt: number | '') => `v3:${listedAt}:${token}`;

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
  const { id: externalId, name, mimeType, modifiedTime, origin, size = 0 } = file;
  return [
    {
      externalId,
      name,
      mimeType,
      ...(origin === undefined ? {} : { origin }),
      // A new name does not always change the time.
      ...(modifiedTime === undefined ? {} : { modifiedTime, version: `${modifiedTime}:${name}` }),
      ...(size > MAX_BYTES ? { error: new DriveFileTooLargeError(`${size} bytes, over the limit of ${MAX_BYTES}`) } : {}),
      removed: false,
    },
  ];
}

/**
 * Who reads a file. The user of the connection does, or Drive would not list it. A group is unknown, because
 * Drive does not say who is in one, and so is a file whose sharing Drive does not show. A file open to
 * whoever has the link is not in the search of Drive, and is not in this one either.
 */
function readersOfFile({ permissions }: DriveFile, account: string, now: number): ItemReaders {
  const readers = new Set([`user:${account.toLowerCase()}`]);
  let hasGroup = false;
  for (const { type, emailAddress, domain, allowFileDiscovery, expirationTime, deleted, view } of permissions ?? []) {
    if (deleted === true || view !== undefined || (expirationTime !== undefined && Date.parse(expirationTime) <= now)) continue;
    if (type === 'group') hasGroup = true;
    else if (type === 'user' && emailAddress !== undefined) readers.add(`user:${emailAddress.toLowerCase()}`);
    else if (type === 'domain' && domain !== undefined && allowFileDiscovery === true) readers.add(`domain:${domain.toLowerCase()}`);
    else if (type === 'anyone' && allowFileDiscovery === true) readers.add('anyone');
  }
  const unknown = permissions === undefined ? 'not_shown' : hasGroup ? 'groups' : undefined;
  return { readers: [...readers].sort(), ...(unknown === undefined ? {} : { unknown }) };
}

export function createGoogleDriveConnector(client: DriveClient): Connector {
  return {
    providerId: 'google-drive',
    reportsRemovals: true,

    async discover(cursor?: string): Promise<DiscoverResult> {
      const [, listedAt, from] = CURSOR.exec(cursor ?? '') ?? [];
      if (from === undefined) {
        // The token comes first, so a change made during the listing is in the next run.
        const token = await client.getStartPageToken();
        const start = Date.now();
        const files = await client.listFiles();
        return { sources: fromArray(files.flatMap(toSource)), nextCursor: cursorOf(token, start), isComplete: () => true };
      }
      const { changes, newStartPageToken } = await client.listChanges(from);
      const sources = changes.flatMap(({ fileId, removed, file }) =>
        removed || file === undefined ? [gone(fileId)] : toSource(file),
      );
      // A cursor of `v2` has no time: that connection was listed once, and may miss a file.
      const listAgain = listedAt !== '' && Date.now() - Number(listedAt ?? 0) >= LIST_AGAIN_AFTER_MS;
      if (listAgain) {
        const changed = new Set(changes.map(({ fileId }) => fileId));
        sources.push(...(await client.listFiles()).filter(({ id }) => !changed.has(id)).flatMap(toSource));
      }
      // Not a complete listing: a file that a late list does not show is not gone.
      return { sources: fromArray(sources), nextCursor: cursorOf(newStartPageToken, listAgain || listedAt === '' ? '' : Number(listedAt)) };
    },

    // The whole list in every run: Drive does not say that a new sharing is in its feed of changes.
    async listReaders() {
      const [account, files] = await Promise.all([client.accountEmail(), client.listFiles()]);
      const now = Date.now();
      return new Map(files.filter((file) => file.trashed !== true).map((file) => [file.id, readersOfFile(file, account, now)]));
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
