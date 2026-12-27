/**
 * R4.1 cross-cutting / r4-api-auth-baseline T1.1 — AuthVerifier DIP interface.
 *
 * Mirrors `loopmem`'s 12th DIP (src/core/dip/auth-verifier.ts).
 * Single method per ISP (architecture.md § 13.4). Implementations MUST
 * be constant-time on equal-length inputs (OWASP REST API cheatsheet)
 * and length-mismatch-safe (EC-4 from loopmem).
 *
 * r4-api-workspace-isolation: widened from a boolean `verify` to a
 * principal-resolving `resolvePrincipal`. The middleware needs to know WHICH
 * workspace a request belongs to, not just whether the token is valid. `verify`
 * is retained as a thin back-compat helper. See
 * knowledge-base/discoveries/blueprints/workspace-isolation-pattern.md.
 */

/** The default workspace every legacy / dev-mode request collapses to. */
export const DEFAULT_WORKSPACE_ID = 'default';

/** The seeded owner member of the default workspace (migration 0004). */
export const DEFAULT_OWNER_USER_ID = 'default-owner';

/**
 * M12 — the `userId` sentinel a bootstrap-authenticated Principal carries so the
 * admin-mint handler recognizes the bootstrap path (consume-first, mint-only). A
 * pure-module constant (no pg/drizzle coupling). Never a real user id.
 */
export const BOOTSTRAP_SUBJECT = '__bootstrap__';

/**
 * r4-api-workspace-members — a member's role within a workspace. owner > admin
 * > member. owner/admin may manage keys + members; member may use RAG.
 */
export type WorkspaceRole = 'owner' | 'admin' | 'member';

const ROLE_RANK: Record<WorkspaceRole, number> = { member: 0, admin: 1, owner: 2 };

/** True when `role` is at least as privileged as `min`. */
export function roleSatisfies(role: WorkspaceRole, min: WorkspaceRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[min];
}

/**
 * The authenticated actor of a request. API-first / machine-to-machine: the API
 * key is the credential; `userId`+`role` (r4-api-workspace-members) identify the
 * member it acts as and gate workspace-management operations.
 */
export interface Principal {
  readonly workspaceId: string;
  /** The member this key acts as; null for legacy keys with no member. */
  readonly userId: string | null;
  readonly role: WorkspaceRole;
  /**
   * M10 edge-scopes-foundation — the key's `rag:` data-verb grants (e.g.
   * `rag:read`). REQUIRED so typecheck enumerates every Principal-construction
   * site (invariant 3). Legacy / dev / NULL-column keys resolve to
   * `RAG_DATA_SCOPES`; an M12-minted limited key carries exactly its stored set.
   * Role gates workspace-management; scope gates data verbs (two axes, ADR D3).
   */
  readonly scopes: readonly string[];
  /** The API key that authenticated the request. Absent for a credential that is not a stored key. */
  readonly keyId?: string;
  /** Set when the request comes from an AI agent: the subject of the token its session opened with. */
  readonly agentId?: string;
}

export interface AuthVerifier {
  /**
   * Resolve the `Principal` (workspace) for a raw bearer token, or `null` when
   * the token is invalid / revoked / unknown.
   * @param token — raw token from `Authorization: Bearer <token>`.
   */
  resolvePrincipal(token: string): Promise<Principal | null>;

  /**
   * Back-compat: resolve `true` when the token is valid. Existing call sites
   * (and the openapi/auth contract tests) still use this.
   */
  verify(token: string): Promise<boolean>;
}
