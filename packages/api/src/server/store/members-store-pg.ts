/**
 * r4-api-workspace-members P4 — Postgres-backed MembersRepository (Drizzle).
 *
 * Mirror of the in-memory sibling. The last-owner invariant is enforced with a
 * pre-check COUNT inside the same logical operation; under the API-first single
 * -writer-per-workspace assumption a transaction is not yet required (a
 * concurrent two-owner-demote race is a known Slice-3 hardening item — see plan
 * Drawbacks). Tables: `users` (id/email/name), `workspace_users` (composite PK).
 */
import { createId } from '@paralleldrive/cuid2';
import { users, workspace_users } from '@usetheo/rag/vectorstore';
import { and, asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import type { WorkspaceRole } from '../auth/auth-verifier.js';

import type {
  AddMemberResult,
  MemberPublic,
  MembersRepository,
  RemoveMemberResult,
  SetRoleResult,
} from './members-store.js';

const USER_ID_PREFIX = 'usr_';

export function createPostgresMembersRepository(pool: Pool): MembersRepository {
  const db = drizzle(pool);

  const ownerCount = async (workspaceId: string): Promise<number> => {
    const rows = await db
      .select({ user_id: workspace_users.user_id, role: workspace_users.role })
      .from(workspace_users)
      .where(eq(workspace_users.workspace_id, workspaceId));
    return rows.filter((r) => r.role === 'owner').length;
  };

  const membershipRole = async (
    workspaceId: string,
    userId: string,
  ): Promise<WorkspaceRole | null> => {
    const rows = await db
      .select({ role: workspace_users.role })
      .from(workspace_users)
      .where(and(eq(workspace_users.workspace_id, workspaceId), eq(workspace_users.user_id, userId)))
      .limit(1);
    return rows[0] === undefined ? null : (rows[0].role as WorkspaceRole);
  };

  return {
    async list(workspaceId: string): Promise<readonly MemberPublic[]> {
      const rows = await db
        .select({
          user_id: users.id,
          email: users.email,
          name: users.name,
          role: workspace_users.role,
          created_at: workspace_users.created_at,
        })
        .from(workspace_users)
        .innerJoin(users, eq(users.id, workspace_users.user_id))
        .where(eq(workspace_users.workspace_id, workspaceId))
        .orderBy(asc(users.email));
      return rows.map((r) => ({
        user_id: r.user_id,
        email: r.email,
        name: r.name,
        role: r.role as WorkspaceRole,
        created_at: r.created_at.toISOString(),
      }));
    },

    async addByEmail(
      workspaceId: string,
      email: string,
      role: WorkspaceRole,
    ): Promise<AddMemberResult> {
      // Find or create the user by email (email is globally unique).
      const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
      let user = existing[0];
      if (user === undefined) {
        const [created] = await db
          .insert(users)
          .values({ id: `${USER_ID_PREFIX}${createId()}`, email })
          .returning();
        user = created!;
      } else if ((await membershipRole(workspaceId, user.id)) !== null) {
        return { ok: false, reason: 'duplicate_email' };
      }
      const [row] = await db
        .insert(workspace_users)
        .values({ workspace_id: workspaceId, user_id: user.id, role })
        .returning();
      return {
        ok: true,
        member: {
          user_id: user.id,
          email: user.email,
          name: user.name,
          role: row!.role as WorkspaceRole,
          created_at: row!.created_at.toISOString(),
        },
      };
    },

    async setRole(
      workspaceId: string,
      userId: string,
      role: WorkspaceRole,
    ): Promise<SetRoleResult> {
      const current = await membershipRole(workspaceId, userId);
      if (current === null) return { ok: false, reason: 'not_found' };
      if (current === 'owner' && role !== 'owner' && (await ownerCount(workspaceId)) === 1) {
        return { ok: false, reason: 'last_owner' };
      }
      const [updated] = await db
        .update(workspace_users)
        .set({ role })
        .where(and(eq(workspace_users.workspace_id, workspaceId), eq(workspace_users.user_id, userId)))
        .returning({ created_at: workspace_users.created_at });
      const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      return {
        ok: true,
        member: {
          user_id: userId,
          email: u!.email,
          name: u!.name,
          role,
          created_at: updated!.created_at.toISOString(),
        },
      };
    },

    async remove(workspaceId: string, userId: string): Promise<RemoveMemberResult> {
      const current = await membershipRole(workspaceId, userId);
      if (current === null) return { ok: false, reason: 'not_found' };
      if (current === 'owner' && (await ownerCount(workspaceId)) === 1) {
        return { ok: false, reason: 'last_owner' };
      }
      await db
        .delete(workspace_users)
        .where(and(eq(workspace_users.workspace_id, workspaceId), eq(workspace_users.user_id, userId)));
      return { ok: true };
    },
  };
}
