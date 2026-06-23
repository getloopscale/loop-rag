/** Elements resource (`/v1/elements*`, `/v1/documents/{id}/elements`) — T2.2. */
import type { Element } from '@usetheo/rag/contract/element';

import type { CursorPage } from '../pagination.js';
import { APIResource } from '../resource.js';
import type { ListQuery } from '../types.js';


export class Elements extends APIResource {
  listByDocument(documentId: string, query?: ListQuery): Promise<CursorPage<Element>> {
    return this.client.getPage<Element>(`/v1/documents/${documentId}/elements`, query);
  }
  retrieve(id: string): Promise<Element> {
    return this.client.get<Element>(`/v1/elements/${id}`);
  }
}
