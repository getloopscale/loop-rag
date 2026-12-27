/** Collections resource (`/v1/collections*`) — plan r4-sdk-typescript T2.2. */
import type {
  Collection,
  CreateCollectionParams,
  UpdateCollectionParams,
} from 'looprag-contract/collection';

import type { CursorPage } from '../pagination.js';
import { APIResource } from '../resource.js';
import type { DeleteOptions, ListQuery } from '../types.js';


export class Collections extends APIResource {
  create(params: CreateCollectionParams): Promise<Collection> {
    return this.client.post<Collection>('/v1/collections', { body: params });
  }
  list(query?: ListQuery): Promise<CursorPage<Collection>> {
    return this.client.getPage<Collection>('/v1/collections', query);
  }
  retrieve(id: string): Promise<Collection> {
    return this.client.get<Collection>(`/v1/collections/${id}`);
  }
  update(id: string, params: UpdateCollectionParams): Promise<Collection> {
    return this.client.patch<Collection>(`/v1/collections/${id}`, { body: params });
  }
  /** The collection and its documents stay in the trash for 30 days. `permanent` removes it at once. */
  del(id: string, options?: DeleteOptions): Promise<void> {
    return this.client.delete<void>(`/v1/collections/${id}`, options ? { query: { permanent: options.permanent } } : {});
  }
}
