/**
 * M12 connector-foundation (T3.1) — the Google Drive connector.
 *
 * Implements the domain `Connector` port. The concrete `googleapis` calls sit
 * behind the `DriveClient` port (DIP) so the cursor/changes logic here is
 * hermetic-testable with a fake. Incremental sync mirrors Nango's cursor model
 * (`references/nango/.../sync.service.ts:125`): first sync = full `files.list`
 * + a `startPageToken`; later syncs = `changes.list(pageToken)` (deltas only).
 *
 * @see .claude/knowledge-base/discoveries/blueprints/connector-foundation-blueprint.md Q4
 */
import type {
  Connector,
  DiscoverResult,
  SourceContent,
  SourceRef,
} from 'looprag-core/connectors';

/** A Drive file as returned by the API. */
export interface DriveFile {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly modifiedTime?: string;
}

/** A Drive change as returned by `changes.list` (a file mutated or removed). */
export interface DriveChange {
  readonly fileId: string;
  readonly removed: boolean;
  readonly file?: DriveFile;
}

/** Narrow port over the googleapis Drive client (the DIP boundary). */
export interface DriveClient {
  listFiles(): Promise<DriveFile[]>;
  getStartPageToken(): Promise<string>;
  listChanges(pageToken: string): Promise<{ changes: DriveChange[]; newStartPageToken: string }>;
  exportText(fileId: string, mimeType: string): Promise<string>;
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

async function* fromArray<T>(items: readonly T[]): AsyncIterable<T> {
  await Promise.resolve(); // satisfy require-await; keeps the AsyncIterable contract
  for (const item of items) yield item;
}

export function createGoogleDriveConnector(client: DriveClient): Connector {
  return {
    providerId: 'google-drive',
    reportsRemovals: true,

    async discover(cursor?: string): Promise<DiscoverResult> {
      if (cursor === undefined || cursor === '') {
        // First sync: enumerate all files, capture a start page token for deltas.
        const [files, nextCursor] = await Promise.all([
          client.listFiles(),
          client.getStartPageToken(),
        ]);
        const sources: SourceRef[] = files.map((f) => toSourceRef(f, false));
        return { sources: fromArray(sources), nextCursor };
      }
      // Incremental sync: only the deltas since the cursor.
      const { changes, newStartPageToken } = await client.listChanges(cursor);
      const sources: SourceRef[] = changes.map((c) =>
        c.removed || c.file === undefined
          ? { externalId: c.fileId, name: '', mimeType: '', removed: true }
          : toSourceRef(c.file, false),
      );
      return { sources: fromArray(sources), nextCursor: newStartPageToken };
    },

    async fetch(ref: SourceRef): Promise<SourceContent> {
      const text = await client.exportText(ref.externalId, ref.mimeType);
      return { text, mimeType: ref.mimeType };
    },
  };
}

function toSourceRef(f: DriveFile, removed: boolean): SourceRef {
  return {
    externalId: f.id,
    name: f.name,
    mimeType: f.mimeType,
    ...(f.modifiedTime !== undefined ? { modifiedTime: f.modifiedTime } : {}),
    removed,
  };
}
