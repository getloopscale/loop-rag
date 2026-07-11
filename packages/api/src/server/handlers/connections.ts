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

import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import type { ConnectionsRepository } from '../store/connections-store.js';

import { presentConnection } from './connectors.js';

export interface ConnectionsRoutesDeps {
  readonly connectionsRepo: ConnectionsRepository;
}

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

  // DELETE /v1/connectors/:id — hard delete; refuse a sync in flight (D4, 409).
  app.delete('/v1/connectors/:id', requireScopeOnPrincipal('rag:delete'), async (c: Context) => {
    const ws = getPrincipal(c).workspaceId;
    const id = c.req.param('id') ?? '';
    const conn = await deps.connectionsRepo.get(ws, id);
    if (conn === undefined) return c.json({ error: 'connection_not_found', id }, 404);
    // D4: deleting a row mid-sync would orphan the running job (TOCTOU) — fail closed.
    if (conn.status === 'syncing') {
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
