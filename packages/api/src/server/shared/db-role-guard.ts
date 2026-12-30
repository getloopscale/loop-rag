/**
 * Is each process connected as the role its isolation contract assumes? Measured at boot
 * (loopscale#474).
 *
 * Migration 0027 put fail-closed row level security on every workspace-scoped table. A
 * superuser, or any role with BYPASSRLS, ignores those policies entirely — FORCE ROW
 * LEVEL SECURITY included — so a server connected as one serves every tenant's rows to
 * every request and nothing reports it. dev-public ran exactly that way (`looprag`,
 * rolsuper = t, rolbypassrls = t).
 *
 * The worker has the opposite failure. It must cross workspaces, and the only role the
 * `*_worker_cross_workspace` policies grant is `rag_worker`. Connected as the schema owner
 * (not a superuser) it matches zero rows everywhere: it keeps draining jobs and reporting
 * success while persisting nothing.
 *
 * Both are refused at boot, where a wiring mistake costs a restart instead of a breach or
 * a silent data loss. This reads the catalog (`rolsuper`, `rolbypassrls`, membership); it
 * does not prove each policy is right — the RLS integration tests do that.
 */
import { REQUEST_ROLE, WORKER_ROLE } from 'looprag-core/migrator';
import type { Pool } from 'pg';

/** A boot refusal: the connection's role contradicts the process's isolation contract. */
export class DatabaseRoleRefusal extends Error {
  override readonly name = 'DatabaseRoleRefusal';
  readonly role: string;
  constructor(message: string, role: string) {
    super(message);
    this.role = role;
  }
}

/** How a connection's role stands against row level security. */
export interface RolePosture {
  /** `current_user` — the role the connection authenticated as. */
  readonly role: string;
  /** Ignores RLS unconditionally, FORCE included. */
  readonly superuser: boolean;
  /** Same consequence, through a separate attribute. */
  readonly bypassRls: boolean;
  /** Member of `rag_worker`, the role the worker's cross-workspace policies name. */
  readonly workerMember: boolean;
  /** Owns `chunks`, or is a member of the role that does. Its policy reads every workspace (migration 0044). */
  readonly owner: boolean;
}

const POSTURE_SQL = `
  SELECT current_user AS role,
         COALESCE((SELECT rolsuper     FROM pg_roles WHERE rolname = current_user), false) AS superuser,
         COALESCE((SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user), false) AS bypass_rls,
         EXISTS (SELECT 1 FROM pg_roles r
                  WHERE r.rolname = '${WORKER_ROLE}'
                    AND pg_has_role(current_user, r.oid, 'MEMBER')) AS worker_member,
         COALESCE((SELECT pg_has_role(current_user, relowner, 'MEMBER')
                     FROM pg_class WHERE oid = to_regclass('public.chunks')), false) AS owner
`;

/** Reads the connection's role posture from the catalog. */
export async function measureRolePosture(pool: Pool): Promise<RolePosture> {
  const res = await pool.query<{
    role: string;
    superuser: boolean;
    bypass_rls: boolean;
    worker_member: boolean;
    owner: boolean;
  }>(POSTURE_SQL);
  const row = res.rows[0];
  if (row === undefined) {
    throw new Error('could not measure the database role posture: the catalog returned no row');
  }
  return {
    role: row.role,
    superuser: row.superuser,
    bypassRls: row.bypass_rls,
    workerMember: row.worker_member,
    owner: row.owner,
  };
}

function privilegedReason(posture: RolePosture): string | undefined {
  if (posture.superuser) return 'is a superuser';
  if (posture.bypassRls) return 'holds BYPASSRLS';
  return undefined;
}

/** The refusal for the request connection, or `undefined` when RLS binds its role. Pure. */
export function requestRoleRefusal(posture: RolePosture): string | undefined {
  const reason =
    privilegedReason(posture) ??
    (posture.owner ? 'owns the tables' : posture.workerMember ? `is a member of \`${WORKER_ROLE}\`` : undefined);
  if (reason === undefined) return undefined;
  return (
    `the request connection authenticates as "${posture.role}", which ${reason}, so the ` +
    'row level security does not keep it in one workspace and one workspace could read ' +
    `another's data with no error. Point LOOPRAG_PG_URI at a NOSUPERUSER NOBYPASSRLS role ` +
    `(\`${REQUEST_ROLE}\`) and let the migrate command grant it; the schema owner belongs in ` +
    'LOOPRAG_MIGRATE_PG_URI only.'
  );
}

/** The refusal for the worker connection, or `undefined` when it is a contained `rag_worker`. Pure. */
export function workerRoleRefusal(posture: RolePosture): string | undefined {
  const reason = privilegedReason(posture);
  if (reason !== undefined) {
    return (
      `the worker connection authenticates as "${posture.role}", which ${reason}. The worker ` +
      `crosses workspaces through the named policies granted to \`${WORKER_ROLE}\`, not by ` +
      `bypassing row level security. Point the worker's LOOPRAG_PG_URI at \`${WORKER_ROLE}\` ` +
      '(NOSUPERUSER NOBYPASSRLS).'
    );
  }
  if (!posture.workerMember) {
    return (
      `the worker connection authenticates as "${posture.role}", which is not a member of ` +
      `\`${WORKER_ROLE}\` — the only role the *_worker_cross_workspace policies grant. Every ` +
      'query would match zero rows and ingestion would report success while persisting ' +
      `nothing. Point the worker's LOOPRAG_PG_URI at \`${WORKER_ROLE}\`.`
    );
  }
  return undefined;
}

/** Throws with the refusal when the request connection is not bound by RLS. */
export async function assertRequestRoleContained(pool: Pool): Promise<RolePosture> {
  const posture = await measureRolePosture(pool);
  const refusal = requestRoleRefusal(posture);
  if (refusal !== undefined) throw new DatabaseRoleRefusal(refusal, posture.role);
  return posture;
}

/** Throws with the refusal when the worker connection is not a contained `rag_worker`. */
export async function assertWorkerRole(pool: Pool): Promise<RolePosture> {
  const posture = await measureRolePosture(pool);
  const refusal = workerRoleRefusal(posture);
  if (refusal !== undefined) throw new DatabaseRoleRefusal(refusal, posture.role);
  return posture;
}
