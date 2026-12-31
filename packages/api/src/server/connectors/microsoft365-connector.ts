/**
 * M14 connector (T3.1) — the Microsoft 365 connector (SharePoint + OneDrive).
 *
 * Implements the domain `Connector` port over the `Microsoft365Client` (DIP,
 * hermetic-testable). Incremental sync tracks MANY drives on a single cursor:
 * the cursor is a JSON `{driveId: deltaLink}` map (blueprint ADR-2). The
 * `SourceRef.externalId` is the composite `"{driveId}:{itemId}"` — `fetch`
 * splits it on the FIRST colon (the itemId may contain colons, EC-1). Folders
 * and unsupported MIME types are skipped (EC-2); a `deleted` facet → removed.
 * A throttle (429/503) is retried a bounded number of times honoring
 * `Retry-After`; a persistent throttle propagates the typed error.
 *
 * @see .claude/knowledge-base/discoveries/blueprints/microsoft365-connector-blueprint.md § 2
 */
import type {
  Connector,
  DiscoverResult,
  SourceContent,
  SourceRef,
} from 'looprag-core/connectors';

import { isSupportedMime } from '../ingest/file-to-text.js';

import { extractConnectorSource } from './_connector-extract.js';
import {
  Microsoft365ApiError,
  type DeltaResult,
  type GraphDriveItem,
  type Microsoft365Client,
} from './microsoft365-client.js';

/** Injected sleep + retry bound + warn hook (deterministic in tests). */
export interface Microsoft365ConnectorDeps {
  readonly sleep?: (ms: number) => Promise<void>;
  /** Max delta attempts per drive before a throttle propagates (default 4). */
  readonly maxRetries?: number;
  /** Called when a drive is skipped mid-sync (e.g. permission lost) so ops can see it. */
  readonly onWarn?: (message: string) => void;
}

/** A `{driveId: deltaLink}` cursor. Empty/unparseable/non-object → `{}` (first sync, EC-3). */
function parseCursor(cursor: string | undefined): Record<string, string> {
  if (cursor === undefined || cursor === '') return {};
  try {
    const parsed: unknown = JSON.parse(cursor);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

async function* fromArray<T>(items: readonly T[]): AsyncIterable<T> {
  await Promise.resolve(); // satisfy require-await; keeps the AsyncIterable contract
  for (const item of items) yield item;
}

/** Map a Graph driveItem to a SourceRef, or `null` when it must be skipped. */
function toSourceRef(driveId: string, item: GraphDriveItem): SourceRef | null {
  // The composite externalId "{driveId}:{itemId}" is split on the FIRST colon in
  // fetch() — so the driveId MUST NOT contain a colon (itemId may). Graph drive
  // IDs are colon-free in practice; fail loud if that invariant is ever violated.
  if (driveId.includes(':')) {
    throw new Error(`microsoft-365: driveId must not contain ':' (got "${driveId}")`);
  }
  const externalId = `${driveId}:${item.id}`;
  if (item.deleted !== undefined) {
    // A tombstone carries no usable content — emit a removal, empty name/mime.
    return { externalId, name: item.name ?? '', mimeType: '', removed: true };
  }
  const mime = item.file?.mimeType;
  // Skip folders (no `file` facet) and unsupported MIME types (EC-2).
  if (mime === undefined || !isSupportedMime(mime)) return null;
  return {
    externalId,
    name: item.name,
    mimeType: mime,
    origin: { url: item.webUrl, author: item.createdBy?.user?.displayName, createdAt: item.createdDateTime },
    ...(item.lastModifiedDateTime !== undefined ? { modifiedTime: item.lastModifiedDateTime } : {}),
    removed: false,
  };
}

export function createMicrosoft365Connector(
  client: Microsoft365Client,
  deps: Microsoft365ConnectorDeps = {},
): Connector {
  const sleep = deps.sleep ?? ((ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms)));
  const maxRetries = deps.maxRetries ?? 4;
  const warn = deps.onWarn ?? ((): void => undefined);

  /** One delta pass with a bounded Retry-After retry on 429/503. */
  async function deltaWithRetry(driveId: string, deltaLink?: string): Promise<DeltaResult> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await client.delta(driveId, deltaLink);
      } catch (err) {
        const throttled =
          err instanceof Microsoft365ApiError && (err.status === 429 || err.status === 503);
        // `instanceof` in the guard narrows `err` → no cast needed for `.retryAfter`.
        if (throttled && attempt < maxRetries) {
          await sleep(err.retryAfter * 1000);
          continue;
        }
        throw err;
      }
    }
  }

  return {
    providerId: 'microsoft-365',
    reportsRemovals: true,

    async discover(cursor?: string): Promise<DiscoverResult> {
      const cursorMap = parseCursor(cursor);
      const nextMap: Record<string, string> = { ...cursorMap };
      const sources: SourceRef[] = [];

      const drives = await client.listDrives();
      for (const drive of drives) {
        let result: DeltaResult;
        try {
          result = await deltaWithRetry(drive.id, cursorMap[drive.id]);
        } catch (err) {
          // A permission loss on ONE drive (403) skips that drive; the others
          // continue (its cursor is left untouched → retried next run). Any other
          // error fails the whole sync closed (cursor not advanced).
          if (err instanceof Microsoft365ApiError && err.status === 403) {
            warn(`microsoft-365: drive ${drive.id} skipped (403 forbidden — permission lost?)`);
            continue;
          }
          throw err;
        }
        if (result.resync) {
          // 410 Gone: the stored token is too old — drop it so next run re-enumerates fully.
          delete nextMap[drive.id];
          continue;
        }
        for (const item of result.items) {
          const ref = toSourceRef(drive.id, item);
          if (ref !== null) sources.push(ref);
        }
        if (result.deltaLink !== undefined) nextMap[drive.id] = result.deltaLink;
      }

      return { sources: fromArray(sources), nextCursor: JSON.stringify(nextMap) };
    },

    async fetch(ref: SourceRef): Promise<SourceContent> {
      // Split the composite id on the FIRST colon — the itemId may contain colons (EC-1).
      const idx = ref.externalId.indexOf(':');
      if (idx < 0) {
        throw new Error(`microsoft-365: malformed externalId "${ref.externalId}" (expected "{driveId}:{itemId}")`);
      }
      const driveId = ref.externalId.slice(0, idx);
      const itemId = ref.externalId.slice(idx + 1);
      const buf = await client.downloadContent(driveId, itemId);
      return await extractConnectorSource(buf, ref.mimeType, ref.name);
    },
  };
}
