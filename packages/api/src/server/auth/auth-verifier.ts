/**
 * R4.1 cross-cutting / r4-api-auth-baseline T1.1 — AuthVerifier DIP interface.
 *
 * Mirrors `@usetheo/memory`'s 12th DIP (src/core/dip/auth-verifier.ts).
 * Single method per ISP (architecture.md § 13.4). Implementations MUST
 * be constant-time on equal-length inputs (OWASP REST API cheatsheet)
 * and length-mismatch-safe (EC-4 from theo-memory).
 */
export interface AuthVerifier {
  /**
   * Resolve `true` when the bearer token matches the configured credential.
   * @param token — raw token from `Authorization: Bearer <token>`.
   */
  verify(token: string): Promise<boolean>;
}
