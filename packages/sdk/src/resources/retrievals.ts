/** Retrievals resource (`POST /v1/retrievals`) — plan r4-sdk-typescript T2.2. */
import { APIResource } from '../resource.js';
import type { RetrievalParams, RetrievalResponse } from '../types.js';

export class Retrievals extends APIResource {
  /** Run a retrieval (vector/keyword/hybrid + optional rerank). Returns
   * `{ trace_id, results }`. Not retried (non-idempotent). */
  create(params: RetrievalParams): Promise<RetrievalResponse> {
    return this.client.post<RetrievalResponse>('/v1/retrievals', { body: params });
  }
}
