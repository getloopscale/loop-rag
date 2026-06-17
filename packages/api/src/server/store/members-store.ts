/**
 * r4-api-workspace-members P4 — MembersRepository (interface + in-memory impl).
 *
 * Management surface for `/v1/members`. A member is a `users` row linked to a
 * workspace via `workspace_users` carrying a role. Mutating operations return
 * explicit result objects (not exceptions) so the handler maps each failure
 * mode to a status code: duplicate email → 409, unknown member → 404, and the
 * last-owner invariant → 409 (a workspace must always retain ≥ 1 owner).
 *
 * DIP: the handler injects this; the in-memory variant lets contract tests
 * exercise role-gating + invariants without a Pool. PG sibling lives in
 * `members-store-pg.ts`.
 */
import { createId } from '@paralleldrive/cuid2';

import type { WorkspaceRole } from '../auth/auth-verifier.js';

const USER_ID_PREFIX = 'usr_';

/** Public member view returned by `/v1/members`. */
export interface MemberPublic {
  readonly user_id: string;
  readonly email: string;
  readonly name: string | null;
  readonly role: WorkspaceRole;
  readonly created_at: string;
}

export type AddMemberResult =
  | { readonly ok: true; readonly member: MemberPublic }
  | { readonly ok: false; readonly reason: 'duplicate_email' };

export type SetRoleResult =
  | { readonly ok: true; readonly member: MemberPublic }
  | { readonly ok: false; readonly reason: 'not_found' | 'last_owner' };

export type RemoveMemberResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'not_found' | 'last_owner' };

export interface MembersRepository {
  list(workspaceId: string): Promise<readonly MemberPublic[]>;
  /** Add a member by email — creates the user if the email is new globally. */
  addByEmail(workspaceId: string, email: string, role: WorkspaceRole): Promise<AddMemberResult>;
  setRole(workspaceId: string, userId: string, role: WorkspaceRole): Promise<SetRoleResult>;
  remove(workspaceId: string, userId: string): Promise<RemoveMemberResult>;
  /**
   * The role of `userId` in `workspaceId`, or `null` when they are not a member.
   * Used to validate api-key minting targets a real workspace member (F-auth-3).
   */
  getMemberRole(workspaceId: string, userId: string): Promise<WorkspaceRole | null>;
}

interface UserRow {
  readonly id: string;
  readonly email: string;
  readonly name: string | null;
}
interface MembershipRow {
  readonly workspace_id: string;
  readonly user_id: string;
  role: WorkspaceRole;
  readonly created_at: string;
}

export function createInMemoryMembersRepository(): MembersRepository {
  const users = new Map<string, UserRow>(); // id → user
  const memberships: MembershipRow[] = [];

  const userByEmail = (email: string): UserRow | undefined =>
    Array.from(users.values()).find((u) => u.email === email);

  const membership = (workspaceId: string, userId: string): MembershipRow | undefined =>
    memberships.find((m) => m.workspace_id === workspaceId && m.user_id === userId);

  const ownerCount = (workspaceId: string): number =>
    memberships.filter((m) => m.workspace_id === workspaceId && m.role === 'owner').length;

  const toPublic = (m: MembershipRow): MemberPublic => {
    const u = users.get(m.user_id)!;
    return { user_id: u.id, email: u.email, name: u.name, role: m.role, created_at: m.created_at };
  };

  return {
    list(workspaceId) {
      const result = memberships
        .filter((m) => m.workspace_id === workspaceId)
        .map(toPublic)
        .sort((a, b) => (a.email < b.email ? -1 : a.email > b.email ? 1 : 0));
      return Promise.resolve(result);
    },

    addByEmail(workspaceId, email, role) {
      let user = userByEmail(email);
      user ??= ((): UserRow => {
        const created: UserRow = { id: `${USER_ID_PREFIX}${createId()}`, email, name: null };
        users.set(created.id, created);
        return created;
      })();
      if (membership(workspaceId, user.id) !== undefined) {
        return Promise.resolve({ ok: false, reason: 'duplicate_email' });
      }
      const row: MembershipRow = {
        workspace_id: workspaceId,
        user_id: user.id,
        role,
        created_at: new Date().toISOString(),
      };
      memberships.push(row);
      return Promise.resolve({ ok: true, member: toPublic(row) });
    },

    setRole(workspaceId, userId, role) {
      const m = membership(workspaceId, userId);
      if (m === undefined) return Promise.resolve({ ok: false, reason: 'not_found' });
      // Demoting the last owner would leave the workspace ownerless.
      if (m.role === 'owner' && role !== 'owner' && ownerCount(workspaceId) === 1) {
        return Promise.resolve({ ok: false, reason: 'last_owner' });
      }
      m.role = role;
      return Promise.resolve({ ok: true, member: toPublic(m) });
    },

    remove(workspaceId, userId) {
      const idx = memberships.findIndex(
        (m) => m.workspace_id === workspaceId && m.user_id === userId,
      );
      if (idx < 0) return Promise.resolve({ ok: false, reason: 'not_found' });
      if (memberships[idx]!.role === 'owner' && ownerCount(workspaceId) === 1) {
        return Promise.resolve({ ok: false, reason: 'last_owner' });
      }
      memberships.splice(idx, 1);
      return Promise.resolve({ ok: true });
    },

    getMemberRole(workspaceId, userId) {
      return Promise.resolve(membership(workspaceId, userId)?.role ?? null);
    },
  };
}
