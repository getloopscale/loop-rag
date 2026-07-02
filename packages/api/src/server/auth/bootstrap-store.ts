/**
 * M12 edge-admin-mint — single-use admin bootstrap (copied from theo-memory
 * `auth/bootstrap-token.ts`, Rule 9). Backs `THEORAG_ADMIN_BOOTSTRAP_TOKEN`:
 * the token authenticates as a synthetic platform-admin ONLY while
 * `admin_bootstrap.consumed=false`, and the mint handler flips it (consume-first)
 * so exactly one admin key can be bootstrapped.
 *
 * `consumeBootstrap` is a compare-and-set (`WHERE id=1 AND consumed=false`): two
 * concurrent bootstrap mints can never both flip it — the second gets `false`.
 * Operator reset: `UPDATE admin_bootstrap SET consumed=false, consumed_at=NULL WHERE id=1`.
 *
 * @see theo-memory/packages/api/src/server/auth/bootstrap-token.ts
 */
import type { Pool } from 'pg';

/** Minimal pool surface — just the query method (keeps the store unit-testable). */
export type BootstrapPool = Pick<Pool, 'query'>;

/**
 * True iff the bootstrap row exists and is not yet consumed. No row → not allowed
 * (fail-closed per Unbreakable Rule 8: a missing seed row must never bootstrap).
 */
export async function isBootstrapAllowed(pool: BootstrapPool): Promise<boolean> {
  const { rows } = await pool.query<{ consumed: boolean }>(
    `SELECT consumed FROM admin_bootstrap WHERE id = 1 LIMIT 1`,
  );
  if (rows.length === 0) return false;
  return rows[0]?.consumed === false;
}

/**
 * Flip the bootstrap to consumed. Compare-and-set: flips ONLY when currently
 * false. Returns `true` iff this call performed the flip (`false` if it was
 * already consumed) — the caller mints iff `true`, so two concurrent bootstrap
 * mints yield exactly one success (no double-mint).
 */
export async function consumeBootstrap(pool: BootstrapPool): Promise<boolean> {
  const { rows } = await pool.query<{ id: number }>(
    `UPDATE admin_bootstrap
        SET consumed = true, consumed_at = NOW()
      WHERE id = 1 AND consumed = false
      RETURNING id`,
  );
  return rows.length > 0;
}
