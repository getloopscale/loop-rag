/**
 * r4-api-error-handling T0.1 — pure mapping from a Postgres error to an HTTP
 * response shape, for the global `app.onError` safety net (ADR D1/D2).
 *
 * Maps ONLY the declared SQLSTATE classes; any other code (or a
 * non-Postgres error) returns `null` so the caller re-throws to Hono's default
 * 500 (KISS/YAGNI — D2). This is a COMPLEMENT to the per-handler PG catches in
 * `documents.ts` (which return early and never reach onError).
 */
import { isConnectionLost, pgErrorCode } from './pg-errors.js';

export interface PgErrorHttp {
  readonly status: 409 | 422 | 503;
  // `detail` matches the dominant handler convention (incl. the sibling 503
  // EmbedderError/RetrieverError path in shared/handler-errors usage).
  readonly body: { readonly error: string; readonly detail: string };
  readonly headers?: Readonly<Record<string, string>>;
}

/** The connection broke, the server has no room for another, or it is starting or stopping (#555). */
const CONNECTION_LOST = /^(08|53|57P0)/;

const TRY_AGAIN: PgErrorHttp = {
  status: 503,
  body: { error: 'transient_db_error', detail: 'the database was busy; retry the request' },
  headers: { 'Retry-After': '1' },
};

/**
 * @returns the HTTP mapping for a mapped PG error, or `null` when `err` is not
 * one of the mapped Postgres classes (caller should re-throw → 500).
 */
export function mapPgError(err: unknown): PgErrorHttp | null {
  const code = pgErrorCode(err);
  if ((code !== undefined && CONNECTION_LOST.test(code)) || isConnectionLost(err)) return TRY_AGAIN;
  switch (code) {
    case '23505': // unique_violation
      return { status: 409, body: { error: 'conflict', detail: 'unique constraint violation' } };
    case '23503': // foreign_key_violation
      return { status: 422, body: { error: 'foreign_key_violation', detail: 'a referenced row does not exist' } };
    case '22021': // character_not_in_repertoire
    case '22P05': // untranslatable_character, in a jsonb value
      return { status: 422, body: { error: 'invalid_text', detail: 'a field has a null character (U+0000), which cannot be stored' } };
    case '40001': // serialization_failure
    case '40P01': // deadlock_detected
      return TRY_AGAIN;
    default:
      return null;
  }
}
