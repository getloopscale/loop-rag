/** Wiki resource (`/v1/wiki/pages/{id}/*`): the history of a page. */
import type { Document } from 'looprag-contract/document';

import { APIResource } from '../resource.js';
import type { PageBacklinks, PageDiff, PageVersion, PageVersionList, PageVersionsQuery } from '../types.js';

export class Wiki extends APIResource {
  /** The versions of a page, the newest first. Pass `next_before` as `before` to get the older ones. */
  versions(id: string, query?: PageVersionsQuery): Promise<PageVersionList> {
    return this.client.get<PageVersionList>(`/v1/wiki/pages/${id}/versions`, query ? { query } : {});
  }
  version(id: string, version: number): Promise<PageVersion> {
    return this.client.get<PageVersion>(`/v1/wiki/pages/${id}/versions/${version}`);
  }
  /** The lines that changed between two versions. Without `to`, up to the page as it is now. */
  diff(id: string, from: number, to?: number): Promise<PageDiff> {
    return this.client.get<PageDiff>(`/v1/wiki/pages/${id}/diff`, { query: { from, to } });
  }
  /** The pages that link to this one, with the sentence of each link, and those that name it without a link. */
  backlinks(id: string): Promise<PageBacklinks> {
    return this.client.get<PageBacklinks>(`/v1/wiki/pages/${id}/backlinks`);
  }
  /** Give the page the text of an earlier version, as a new version. Async (202). */
  restore(id: string, version: number): Promise<Document> {
    return this.client.post<Document>(`/v1/wiki/pages/${id}/restore`, { body: { version } });
  }
}
