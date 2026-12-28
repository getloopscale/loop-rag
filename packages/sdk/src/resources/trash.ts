/** Trash resource (`/v1/trash*`): what was deleted in the last 30 days. */
import { APIResource } from '../resource.js';
import type { TrashedItem, TrashList, TrashQuery } from '../types.js';

export class Trash extends APIResource {
  /** The deleted pages and collections, the last first. Pass `offset` for more while `has_more` is true. */
  list(query?: TrashQuery): Promise<TrashList> {
    return this.client.get<TrashList>('/v1/trash', query ? { query } : {});
  }
  /** Bring an item back. The documents of a collection come back with it. */
  restore(id: string): Promise<TrashedItem> {
    return this.client.post<TrashedItem>(`/v1/trash/${id}/restore`);
  }
  /** Remove an item for good. */
  del(id: string): Promise<void> {
    return this.client.delete<void>(`/v1/trash/${id}`);
  }
}
