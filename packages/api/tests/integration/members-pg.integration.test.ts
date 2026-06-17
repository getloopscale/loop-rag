/**
 * Integration tests — Postgres-backed MembersRepository + ApiKeysRepository
 * (r4-api-workspace-members P4, absorbing review F-wiring-1).
 *
 * Exercises the real drizzle→pg→Postgres boundary that the in-memory contract
 * tests cannot reach: the last-owner invariant enforced atomically via a
 * `SELECT … FOR UPDATE` transaction (F-auth-2), duplicate-membership absorbed by
 * `onConflictDoNothing` → 409 reason instead of a raw PK 500 (F-auth-4), the
 * soft-revoke `revoked_at` filter, and workspace scoping (cross-workspace → no-op).
 *
 * Suite skips when LOOPKNOWLEDGE_PG_URI is absent (per describeIntegration).
 */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createPostgresApiKeysRepository } from '../../src/server/store/api-keys-store-pg.js';
import { createPostgresMembersRepository } from '../../src/server/store/members-store-pg.js';

import { closePool, getPool } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

const WS = 'ws_members_it';
const WS2 = 'ws_members_it_2';

async function resetMembersTables(): Promise<void> {
  const pool = await getPool();
  await pool.query(
    'TRUNCATE TABLE workspace_users, api_keys, users, workspaces RESTART IDENTITY CASCADE',
  );
  await pool.query(
    "INSERT INTO workspaces (id, name) VALUES ($1, 'Members IT'), ($2, 'Members IT 2')",
    [WS, WS2],
  );
}

describeIntegration('PostgresMembersRepository — integration', () => {
  beforeEach(resetMembersTables);
  afterAll(closePool);

  it('addByEmail creates the user + membership; a second add → duplicate_email (409 reason, not a 500)', async () => {
    const repo = createPostgresMembersRepository(await getPool());
    const first = await repo.addByEmail(WS, 'alice@it.test', 'admin');
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.member.user_id).toMatch(/^usr_/);

    const dup = await repo.addByEmail(WS, 'alice@it.test', 'owner');
    expect(dup).toEqual({ ok: false, reason: 'duplicate_email' });
    expect(await repo.list(WS)).toHaveLength(1);
  });

  it('same email joins two workspaces reusing one user row', async () => {
    const repo = createPostgresMembersRepository(await getPool());
    const a = await repo.addByEmail(WS, 'bob@it.test', 'owner');
    const b = await repo.addByEmail(WS2, 'bob@it.test', 'member');
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) expect(a.member.user_id).toBe(b.member.user_id);
  });

  it('last-owner invariant: cannot demote or remove the sole owner (atomic FOR UPDATE guard)', async () => {
    const repo = createPostgresMembersRepository(await getPool());
    const owner = await repo.addByEmail(WS, 'sole@it.test', 'owner');
    const uid = owner.ok ? owner.member.user_id : '';

    expect(await repo.setRole(WS, uid, 'admin')).toEqual({ ok: false, reason: 'last_owner' });
    expect(await repo.remove(WS, uid)).toEqual({ ok: false, reason: 'last_owner' });

    // With a second owner, demotion of the first is allowed.
    await repo.addByEmail(WS, 'co@it.test', 'owner');
    expect((await repo.setRole(WS, uid, 'admin')).ok).toBe(true);
  });

  it('getMemberRole reflects the persisted role; null for a non-member', async () => {
    const repo = createPostgresMembersRepository(await getPool());
    const m = await repo.addByEmail(WS, 'carol@it.test', 'member');
    const uid = m.ok ? m.member.user_id : '';
    expect(await repo.getMemberRole(WS, uid)).toBe('member');
    expect(await repo.getMemberRole(WS, 'usr_ghost')).toBeNull();
    expect(await repo.getMemberRole(WS2, uid)).toBeNull();
  });
});

describeIntegration('PostgresApiKeysRepository — integration', () => {
  beforeEach(resetMembersTables);
  afterAll(closePool);

  it('create returns a raw key once and persists only the SHA-256 hash; list redacts it', async () => {
    const pool = await getPool();
    const members = createPostgresMembersRepository(pool);
    const owner = await members.addByEmail(WS, 'k-owner@it.test', 'owner');
    const uid = owner.ok ? owner.member.user_id : null;

    const repo = createPostgresApiKeysRepository(pool);
    const { key, raw_key } = await repo.create(WS, { name: 'ci', userId: uid });
    expect(raw_key).toMatch(/^sk_[A-Za-z0-9_-]+$/);
    expect(key.id).toMatch(/^akey_/);

    const listed = await repo.list(WS);
    expect(listed).toHaveLength(1);
    expect((listed[0] as unknown as Record<string, unknown>)['key_hash']).toBeUndefined();

    // The raw key was never stored; only its hash lives in the row.
    const row = await pool.query<{ key_hash: string }>(
      'SELECT key_hash FROM api_keys WHERE id=$1',
      [key.id],
    );
    expect(row.rows[0]?.key_hash).not.toBe(raw_key);
    expect(row.rows[0]?.key_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('revoke soft-deletes a workspace key; cross-workspace revoke is a no-op (false)', async () => {
    const pool = await getPool();
    const repo = createPostgresApiKeysRepository(pool);
    const { key } = await repo.create(WS, { name: 'a', userId: null });

    expect(await repo.revoke(WS2, key.id)).toBe(false); // cross-workspace → 404 upstream
    expect(await repo.revoke(WS, key.id)).toBe(true);
    expect(await repo.revoke(WS, key.id)).toBe(false); // idempotent-false (already revoked)

    const row = await pool.query<{ revoked_at: Date | null }>(
      'SELECT revoked_at FROM api_keys WHERE id=$1',
      [key.id],
    );
    expect(row.rows[0]?.revoked_at).not.toBeNull();
  });
});
