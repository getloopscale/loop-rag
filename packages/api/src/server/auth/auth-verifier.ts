/**
 * R4.1 cross-cutting / r4-api-auth-baseline T1.1 — AuthVerifier DIP interface.
 *
 * Mirrors `@usetheo/memory`'s 12th DIP (src/core/dip/auth-verifier.ts).
 * Single method per ISP (architecture.md § 13.4). Implementations MUST
 * be constant-time on equal-length inputs (OWASP REST API cheatsheet)
 * and length-mismatch-safe (EC-4 from theo-memory).
 *
 * r4-api-workspace-isolation: widened from a boolean `verify` to a
 * principal-resolving `resolvePrincipal`. The middleware needs to know WHICH
 * workspace a request belongs to, not just whether the token is valid. `verify`
 * is retained as a thin back-compat helper. See
 * knowledge-base/discoveries/blueprints/workspace-isolation-pattern.md.
 */

/** The default workspace every legacy / dev-mode request collapses to. */
export const DEFAULT_WORKSPACE_ID = 'default';

/**
 * The authenticated actor of a request. API-first / machine-to-machine: the
 * tenant IS the account that owns the API key. Human users / roles are a later
 * slice that will feed the same `Principal`.
 */
export interface Principal {
  readonly workspaceId: string;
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
