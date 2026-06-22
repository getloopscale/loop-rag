/**
 * Postgres error introspection helpers. Single-purpose: detect a 23505
 * UNIQUE violation tied to a specific constraint name for EC-2 race
 * recovery in `handlers/documents.ts`.
 *
 * pg driver throws errors with `.code === '23505'` and `.constraint`
 * (string) populated for unique-constraint violations. We narrow to the
 * specific idx name to avoid catching unrelated unique violations (e.g.,
 * `documents_collection_external_id_unique`).
 *
 * @see EC-2 absorbed (idempotency race + cached-via-race-recovery)
 * @see T1.2 schema documents_collection_sha256_unique partial unique idx
 */

interface PgError {
  readonly code?: string;
  readonly constraint?: string;
}

/**
 * Unwrap a pg error from either:
 *  - the raw pg driver error (test path; pg.Client.query throws directly)
 *  - Drizzle's `DrizzleQueryError.cause` (production path; Drizzle wraps
 *    the underlying error and exposes it on `cause`)
 *
 * Returns the first object in the chain that has a `code` property.
 */
function hasCode(obj: object): obj is PgError {
  return 'code' in obj;
}

function hasCause(obj: object): obj is { cause: unknown } {
  return 'cause' in obj;
}

/**
 * F-arch-13 + F-dom-11 absorbed: depth cap raised from 5 to 10. Drizzle
 * 0.31 currently wraps `pg` errors at depth 1-2 (DrizzleQueryError.cause →
 * pg error); 5 was conservative but arbitrary, and historical precedent
 * shows minor Drizzle versions DO deepen the chain (0.29→0.30 added an
 * intermediate `DrizzleError` between). A future Drizzle bump that adds
 * 1-2 more wrapper layers should NOT silently degrade EC-2 race-recovery
 * to 500 errors. 10 is still small enough to bound a cycle-free walk in
 * a few microseconds yet generous enough that ordinary Drizzle evolutions
 * fit. The exact cap is pinned by pg-errors.test.ts (returns undefined at
 * depth 11, returns the wrapped error at depth 10).
 *
 * Cycle detection via `Set<unknown>` is intentionally NOT used here:
 * Drizzle constructs `cause` chains internally, never from adversary-
 * controlled input, so the depth cap is sufficient defense.
 */
const MAX_CAUSE_CHAIN_DEPTH = 10;

function unwrapPgError(err: unknown): PgError | undefined {
  let cursor: unknown = err;
  let depth = 0;
  while (cursor !== null && cursor !== undefined && depth < MAX_CAUSE_CHAIN_DEPTH) {
    if (typeof cursor === 'object' && hasCode(cursor)) {
      return cursor;
    }
    if (typeof cursor === 'object' && hasCause(cursor)) {
      cursor = cursor.cause;
    } else {
      return undefined;
    }
    depth += 1;
  }
  return undefined;
}

/**
 * r4-api-error-handling T0.1 — constraint-agnostic Postgres error code
 * extractor. Reuses the cause-walk so the global `app.onError` safety net can
 * classify ANY unhandled PG error (not tied to a specific constraint name like
 * `isUniqueViolation`). Returns the SQLSTATE `.code` (e.g. '23505') or undefined
 * when the error is not a (wrapped) Postgres error.
 */
export function pgErrorCode(err: unknown): string | undefined {
  return unwrapPgError(err)?.code;
}

export function isUniqueViolation(err: unknown, constraintName: string): boolean {
  const pg = unwrapPgError(err);
  if (pg === undefined) return false;
  return pg.code === '23505' && pg.constraint === constraintName;
}

/**
 * Foreign-key violation (23503). Used by T4.2 POST handlers to map a
 * dangling `collection_id` (no parent row) to 404 collection_not_found
 * instead of bubbling as 500.
 */
export function isForeignKeyViolation(err: unknown, constraintName: string): boolean {
  const pg = unwrapPgError(err);
  if (pg === undefined) return false;
  return pg.code === '23503' && pg.constraint === constraintName;
}
