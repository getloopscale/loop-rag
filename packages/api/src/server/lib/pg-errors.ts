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

function unwrapPgError(err: unknown): PgError | undefined {
  let cursor: unknown = err;
  let depth = 0;
  while (cursor !== null && cursor !== undefined && depth < 5) {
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
