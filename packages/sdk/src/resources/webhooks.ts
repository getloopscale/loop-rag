/** Webhook endpoints + deliveries (`/v1/webhook_endpoints*`, `/v1/webhook_deliveries`) — T2.2. */
import type {
  CreateWebhookEndpointParams,
  UpdateWebhookEndpointParams,
  WebhookEndpoint,
} from '@usetheo/rag/contract/webhook';

import type { CursorPage } from '../pagination.js';
import { APIResource } from '../resource.js';
import type { ListQuery, WebhookDelivery } from '../types.js';


export class WebhookEndpoints extends APIResource {
  create(params: CreateWebhookEndpointParams): Promise<WebhookEndpoint> {
    return this.client.post<WebhookEndpoint>('/v1/webhook_endpoints', { body: params });
  }
  list(query?: ListQuery): Promise<CursorPage<WebhookEndpoint>> {
    return this.client.getPage<WebhookEndpoint>('/v1/webhook_endpoints', query);
  }
  retrieve(id: string): Promise<WebhookEndpoint> {
    return this.client.get<WebhookEndpoint>(`/v1/webhook_endpoints/${id}`);
  }
  update(id: string, params: UpdateWebhookEndpointParams): Promise<WebhookEndpoint> {
    return this.client.patch<WebhookEndpoint>(`/v1/webhook_endpoints/${id}`, { body: params });
  }
  del(id: string): Promise<void> {
    return this.client.delete<void>(`/v1/webhook_endpoints/${id}`);
  }
  /** Delivery audit log. `endpointId` filters by endpoint (rc.15). */
  listDeliveries(query?: ListQuery & { endpoint_id?: string }): Promise<CursorPage<WebhookDelivery>> {
    return this.client.getPage<WebhookDelivery>('/v1/webhook_deliveries', query);
  }
}
