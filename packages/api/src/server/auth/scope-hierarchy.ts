/**
 * M10 edge-scopes-foundation (T1.1, ADR D1) — `rag:` scope hierarchy.
 *
 * Copied from loopmem's `scope-hierarchy.ts` (Model B slice 1) with the
 * `memory:` → `rag:` prefix swap (Rule 9 — the algorithm is production-validated;
 * re-deriving invites drift). Mirrors the `roleSatisfies` precedent in
 * `auth-verifier.ts`: a coarser / more-privileged scope SATISFIES a requirement
 * for a finer one it implies. Today the only implication is
 * `rag:platform-admin ⊇ rag:admin` — the platform credential the loop-console
 * gateway uses to mint per-tenant keys must reach the `rag:admin`-gated key
 * lifecycle (rotate/revoke of the keys it minted) WITHOUT also carrying a
 * separate `rag:admin` grant. Least privilege (NIST AC-6): platform-admin is a
 * strict superset of admin and NEVER satisfies a data verb.
 *
 * @see .claude/knowledge-base/discoveries/blueprints/edge-scopes-foundation-blueprint.md § D1
 */

/** Implication edges: key = granted scope, value = scopes it additionally satisfies. */
const SCOPE_IMPLIES: Readonly<Record<string, readonly string[]>> = {
  'rag:platform-admin': ['rag:admin'],
};

/**
 * The data-verb scope set — the resolve-time default for legacy / dev / NULL
 * keys (ADR D3). EXCLUDES `rag:admin` / `rag:platform-admin`: role gates
 * workspace-management, scope gates data verbs (two independent axes). A legacy
 * owner key reaches admin surfaces via its role, and data via these scopes; it
 * does NOT need admin on the scope axis.
 */
export const RAG_DATA_SCOPES = ['rag:read', 'rag:write', 'rag:delete'] as const;

/**
 * Lets a credential say, in a header, which person it acts for. It opens no data and grants no
 * verb. Only `rag:platform-admin` can mint it, because it chooses who a request is counted as.
 */
export const ACT_FOR_USER_SCOPE = 'rag:act-for-user';

/**
 * Resolve a stored `api_keys.scopes` JSONB value into a Principal scope set
 * (M10, EC-1). A non-null ARRAY passes through verbatim (no-widen: an M12 limited
 * key keeps exactly its stored set, incl. an explicit empty `[]`); `null` /
 * `undefined` / a malformed non-array value (`{}`, string, number) resolve to
 * {@link RAG_DATA_SCOPES}. The single `Array.isArray` predicate handles both the
 * NULL-backfill and the corrupt-row cases so a bad row can never yield a
 * non-array `Principal.scopes`.
 */
export function resolveScopes(raw: unknown): readonly string[] {
  return Array.isArray(raw) ? (raw as string[]) : [...RAG_DATA_SCOPES];
}

/**
 * Resolve whether a key's `granted` scope set satisfies the `required` scope,
 * honoring {@link SCOPE_IMPLIES}. Exact membership always satisfies; an implied
 * scope satisfies too. Pure + allocation-light (no Set for the tiny inputs).
 */
export function scopeSatisfies(granted: readonly string[], required: string): boolean {
  if (granted.includes(required)) return true;
  for (const g of granted) {
    if (SCOPE_IMPLIES[g]?.includes(required) === true) return true;
  }
  return false;
}
