/**
 * ROADMAP-v4 M0 (T1.2) — the Dropbox raw-fetch client (the concrete `DropboxClient`).
 *
 * Calls the Dropbox REST API v2 directly via stdlib `fetch` (ADR-1 — no official SDK;
 * the used surface is ~4 endpoints). `fetch` is injectable so the HTTP/parse/error
 * paths are unit-tested deterministically without a live Dropbox (docling-client
 * precedent). A non-2xx response maps to a typed `DropboxApiError` (never a bare crash).
 */
import type { DropboxChange, DropboxClient, DropboxFile } from './dropbox-connector.js';

const API_BASE = 'https://api.dropboxapi.com';
const CONTENT_BASE = 'https://content.dropboxapi.com';

/** Raised on a Dropbox API failure (429/5xx/4xx) — typed, carries the HTTP status. */
export class DropboxApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'DropboxApiError';
    this.status = status;
  }
}

export interface DropboxClientDeps {
  readonly accessToken: string;
  /** Injectable fetch (default: global `fetch`) — lets the client be unit-tested hermetically. */
  readonly fetchImpl?: typeof fetch;
  /** Root path to enumerate ('' = the whole Dropbox). */
  readonly rootPath?: string;
}

/** One `list_folder`/`continue` page as returned by the API. */
interface ListFolderEntry {
  readonly '.tag': 'file' | 'folder' | 'deleted';
  readonly path_lower?: string;
  readonly name?: string;
  readonly server_modified?: string;
}
interface ListFolderPage {
  readonly entries: readonly ListFolderEntry[];
  readonly cursor: string;
  readonly has_more: boolean;
}

function toFile(e: ListFolderEntry): DropboxFile {
  return {
    path: e.path_lower ?? '',
    name: e.name ?? '',
    ...(e.server_modified !== undefined ? { modifiedTime: e.server_modified } : {}),
  };
}

export function createDropboxClient(deps: DropboxClientDeps): DropboxClient {
  const doFetch = deps.fetchImpl ?? fetch;
  const root = deps.rootPath ?? '';
  const authHeaders = { Authorization: `Bearer ${deps.accessToken}`, 'Content-Type': 'application/json' };

  async function rpc<T>(path: string, body: unknown): Promise<T> {
    const res = await doFetch(`${API_BASE}${path}`, { method: 'POST', headers: authHeaders, body: JSON.stringify(body) });
    if (!res.ok) throw new DropboxApiError(`dropbox ${path} failed: ${res.status}`, res.status);
    return (await res.json()) as T;
  }

  /** Drain a list_folder cursor: first page + `/continue` while `has_more`. */
  async function drain(first: ListFolderPage): Promise<{ entries: ListFolderEntry[]; cursor: string }> {
    const entries: ListFolderEntry[] = [...first.entries];
    let cursor = first.cursor;
    let hasMore = first.has_more;
    while (hasMore) {
      const page = await rpc<ListFolderPage>('/2/files/list_folder/continue', { cursor });
      entries.push(...page.entries);
      cursor = page.cursor;
      hasMore = page.has_more;
    }
    return { entries, cursor };
  }

  return {
    async listFiles(): Promise<DropboxFile[]> {
      const first = await rpc<ListFolderPage>('/2/files/list_folder', { path: root, recursive: true });
      const { entries } = await drain(first);
      return entries.filter((e) => e['.tag'] === 'file').map(toFile);
    },

    async getLatestCursor(): Promise<string> {
      const res = await rpc<{ cursor: string }>('/2/files/list_folder/get_latest_cursor', { path: root, recursive: true });
      return res.cursor;
    },

    async listChanges(cursor: string): Promise<{ changes: DropboxChange[]; newCursor: string }> {
      const first = await rpc<ListFolderPage>('/2/files/list_folder/continue', { cursor });
      const { entries, cursor: newCursor } = await drain(first);
      const changes: DropboxChange[] = entries.map((e) =>
        e['.tag'] === 'deleted'
          ? { path: e.path_lower ?? '', removed: true }
          : { path: e.path_lower ?? '', removed: false, file: toFile(e) },
      );
      return { changes, newCursor };
    },

    async download(path: string): Promise<Buffer> {
      const res = await doFetch(`${CONTENT_BASE}/2/files/download`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${deps.accessToken}`, 'Dropbox-API-Arg': JSON.stringify({ path }) },
      });
      if (!res.ok) throw new DropboxApiError(`dropbox download failed: ${res.status}`, res.status);
      return Buffer.from(await res.arrayBuffer());
    },
  };
}
