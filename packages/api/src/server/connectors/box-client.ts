/**
 * ROADMAP-v4 M4 (T1.2) — the Box raw-fetch client (the concrete `BoxClient`).
 *
 * Calls the Box REST API v2.0 via stdlib `fetch` (ADR-2 — no `box-node-sdk`). Box has no
 * single recursive listing, so `listFiles` walks `/2.0/folders/{id}/items` from the root
 * (id `0`), paginating by offset and recursing into subfolders. `fetch` is injectable so
 * the walk + download are unit-tested without a live Box (Dropbox precedent). A non-2xx
 * maps to a typed `BoxApiError` (Rule 8).
 */
import type { SourceOrigin } from 'looprag-core/connectors';

import { BoxApiError, type BoxClient, type BoxFile } from './box-connector.js';

const API_BASE = 'https://api.box.com/2.0';
const DEFAULT_PAGE_LIMIT = 1000;

interface FolderItem {
  readonly type?: string;
  readonly id?: string;
  readonly name?: string;
  readonly sha1?: string;
  readonly created_at?: string;
  readonly modified_at?: string;
  readonly created_by?: { readonly name?: string };
  readonly path_collection?: { readonly entries?: readonly { readonly name?: string }[] };
}
interface FolderItemsPage {
  readonly entries?: readonly FolderItem[];
  readonly total_count?: number;
}

export interface BoxClientDeps {
  readonly accessToken: string;
  readonly fetchImpl?: typeof fetch;
  /** Folder-items page size (default 1000) — injectable so pagination is unit-testable. */
  readonly pageLimit?: number;
}

const originOf = (file: FolderItem, id: string): SourceOrigin => ({
  url: `https://app.box.com/file/${id}`,
  path: file.path_collection?.entries?.map(({ name }) => name).join('/'),
  author: file.created_by?.name,
  createdAt: file.created_at,
  modifiedAt: file.modified_at,
});

export function createBoxClient(deps: BoxClientDeps): BoxClient {
  const doFetch = deps.fetchImpl ?? fetch;
  const pageLimit = deps.pageLimit ?? DEFAULT_PAGE_LIMIT;
  const authHeader = { Authorization: `Bearer ${deps.accessToken}` };

  async function itemsPage(folderId: string, offset: number): Promise<FolderItemsPage> {
    const url = `${API_BASE}/folders/${folderId}/items?fields=id,name,type,sha1,created_at,modified_at,created_by,path_collection&limit=${pageLimit}&offset=${offset}`;
    const res = await doFetch(url, { headers: authHeader });
    if (!res.ok) throw new BoxApiError(`box folder ${folderId} items failed: ${res.status}`, res.status);
    return (await res.json()) as FolderItemsPage;
  }

  return {
    /**
     * Collect every file in the account via an ITERATIVE breadth-first walk (a queue of
     * folder ids — no recursion, so an arbitrarily deep tree cannot exhaust the call stack;
     * review FINDING 5). Each folder is paginated by offset: Box returns FULL pages until the
     * last, so a page with `entries.length < pageLimit` is the final page (review FINDING 1 —
     * the canonical fetch-while-full-page loop; `total_count` is not relied upon).
     */
    async listFiles(): Promise<BoxFile[]> {
      const files: BoxFile[] = [];
      const queue: string[] = ['0']; // '0' is the Box root folder
      while (queue.length > 0) {
        const folderId = queue.shift() as string;
        let offset = 0;
        for (;;) {
          const page = await itemsPage(folderId, offset);
          const { entries } = page;
          if (entries === undefined) throw new BoxApiError(`box folder ${folderId} came without its items`, 0);
          for (const e of entries) {
            if (e.type === 'file' && e.id != null && e.name != null) files.push({ id: e.id, name: e.name, ...(e.sha1 == null ? {} : { sha1: e.sha1 }), origin: originOf(e, e.id) });
            else if (e.type === 'folder' && e.id != null) queue.push(e.id);
          }
          offset += entries.length;
          // A short page is the last one, unless Box says that there is more.
            if (entries.length === 0 || (entries.length < pageLimit && offset >= (page.total_count ?? 0))) break;
        }
      }
      return files;
    },

    async download(id: string): Promise<Buffer> {
      // Box responds 302 to a pre-signed download URL (dl.boxcloud.com); stdlib fetch follows
      // the redirect. The signed URL is self-authenticating, so fetch dropping the Authorization
      // header on the cross-origin hop is expected + fine (review FINDING 4).
      const res = await doFetch(`${API_BASE}/files/${id}/content`, { headers: authHeader });
      if (!res.ok) throw new BoxApiError(`box download ${id} failed: ${res.status}`, res.status);
      return Buffer.from(await res.arrayBuffer());
    },
  };
}
