/**
 * M21 T2.1 — Connectors resource (`/v1/connectors*`).
 *
 * One typed `connect(params)` over a provider-discriminated union (D2): the `provider`
 * discriminant selects the credential shape AND the URL path; the rest of the params is
 * the request body. The SDK is a credential CONDUIT — it forwards the credential and never
 * logs it (Rule 8). Mirrors the `webhooks.ts` resource shape.
 */
import type { Connection, ConnectParams } from '@usetheo/rag/contract/connector';

import type { CursorPage } from '../pagination.js';
import { APIResource } from '../resource.js';
import type { ListQuery } from '../types.js';

export class Connectors extends APIResource {
  /** Connect a data source. `provider` goes in the PATH; the rest is the body. */
  connect(params: ConnectParams): Promise<Connection> {
    const { provider, ...body } = params;
    return this.client.post<Connection>(`/v1/connectors/${provider}/connect`, { body });
  }

  /** Trigger an incremental sync for a connection. */
  sync(id: string): Promise<void> {
    return this.client.post<void>(`/v1/connectors/${id}/sync`);
  }

  /** List the workspace's connections. */
  list(query?: ListQuery): Promise<CursorPage<Connection>> {
    return this.client.getPage<Connection>('/v1/connectors', query);
  }

  /** Fetch one connection by id. */
  get(id: string): Promise<Connection> {
    return this.client.get<Connection>(`/v1/connectors/${id}`);
  }

  /** Revoke/delete a connection (204). */
  del(id: string): Promise<void> {
    return this.client.delete<void>(`/v1/connectors/${id}`);
  }
}
