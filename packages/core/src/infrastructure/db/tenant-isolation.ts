/**
 * Tenant isolation — public surface.
 *
 * Groups the request-bound workspace scope and the pool wrapper that pushes it
 * down to PostgreSQL, so the API layer can import them without reaching into
 * `infrastructure/`. Exposed as the `looprag-core/tenant-isolation` subpath.
 *
 * @see migrations/0027_rls_fail_closed.sql — the policies these satisfy
 */
export {
  EVERY_READER,
  withWorkspaceScope,
  withCrossWorkspaceScope,
  currentScope,
  isCrossWorkspace,
  requireScopeValue,
  WorkspaceScopeError,
  type WorkspaceScope,
  type CrossWorkspaceScope,
} from './workspace-scope.js';
export { tenantScopedPool, describeScope } from './tenant-scoped-pool.js';
