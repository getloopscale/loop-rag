/**
 * M14 — the raw-REST Microsoft Graph client (SharePoint + OneDrive).
 *
 * MS Graph is a plain REST API; a thin `fetch` wrapper is used (blueprint ADR-1 /
 * Rule 9 — the Kiota Graph SDK + MSAL are heavier than the ~4 endpoints M14
 * calls). Every call carries `Bearer` auth. A 429/503 maps to a typed
 * `Microsoft365ApiError` carrying the `Retry-After` backoff (Unbreakable Rule 8);
 * a 410 on delta signals a resync (the caller drops the stale token).
 *
 * @see .claude/knowledge-base/discoveries/blueprints/microsoft365-connector-blueprint.md § 2
 */
const GRAPH = 'https://graph.microsoft.com/v1.0';
/** The only host the Bearer token may be sent to (SSRF / token-exfil guard). */
const GRAPH_HOST = 'graph.microsoft.com';
/** Fallback backoff (seconds) when Retry-After is absent or an HTTP-date (EC-4). */
const DEFAULT_RETRY_AFTER_S = 10;
/** Upper bound on an honored Retry-After (seconds) — a hostile/huge value never hangs the worker. */
const MAX_RETRY_AFTER_S = 300;

/** A Graph driveItem (the fields M14 consumes). */
export interface GraphDriveItem {
  readonly id: string;
  readonly name: string;
  readonly file?: { readonly mimeType?: string };
  readonly folder?: Record<string, unknown>;
  readonly deleted?: Record<string, unknown>;
  readonly size?: number;
  readonly lastModifiedDateTime?: string;
  readonly createdDateTime?: string;
  readonly webUrl?: string;
  readonly createdBy?: { readonly user?: { readonly displayName?: string } };
}

/** A drive to enumerate (OneDrive or a SharePoint document library). */
export interface DriveDescriptor {
  readonly id: string;
  readonly name: string;
}

/** One delta pass over a drive: the changed items + the next cursor (or a resync signal). */
export interface DeltaResult {
  readonly items: GraphDriveItem[];
  readonly deltaLink?: string;
  /** True when the stored token was too old (410 Gone) — re-enumerate from scratch. */
  readonly resync?: boolean;
}

