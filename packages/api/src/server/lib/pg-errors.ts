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

function isPgError(err: unknown): err is PgError {
  return typeof err === 'object' && err !== null && 'code' in err;
}

export function isUniqueViolation(err: unknown, constraintName: string): boolean {
  if (!isPgError(err)) return false;
  return err.code === '23505' && err.constraint === constraintName;
}
