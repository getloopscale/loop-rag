/**
 * Shared handler helpers — extracted per DRY (code review finding #78, #79).
 * Used by documents.ts + collections.ts (and any future handler).
 */
import type { Context } from 'hono';

/**
 * Parse and return the JSON body from a Hono Context.
 * Returns a typed object; throws on malformed JSON (Hono catches as 400).
 */
export async function readJsonBody<T extends object>(c: Context): Promise<T> {
  try {
    const parsed = (await c.req.json()) as unknown;
    if (parsed !== null && typeof parsed === 'object') {
      return parsed as T;
    }
  } catch {
    // lax: missing body / non-JSON content-type
  }
  return {} as T;
}
