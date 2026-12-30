/**
 * M21 T0.2 — connection-management routes (list / get / delete).
 *
 * Separate handler from `connectors.ts` (D1): "connect a provider" (12 POST routes,
 * already 618 LoC) and "manage an existing connection" are two responsibilities (SRP +
 * the file-size budget in `rules/architecture.md § 3`). Reuses `presentConnection` (DRY —
 * never leaks the encrypted credential). Per-verb scoped + workspace-isolated.
 */
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';

import { readersOf } from '../auth/request-author.js';
import { getPrincipal, isAdminOrPlatform, requireAdminOrPlatform, requireScopeOnPrincipal } from '../middleware/auth.js';
import type { ConnectionItems } from '../store/connection-items.js';
import { isSyncing, type ConnectionsRepository } from '../store/connections-store.js';
import { whyNotRead, type listItemAccess } from '../store/document-readers.js';

import { parseOffsetPagination } from './_internal/helpers.js';
import { presentConnection } from './connectors.js';

export interface ConnectionsRoutesDeps {
  readonly connectionsRepo: ConnectionsRepository;
  readonly itemsOf: (workspaceId: string) => Pick<ConnectionItems, 'failed'>;
  /** Absent without a database, where no connection is restricted. */
  readonly itemAccess?: (
    workspaceId: string, connectionId: string, page: Parameters<typeof listItemAccess>[3],
  ) => ReturnType<typeof listItemAccess>;
}

const DEFAULT_ITEMS = 100;
const MAX_ITEMS = 200;

export function registerConnectionsRoutes(app: OpenAPIHono, deps: ConnectionsRoutesDeps): void {
  // GET /v1/connectors — list this workspace's connections (newest first).
  app.get('/v1/connectors', requireScopeOnPrincipal('rag:read'), async (c: Context) => {
    const items = await deps.connectionsRepo.list(getPrincipal(c).workspaceId);
    return c.json({ items: items.map(presentConnection) }, 200);
  });

  // GET /v1/connectors/:id — fetch one (404 for unknown/foreign).
  app.get('/v1/connectors/:id', requireScopeOnPrincipal('rag:read'), async (c: Context) => {
    const id = c.req.param('id') ?? '';
    const conn = await deps.connectionsRepo.get(getPrincipal(c).workspaceId, id);
    if (conn === undefined) return c.json({ error: 'connection_not_found', id }, 404);
    return c.json(presentConnection(conn), 200);
  });

  // GET /v1/connectors/:id/failed-items: what the last runs could not bring, and why.
  app.get('/v1/connectors/:id/failed-items', requireScopeOnPrincipal('rag:read'), async (c: Context) => {
    const id = c.req.param('id') ?? '';
    const { workspaceId } = getPrincipal(c);
    const conn = await deps.connectionsRepo.get(workspaceId, id);
    if (conn === undefined) return c.json({ error: 'connection_not_found', id }, 404);
    // The name of an item that only some people read says something by itself.
    if (conn.readable_by === 'source' && !isAdminOrPlatform(c)) return c.json({ error: 'insufficient_role', required: 'admin' }, 403);
    const { limit } = parseOffsetPagination(c.req.query('limit') ?? String(DEFAULT_ITEMS), undefined);
    const size = Math.min(limit, MAX_ITEMS);
    const rows = await deps.itemsOf(workspaceId).failed(id, size + 1, c.req.query('cursor'));
    const items = rows.slice(0, size).map(({ external_id, name, failure }) => ({ external_id, name, failure }));
    return c.json({ items, next_cursor: rows.length > size ? (items.at(-1)?.external_id ?? null) : null }, 200);
  });

  // GET /v1/connectors/:id/readers: who reads each item, and why the person of `email` does not (#380).
  app.get('/v1/connectors/:id/readers', requireScopeOnPrincipal('rag:read'), requireAdminOrPlatform(), async (c: Context) => {
    const id = c.req.param('id') ?? '';
    const { workspaceId } = getPrincipal(c);
    const conn = await deps.connectionsRepo.get(workspaceId, id);
    if (conn === undefined) return c.json({ error: 'connection_not_found', id }, 404);
    if (conn.readable_by !== 'source') {
      return c.json({ error: 'connection_not_restricted', id, detail: 'everybody in the workspace reads what it brings' }, 409);
    }
    const email = c.req.query('email');
    const person = email === undefined ? undefined : readersOf(email.trim());
    if (person?.length === 0) return c.json({ error: 'invalid_email' }, 422);
    const { limit } = parseOffsetPagination(c.req.query('limit') ?? String(DEFAULT_ITEMS), undefined);
    const size = Math.min(limit, MAX_ITEMS);
    const rows = (await deps.itemAccess?.(workspaceId, id, { limit: size + 1, after: c.req.query('cursor'), search: c.req.query('search') })) ?? [];
    const items = rows.slice(0, size).map(({ unknown, ...item }) => {
      const refusal = person === undefined ? undefined : whyNotRead({ ...item, ...(unknown === undefined ? {} : { unknown }) }, person, conn.readers_confirmed_at);
      return { ...item, unknown: unknown ?? null, ...(refusal === undefined ? {} : { can_read: refusal === null, refusal }) };
    });
    return c.json({ items, next_cursor: rows.length > size ? (items.at(-1)?.external_id ?? null) : null }, 200);
  });

  // DELETE /v1/connectors/:id — hard delete; refuse a sync in flight (D4, 409).
  app.delete('/v1/connectors/:id', requireScopeOnPrincipal('rag:delete'), async (c: Context) => {
    const ws = getPrincipal(c).workspaceId;
    const id = c.req.param('id') ?? '';
    const conn = await deps.connectionsRepo.get(ws, id);
    if (conn === undefined) return c.json({ error: 'connection_not_found', id }, 404);
    // D4: deleting a row mid-sync would orphan the running job (TOCTOU) — fail closed.
    if (isSyncing(conn)) {
      return c.json({ error: 'connection_syncing', id, detail: 'a sync is in flight; wait for it to finish' }, 409);
    }
    // The repo delete is status-conditioned (won't remove a syncing row) — this closes the
    // window between the get above and the delete: if a sync claimed the row in between, the
    // atomic delete returns false and we report 409, never a silent orphan.
    const ok = await deps.connectionsRepo.delete(ws, id);
    if (!ok) return c.json({ error: 'connection_syncing', id, detail: 'a sync started before delete could complete' }, 409);
    return c.body(null, 204);
  });
}
