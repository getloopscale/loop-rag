/**
 * Shared handler helpers — extracted per DRY (code review finding #78, #79).
 * Used by documents.ts + collections.ts (and any future handler).
 */
import type { Context } from 'hono';
import type { ZodType } from 'zod';

/**
 * Parse and return the JSON body from a Hono Context.
 *
 * When a Zod `schema` is provided, the body is validated and unknown
 * fields are rejected (returns 422 on failure). Without a schema the
 * body is returned as-is for backward compatibility with existing callers.
 */
export async function readJsonBody<T extends object>(
  c: Context,
  schema?: ZodType<T>,
): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    // missing body / non-JSON content-type
    raw = {};
  }
  if (raw === null || typeof raw !== 'object') {
    raw = {};
  }

  if (schema === undefined) {
    return raw as T;
  }

  const result = schema.safeParse(raw);
  if (!result.success) {
    // Throw a ZodValidationError that the handler can catch (or let Hono
    // serialize as 500 — but callers should `.catch` and return 422).
    const err = new Error('Validation failed') as Error & { zodErrors: unknown };
    err.zodErrors = result.error.flatten();
    throw err;
  }
  return result.data;
}
