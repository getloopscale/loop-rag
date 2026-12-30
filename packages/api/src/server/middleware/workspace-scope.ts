/**
 * Binds the authenticated workspace to the request's async context, so every
 * database statement it triggers is confined to that workspace by PostgreSQL
 * itself rather than by the predicate each query happens to carry.
 *
 * Mounted AFTER `bearerAuth`: the scope comes from the resolved Principal, never
 * from the body, the path or a header. That ordering is the security property —
 * a scope taken from caller input would let a client name someone else's
 * workspace and have RLS faithfully honour it.
 *
 * @see looprag/tenant-isolation
 * @see packages/core/src/infrastructure/db/migrations/0027_rls_fail_closed.sql
 */
import type { MiddlewareHandler } from 'hono';
import { withWorkspaceScope } from 'looprag-core/tenant-isolation';

import { requestReaders } from '../auth/request-author.js';

import { getPrincipal } from './auth.js';

/** Runs the remainder of the request inside the Principal's workspace scope. */
export function workspaceScope(): MiddlewareHandler {
  return async (c, next) => {
    const { workspaceId } = getPrincipal(c);
    await withWorkspaceScope(workspaceId, async () => {
      await next();
    }, requestReaders(c));
  };
}
