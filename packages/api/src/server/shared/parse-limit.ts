/**
 * R4.1.7 T2.1 / EC-2 — shared parseLimit utility (DRY extraction).
 *
 * Third handler (chunks) needing limit parsing triggers Rule of 3 extraction.
 * Previously duplicated in webhooks.ts. Now shared across all handlers.
 */

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export function parseLimit(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_LIMIT;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_LIMIT;
  return Math.min(n, MAX_LIMIT);
}
