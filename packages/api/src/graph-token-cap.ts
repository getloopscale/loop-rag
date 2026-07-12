/**
 * ROADMAP-v6 M1 — fail-fast parse for the graph token-ceiling env vars
 * (`LOOPKNOWLEDGE_GRAPH_REPORTS_TOKEN_CAP`, `LOOPKNOWLEDGE_GRAPH_EXTRACTION_TOKEN_CAP`).
 *
 * A typo must NEVER silently disable the fail-closed cost ceiling (the v5 M1 review
 * bug). Unset/empty → undefined (no cap). 0 → cap of 0 (generate/extract nothing).
 * Any non-finite or negative value THROWS at boot so the operator fixes it (Rule 8).
 */
/**
 * ROADMAP-v6 M3 — a lenient boolean env flag: accepts both `true` and `1` (operators write
 * either), so a documented `LOOPKNOWLEDGE_GRAPH_EXTRACTION_LLM=1` is never silently ignored and the wrong
 * extractor selected. Anything else (unset, empty, `false`, `0`) is false.
 */
export function isEnvFlagTrue(raw: string | undefined): boolean {
  return raw === 'true' || raw === '1';
}

export function parseTokenCap(raw: string | undefined, envName: string): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const parsed = Number(raw);
  // A token count is a non-negative INTEGER; a fractional cap is nonsensical for the
  // `tokensUsed >= cap` comparison, so reject it fail-fast rather than accept it.
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`[worker] invalid ${envName}='${raw}': must be a non-negative integer (parsed: ${parsed}).`);
  }
  return parsed;
}
