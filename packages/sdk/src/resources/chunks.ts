/** Chunks resource (`/v1/chunks*`, `/v1/documents/{id}/chunks`) — T2.2. */
import type { Chunk } from '@usetheo/rag/contract/chunk';

import type { CursorPage } from '../pagination.js';
import { APIResource } from '../resource.js';
import type { ListQuery } from '../types.js';


export class Chunks extends APIResource {
  listByDocument(documentId: string, query?: ListQuery): Promise<CursorPage<Chunk>> {
    return this.client.getPage<Chunk>(`/v1/documents/${documentId}/chunks`, query);
  }
  retrieve(id: string): Promise<Chunk> {
    return this.client.get<Chunk>(`/v1/chunks/${id}`);
  }
}
