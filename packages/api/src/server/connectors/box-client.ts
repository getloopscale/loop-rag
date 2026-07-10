/**
 * ROADMAP-v4 M4 (T1.2) — the Box raw-fetch client (the concrete `BoxClient`).
 *
 * Calls the Box REST API v2.0 via stdlib `fetch` (ADR-2 — no `box-node-sdk`). Box has no
 * single recursive listing, so `listFiles` walks `/2.0/folders/{id}/items` from the root
 * (id `0`), paginating by offset and recursing into subfolders. `fetch` is injectable so
 * the walk + download are unit-tested without a live Box (Dropbox precedent). A non-2xx
 * maps to a typed `BoxApiError` (Rule 8).
 */
import { BoxApiError, type BoxClient, type BoxFile } from './box-connector.js';

const API_BASE = 'https://api.box.com/2.0';
const PAGE_LIMIT = 1000;

interface FolderItem {
  readonly type?: string;
  readonly id?: string;
  readonly name?: string;
}
interface FolderItemsPage {
  readonly entries?: readonly FolderItem[];
  readonly total_count?: number;
}

export interface BoxClientDeps {
  readonly accessToken: string;
  readonly fetchImpl?: typeof fetch;
}

export function createBoxClient(deps: BoxClientDeps): BoxClient {
  const doFetch = deps.fetchImpl ?? fetch;
  const authHeader = { Authorization: `Bearer ${deps.accessToken}` };

  async function itemsPage(folderId: string, offset: number): Promise<FolderItemsPage> {
    const url = `${API_BASE}/folders/${folderId}/items?fields=id,name,type&limit=${PAGE_LIMIT}&offset=${offset}`;
    const res = await doFetch(url, { headers: authHeader });
    if (!res.ok) throw new BoxApiError(`box folder ${folderId} items failed: ${res.status}`, res.status);
    return (await res.json()) as FolderItemsPage;
  }

  /** Recursively collect every file under `folderId` (paginating each folder by offset). */
  async function walk(folderId: string, acc: BoxFile[]): Promise<void> {
    let offset = 0;
    for (;;) {
      const page = await itemsPage(folderId, offset);
      const entries = page.entries ?? [];
      for (const e of entries) {
        if (e.type === 'file' && e.id != null && e.name != null) acc.push({ id: e.id, name: e.name });
        else if (e.type === 'folder' && e.id != null) await walk(e.id, acc);
      }
      offset += entries.length;
      if (entries.length < PAGE_LIMIT || offset >= (page.total_count ?? offset)) break;
    }
  }

  return {
    async listFiles(): Promise<BoxFile[]> {
      const files: BoxFile[] = [];
      await walk('0', files); // '0' is the Box root folder
      return files;
    },

    async download(id: string): Promise<Buffer> {
      const res = await doFetch(`${API_BASE}/files/${id}/content`, { headers: authHeader });
      if (!res.ok) throw new BoxApiError(`box download ${id} failed: ${res.status}`, res.status);
      return Buffer.from(await res.arrayBuffer());
    },
  };
}
