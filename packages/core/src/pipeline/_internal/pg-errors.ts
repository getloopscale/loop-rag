/**
 * Lib-side Postgres error introspection helpers — DIP-compliant
 * duplication of `packages/api/src/server/lib/pg-errors.ts` (the api
 * version cannot be imported into lib per `architecture.md § 2`).
 *
 * EC-3 absorbed (plan v1.1 Risk 11): two consumers (api + lib) does not
 * yet trigger Rule-of-3 extraction to `@usetheo/rag-schema`. Duplicate
 * is acknowledged in CHANGELOG when this slice ships; consolidation
 * happens when the 3rd consumer appears.
 *
 * @see packages/api/src/server/lib/pg-errors.ts (source of truth at the
 *      api boundary; this file mirrors its logic but does NOT import it)
 */

interface PgError {
  readonly code?: string;
  readonly constraint?: string;
}

const MAX_CAUSE_CHAIN_DEPTH = 10;

function hasCode(obj: object): obj is PgError {
  return 'code' in obj;
}

function hasCause(obj: object): obj is { cause: unknown } {
  return 'cause' in obj;
}

function unwrapPgError(err: unknown): PgError | undefined {
  let cursor: unknown = err;
  let depth = 0;
  while (cursor !== null && cursor !== undefined && depth < MAX_CAUSE_CHAIN_DEPTH) {
    if (typeof cursor === 'object' && hasCode(cursor)) return cursor;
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
 * Foreign-key violation (23503). T1.4 (storeStage) uses this to detect a
 * concurrent DELETE of the documents row mid-storeStage (EC-3 absorbed):
 * the FK on chunks.document_id raises 23503 → caller (storeStage) catches,
 * ROLLBACKs, and returns `{aborted: true}` sentinel.
 */
export function isForeignKeyViolation(err: unknown, constraintName: string): boolean {
  const pg = unwrapPgError(err);
  if (pg === undefined) return false;
  return pg.code === '23503' && pg.constraint === constraintName;
}
