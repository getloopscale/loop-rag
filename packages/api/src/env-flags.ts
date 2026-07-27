/**
 * Fail-fast env-var parsing for the worker's boot-time configuration.
 *
 * Named for what it holds, not for what it used to hold: ROADMAP-v9 M2 (ADR 0009)
 * removed the GraphRAG token-ceiling parser this module was originally named after.
 * A file whose name describes a helper it no longer contains is the leak
 * `.claude/rules/architecture.md` § 6 names, so it was renamed rather than left with
 * a stale identity.
 *
 * v9-M2 review round: the lenient boolean-flag helper went too. The plan kept it on the
 * premise that it "has non-graph callers", but measured against the base commit its only
 * three callers read a router flag and a graph-extraction flag — every one deleted by this
 * same milestone, so the premise was invalidated by the plan's own execution. The flags are
 * named in the CHANGELOG rather than here, because three contract sweeps assert that no
 * production source mentions them at all, and those guards are worth more than the detail.
 * `parseBatchSize` is the genuine survivor (it reads the ingest batch-size variable).
 */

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
