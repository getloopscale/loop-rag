/** API keys resource (`/v1/api_keys*`) — plan r4-sdk-typescript T2.2. */
import type { CursorPage } from '../pagination.js';
import { APIResource } from '../resource.js';
import type { ApiKey, CreateApiKeyParams, CreatedApiKey, ListQuery } from '../types.js';

export class ApiKeys extends APIResource {
  /** Create a key. The plaintext secret is returned exactly once. */
  create(params: CreateApiKeyParams): Promise<CreatedApiKey> {
    return this.client.post<CreatedApiKey>('/v1/api_keys', { body: params });
  }
  list(query?: ListQuery): Promise<CursorPage<ApiKey>> {
    return this.client.getPage<ApiKey>('/v1/api_keys', query);
  }
  del(id: string): Promise<void> {
    return this.client.delete<void>(`/v1/api_keys/${id}`);
  }
}
