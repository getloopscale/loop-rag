/**
 * r4-api-workspace-members P4 — in-memory MembersRepository unit tests.
 * Covers add-by-email (user creation + duplicate), setRole + remove with the
 * last-owner invariant, and workspace scoping.
 */
import { describe, expect, it } from 'vitest';

import { createInMemoryMembersRepository } from './members-store.js';

const WS = 'ws_acme';
const OTHER = 'ws_other';

describe('createInMemoryMembersRepository', () => {
  it('addByEmail creates the user and the membership', async () => {
    const repo = createInMemoryMembersRepository();
    const r = await repo.addByEmail(WS, 'alice@x.test', 'admin');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.member.email).toBe('alice@x.test');
      expect(r.member.role).toBe('admin');
      expect(r.member.user_id).toMatch(/^usr_/);
    }
    expect(await repo.list(WS)).toHaveLength(1);
  });

  it('addByEmail twice in the same workspace → duplicate_email', async () => {
    const repo = createInMemoryMembersRepository();
    await repo.addByEmail(WS, 'alice@x.test', 'member');
    const dup = await repo.addByEmail(WS, 'alice@x.test', 'admin');
    expect(dup).toEqual({ ok: false, reason: 'duplicate_email' });
    expect(await repo.list(WS)).toHaveLength(1);
  });

  it('the same email can join two different workspaces (one user row reused)', async () => {
    const repo = createInMemoryMembersRepository();
    const a = await repo.addByEmail(WS, 'bob@x.test', 'owner');
    const b = await repo.addByEmail(OTHER, 'bob@x.test', 'member');
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) expect(a.member.user_id).toBe(b.member.user_id);
    expect(await repo.list(WS)).toHaveLength(1);
    expect(await repo.list(OTHER)).toHaveLength(1);
  });

  it('setRole updates the role; unknown member → not_found', async () => {
    const repo = createInMemoryMembersRepository();
    const added = await repo.addByEmail(WS, 'carol@x.test', 'member');
    const uid = added.ok ? added.member.user_id : '';
    const r = await repo.setRole(WS, uid, 'admin');
    expect(r.ok && r.member.role).toBe('admin');
    expect(await repo.setRole(WS, 'usr_nope', 'admin')).toEqual({ ok: false, reason: 'not_found' });
  });

  it('cannot demote the last owner → last_owner', async () => {
    const repo = createInMemoryMembersRepository();
    const owner = await repo.addByEmail(WS, 'sole@x.test', 'owner');
    const uid = owner.ok ? owner.member.user_id : '';
    expect(await repo.setRole(WS, uid, 'admin')).toEqual({ ok: false, reason: 'last_owner' });
    // With a second owner, demotion is allowed.
    await repo.addByEmail(WS, 'co@x.test', 'owner');
    expect((await repo.setRole(WS, uid, 'admin')).ok).toBe(true);
  });

  it('cannot remove the last owner → last_owner; non-owner removal is fine', async () => {
    const repo = createInMemoryMembersRepository();
    const owner = await repo.addByEmail(WS, 'sole@x.test', 'owner');
    const member = await repo.addByEmail(WS, 'm@x.test', 'member');
    const ownerId = owner.ok ? owner.member.user_id : '';
    const memberId = member.ok ? member.member.user_id : '';

    expect(await repo.remove(WS, ownerId)).toEqual({ ok: false, reason: 'last_owner' });
    expect(await repo.remove(WS, memberId)).toEqual({ ok: true });
    expect(await repo.list(WS)).toHaveLength(1);
  });

  it('remove unknown member → not_found', async () => {
    const repo = createInMemoryMembersRepository();
    expect(await repo.remove(WS, 'usr_nope')).toEqual({ ok: false, reason: 'not_found' });
  });

  it('getMemberRole returns the role for a member, null for a non-member or other workspace', async () => {
    const repo = createInMemoryMembersRepository();
    const added = await repo.addByEmail(WS, 'role@x.test', 'admin');
    const uid = added.ok ? added.member.user_id : '';
    expect(await repo.getMemberRole(WS, uid)).toBe('admin');
    expect(await repo.getMemberRole(WS, 'usr_nope')).toBeNull();
    expect(await repo.getMemberRole(OTHER, uid)).toBeNull();
  });
});
