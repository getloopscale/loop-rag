/**
 * M12 edge-admin-mint — real-pgvector integration (T5.1 / Final Validation).
 * Proves the two PG-only guarantees the contract tests (stub verifier + in-mem
 * repo) cannot: (EC-2) `mint` for a NOT-yet-seeded workspace upserts the FK parent
 * instead of 500-ing; and the ROLE PIN end-to-end — a minted key (`user_id=null`)
 * resolves through the REAL pg-verifier leftJoin to role `member`, so it is 403
 * on the `requireRole('admin')` management surface.
 * Skips when LOOPKNOWLEDGE_PG_URI absent.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { resolveAuthVerifier } from '../../src/server/auth/api-key-pg-verifier.js';
import { createPostgresApiKeysRepository } from '../../src/server/store/api-keys-store-pg.js';
import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

const FRESH_WS = 'ws_m12_fresh_tenant'; // deliberately NOT seeded

describeIntegration('admin mint pg (M12 role pin + workspace upsert)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('EC-2: mint for a not-yet-seeded workspace upserts the FK parent (no 500)', async () => {
    const pool = await getPool();
    const repo = createPostgresApiKeysRepository(pool);
    const { key, raw_key } = await repo.mint(FRESH_WS, { name: 'tenant-key', scopes: ['rag:read', 'rag:write'] });
    expect(raw_key).toMatch(/^rag_live_/);
    expect(key.user_id).toBeNull();
    expect(key.scopes).toEqual(['rag:read', 'rag:write']);
    // The workspace row now exists (FK parent was upserted).
    const { rows } = await pool.query('SELECT id FROM workspaces WHERE id = $1', [FRESH_WS]);
    expect(rows).toHaveLength(1);
  });

  it('ROLE PIN: a minted key (user_id=null) resolves to role member through the real verifier', async () => {
    const pool = await getPool();
    const repo = createPostgresApiKeysRepository(pool);
    const { raw_key } = await repo.mint(FRESH_WS, { name: 'k', scopes: ['rag:read'] });

    const verifier = resolveAuthVerifier(pool, {})!;
    const principal = await verifier.resolvePrincipal(raw_key);
    expect(principal).not.toBeNull();
    // The load-bearing pin: null user_id → leftJoin miss → role coalesces to 'member',
    // NEVER admin/owner. So the minted key can never satisfy requireRole('admin').
    expect(principal?.role).toBe('member');
    expect(principal?.workspaceId).toBe(FRESH_WS);
    expect(principal?.scopes).toEqual(['rag:read']);
  });
});