/** Raised on a Graph API failure — typed, never a bare crash. `retryAfter` is seconds. */
export class Microsoft365ApiError extends Error {
  readonly status: number;
  readonly retryAfter: number;
  constructor(message: string, status: number, retryAfter = DEFAULT_RETRY_AFTER_S) {
    super(message);
    this.name = 'Microsoft365ApiError';
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/** Injected fetch for hermetic tests (defaults to the platform `fetch`). */
export type MicrosoftFetch = (
  url: string,
  init: { method: string; headers: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

/** Narrow port over the MS Graph REST API (the DIP boundary; DriveClient analogue). */
export interface Microsoft365Client {
  /** Enumerate the caller's OneDrive + each connected SharePoint site's document libraries. */
  listDrives(): Promise<DriveDescriptor[]>;
  /** One delta pass over a drive; `deltaLink` (a full URL) resumes an incremental sync. */
  delta(driveId: string, deltaLink?: string): Promise<DeltaResult>;
  /** Download an item's raw bytes. */
  downloadContent(driveId: string, itemId: string): Promise<Buffer>;
}

/** Parse a `Retry-After` header (seconds); an HTTP-date or absent value → default (EC-4); clamped to a ceiling. */
function parseRetryAfter(headers: { get(name: string): string | null }): number {
  const raw = headers.get('Retry-After');
  if (raw === null) return DEFAULT_RETRY_AFTER_S;
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n) || n <= 0) return DEFAULT_RETRY_AFTER_S;
  return Math.min(n, MAX_RETRY_AFTER_S); // never sleep longer than the ceiling (CWE-400 guard)
}

/**
 * SSRF / token-exfil guard: refuse to attach the Bearer token to any URL that is
 * not on the Graph host. `nextLink` / `deltaLink` come from the API response (and
 * a persisted cursor); an off-host URL must never receive the access token.
 */
function assertGraphHost(url: string): void {
  let host: string;
  try {
    host = new URL(url).host;
  } catch {
    throw new Microsoft365ApiError(`invalid Graph URL: ${url}`, 0);
  }
  if (host !== GRAPH_HOST) {
    throw new Microsoft365ApiError(`refusing to follow off-host Graph URL (host="${host}")`, 0);
  }
}

export function createMicrosoft365Client(accessToken: string, fetchImpl?: MicrosoftFetch): Microsoft365Client {
  const doFetch: MicrosoftFetch = fetchImpl ?? globalThis.fetch;
  const authHeaders = { Authorization: `Bearer ${accessToken}` };

  /** GET JSON; throw a typed error on 429/503 (with Retry-After) or any other non-ok. */
  async function getJson(url: string): Promise<Record<string, unknown>> {
    const res = await doFetch(url, { method: 'GET', headers: authHeaders });
    if (res.status === 429 || res.status === 503) {
      throw new Microsoft365ApiError(`Graph throttled (${res.status})`, res.status, parseRetryAfter(res.headers));
    }
    if (!res.ok) {
      throw new Microsoft365ApiError(`Graph API error (${res.status})`, res.status);
    }
    return (await res.json()) as Record<string, unknown>;
  }

  return {
    async listDrives(): Promise<DriveDescriptor[]> {
      const drives: DriveDescriptor[] = [];
      // OneDrive (the caller's default drive).
      try {
        const me = await getJson(`${GRAPH}/me/drive`);
        if (typeof me['id'] === 'string') drives.push({ id: me['id'], name: (me['name'] as string) ?? 'OneDrive' });
      } catch (err) {
        // A user with no OneDrive (403/404) is not fatal — continue to SharePoint.
        if (!(err instanceof Microsoft365ApiError) || (err.status !== 403 && err.status !== 404)) throw err;
      }
      // SharePoint sites → each site's document-library drives (ADR-5).
      const sites = (await getJson(`${GRAPH}/sites?search=*`))['value'];
      if (Array.isArray(sites)) {
        for (const s of sites) {
          const siteId = (s as { id?: string }).id;
          if (typeof siteId !== 'string') continue;
          try {
            const siteDrives = (await getJson(`${GRAPH}/sites/${encodeURIComponent(siteId)}/drives`))['value'];
            if (Array.isArray(siteDrives)) {
              for (const d of siteDrives) {
                const dd = d as { id?: string; name?: string };
                if (typeof dd.id === 'string') drives.push({ id: dd.id, name: dd.name ?? 'Documents' });
              }
            }
          } catch (err) {
            // A drive-permission loss on one site (403) skips that site, not the whole sync.
            if (!(err instanceof Microsoft365ApiError) || err.status !== 403) throw err;
          }
        }
      }
      return drives;
    },

    async delta(driveId: string, deltaLink?: string): Promise<DeltaResult> {
      let url = deltaLink ?? `${GRAPH}/drives/${encodeURIComponent(driveId)}/root/delta`;
      // A stored deltaLink is server-controlled + persisted — verify its host before
      // sending the Bearer token to it (SSRF / token-exfil guard).
      if (deltaLink !== undefined) assertGraphHost(deltaLink);
      const items: GraphDriveItem[] = [];
      // Follow @odata.nextLink to completion; the final page carries @odata.deltaLink.
      for (;;) {
        const res = await doFetch(url, { method: 'GET', headers: authHeaders });
        if (res.status === 429 || res.status === 503) {
          throw new Microsoft365ApiError(`Graph throttled (${res.status})`, res.status, parseRetryAfter(res.headers));
        }
        if (res.status === 410) {
          // Stored delta token too old → the caller re-enumerates from scratch.
          return { items: [], resync: true };
        }
        if (!res.ok) throw new Microsoft365ApiError(`Graph delta error (${res.status})`, res.status);
        const data = (await res.json()) as {
          value?: GraphDriveItem[];
          '@odata.nextLink'?: string;
          '@odata.deltaLink'?: string;
        };
        if (Array.isArray(data.value)) items.push(...data.value);
        const next = data['@odata.nextLink'];
        if (typeof next === 'string' && next !== '') {
          assertGraphHost(next); // never follow an off-host paging URL with the Bearer token
          url = next;
          continue;
        }
        return { items, ...(typeof data['@odata.deltaLink'] === 'string' ? { deltaLink: data['@odata.deltaLink'] } : {}) };
      }
    },

    async downloadContent(driveId: string, itemId: string): Promise<Buffer> {
      const url = `${GRAPH}/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}/content`;
      const res = await doFetch(url, { method: 'GET', headers: authHeaders });
      if (res.status === 429 || res.status === 503) {
        throw new Microsoft365ApiError(`Graph throttled (${res.status})`, res.status, parseRetryAfter(res.headers));
      }
      if (!res.ok) throw new Microsoft365ApiError(`Graph content error (${res.status})`, res.status);
      return Buffer.from(await res.arrayBuffer());
    },
  };
}
