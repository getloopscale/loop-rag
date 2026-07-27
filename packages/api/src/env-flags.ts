/**
 * Fail-fast env-var parsing for the worker's boot-time configuration.
 *
 * Named for what it holds, not for what it used to hold: ROADMAP-v9 M2 (ADR 0009)
 * removed the GraphRAG token-ceiling parser this module was originally named after.
 * A file whose name describes a helper it no longer contains is the leak
 * `.claude/rules/architecture.md` § 6 names, so it was renamed rather than left with
 * a stale identity.
 */

/**
 * A lenient boolean env flag: accepts both `true` and `1` (operators write either), so
 * a documented `=1` is never silently ignored. Anything else (unset, empty, `false`,
 * `0`, `True`) is false.
 */
export function isEnvFlagTrue(raw: string | undefined): boolean {
  return raw === 'true' || raw === '1';
}

/**
 * Fail-fast parse for `LOOPKNOWLEDGE_INGEST_BATCH_SIZE` (the pg-boss WorkOption batchSize).
 * Unset/empty → 1 (the sequential default — no behavior change). A batchSize is a POSITIVE
 * integer (≥ 1); 0, negative, fractional, or non-numeric THROWS at boot so a typo cannot
 * silently change ingest concurrency (Rule 8).
 */
export function parseBatchSize(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 1;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`[worker] invalid LOOPKNOWLEDGE_INGEST_BATCH_SIZE='${raw}': must be a positive integer ≥ 1 (parsed: ${parsed}).`);
  }
  return parsed;
}
