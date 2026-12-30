/**
 * M21 T2.1 — Connectors resource (`/v1/connectors*`).
 *
 * One typed `connect(params)` over a provider-discriminated union (D2): the `provider`
 * discriminant selects the credential shape AND the URL path; the rest of the params is
 * the request body. The SDK is a credential CONDUIT — it forwards the credential and never
 * logs it (Rule 8). Mirrors the `webhooks.ts` resource shape.
 */
import type { Connection, ConnectionItemReaders, ConnectParams, FailedConnectionItem } from 'looprag-contract/connector';

import type { CursorPage } from '../pagination.js';
import { APIResource } from '../resource.js';
import type { ListQuery } from '../types.js';

export class Connectors extends APIResource {
  /** Connect a data source. `provider` goes in the PATH; the rest is the body. */
  connect(params: ConnectParams): Promise<Connection> {
    const { provider, ...body } = params;
    return this.client.post<Connection>(`/v1/connectors/${provider}/connect`, { body });
  }

  /** Runs the connection now. It also runs by itself. `onlyFailed` reads again only the items that failed. */
  sync(id: string, options: { readonly onlyFailed?: boolean } = {}): Promise<void> {
    const query = options.onlyFailed === true ? '?only_failed=true' : '';
    return this.client.post<void>(`/v1/connectors/${id}/sync${query}`);
  }

  /** The items that the last runs could not bring, and why. */
  failedItems(id: string, query?: ListQuery): Promise<CursorPage<FailedConnectionItem>> {
    return this.client.getPage<FailedConnectionItem>(`/v1/connectors/${id}/failed-items`, query);
  }

  /**
   * Who reads each item of a connection with `readable_by` = `source`, and with `email`, why that person
   * does not. Only for the people in charge.
   */
  readers(id: string, query?: ListQuery & { readonly email?: string; readonly search?: string }): Promise<CursorPage<ConnectionItemReaders>> {
    return this.client.getPage<ConnectionItemReaders>(`/v1/connectors/${id}/readers`, query);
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
