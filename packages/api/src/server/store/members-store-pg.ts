/**
 * r4-api-workspace-members P4 — Postgres-backed MembersRepository (Drizzle).
 *
 * Mirror of the in-memory sibling. The last-owner invariant (a workspace must
 * always retain ≥ 1 owner) is enforced ATOMICALLY: `setRole`/`remove` run inside
 * a transaction that locks the workspace's membership rows with `SELECT … FOR
 * UPDATE`, so two concurrent owner-demotions serialize and can never leave a
 * workspace ownerless (F-auth-2). Duplicate membership inserts are absorbed via
 * `onConflictDoNothing` → an empty return maps to a clean 409 instead of a raw
 * PK-violation 500 (F-auth-4). Tables: `users`, `workspace_users` (composite PK).
 */
import { createId } from '@paralleldrive/cuid2';
import { and, asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { users, workspace_users } from 'looprag-core/vectorstore';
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
      // Find or create the user by email (email is globally unique). The insert
      // is conflict-safe so a concurrent create of the same email does not 500.
      let user = (await db.select().from(users).where(eq(users.email, email)).limit(1))[0];
      if (user === undefined) {
        const inserted = await db
          .insert(users)
          .values({ id: `${USER_ID_PREFIX}${createId()}`, email })
          .onConflictDoNothing()
          .returning();
        user =
          inserted[0] ??
          (await db.select().from(users).where(eq(users.email, email)).limit(1))[0]!;
      }
      // Composite PK (workspace_id, user_id) — a conflict means already a member.
      const membership = await db
        .insert(workspace_users)
        .values({ workspace_id: workspaceId, user_id: user.id, role })
        .onConflictDoNothing()
        .returning();
      const row = membership[0];
      if (row === undefined) return { ok: false, reason: 'duplicate_email' };
      return {
        ok: true,
        member: {
          user_id: user.id,
          email: user.email,
          name: user.name,
          role: row.role as WorkspaceRole,
          created_at: row.created_at.toISOString(),
        },
      };
    },

    async setRole(
      workspaceId: string,
      userId: string,
      role: WorkspaceRole,
    ): Promise<SetRoleResult> {
      return db.transaction(async (tx) => {
        // Lock the workspace's membership rows so concurrent owner-demotions
        // serialize — the last-owner check + mutation are now atomic.
        const locked = await tx
          .select({ user_id: workspace_users.user_id, role: workspace_users.role })
          .from(workspace_users)
          .where(eq(workspace_users.workspace_id, workspaceId))
          .for('update');
        const target = locked.find((r) => r.user_id === userId);
        if (target === undefined) return { ok: false, reason: 'not_found' };
        const owners = locked.filter((r) => r.role === 'owner').length;
        if (target.role === 'owner' && role !== 'owner' && owners === 1) {
          return { ok: false, reason: 'last_owner' };
        }
        const [updated] = await tx
          .update(workspace_users)
          .set({ role })
          .where(and(eq(workspace_users.workspace_id, workspaceId), eq(workspace_users.user_id, userId)))
          .returning({ created_at: workspace_users.created_at });
        const [u] = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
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
      });
    },

    async remove(workspaceId: string, userId: string): Promise<RemoveMemberResult> {
      return db.transaction(async (tx) => {
        const locked = await tx
          .select({ user_id: workspace_users.user_id, role: workspace_users.role })
          .from(workspace_users)
          .where(eq(workspace_users.workspace_id, workspaceId))
          .for('update');
        const target = locked.find((r) => r.user_id === userId);
        if (target === undefined) return { ok: false, reason: 'not_found' };
        const owners = locked.filter((r) => r.role === 'owner').length;
        if (target.role === 'owner' && owners === 1) {
          return { ok: false, reason: 'last_owner' };
        }
        await tx
          .delete(workspace_users)
          .where(and(eq(workspace_users.workspace_id, workspaceId), eq(workspace_users.user_id, userId)));
        return { ok: true };
      });
    },

    getMemberRole(workspaceId: string, userId: string): Promise<WorkspaceRole | null> {
      return membershipRole(workspaceId, userId);
    },
  };
}
