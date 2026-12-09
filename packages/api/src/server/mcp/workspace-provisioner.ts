/**
 * Ensures the workspace row of a token's tenant exists before the MCP session runs
 * its first statement (getloopscale/loop-runtime#477 step 6).
 *
 * Every tenant table carries a foreign key to `workspaces`. Under API keys the row was
 * written when the broker minted the tenant's key (`api-keys-store-pg.ts` `mint`); an
 * OAuth tenant arrives with no key ever minted, so the host writes it here.
 *
 * The statement runs through the TENANT-SCOPED pool inside the tenant's own workspace
 * scope, so migration 0027's `workspaces_self_isolation` policy admits exactly this row
 * and nothing else — the request role never gains a cross-workspace write.
 */
import { withWorkspaceScope } from 'looprag-core/tenant-isolation';
import type { Pool } from 'pg';

/** With no pool (ephemeral mode) the in-memory stores need no parent row. */
export function createWorkspaceProvisioner(scopedPool: Pool | undefined): (tenantId: string) => Promise<void> {
  if (scopedPool === undefined) return () => Promise.resolve();
  return (tenantId: string) =>
    withWorkspaceScope(tenantId, async () => {
      await scopedPool.query(`INSERT INTO workspaces (id, name) VALUES ($1, $1) ON CONFLICT (id) DO NOTHING`, [tenantId]);
    });
}
