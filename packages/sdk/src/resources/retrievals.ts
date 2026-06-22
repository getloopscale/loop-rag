/** Retrievals resource (`POST /v1/retrievals`) — plan r4-sdk-typescript T2.2. */
import { APIResource } from '../resource.js';
import type { RetrievalParams, RetrievalResult } from '../types.js';

export class Retrievals extends APIResource {
  /** Run a retrieval (vector/keyword/hybrid + optional rerank). Not retried (non-idempotent). */
  create(params: RetrievalParams): Promise<RetrievalResult> {
    return this.client.post<RetrievalResult>('/v1/retrievals', { body: params });
  }
}
