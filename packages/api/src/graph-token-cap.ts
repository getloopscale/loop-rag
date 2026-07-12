/**
 * ROADMAP-v6 M1 — fail-fast parse for the graph token-ceiling env vars
 * (`LOOPKNOWLEDGE_GRAPH_REPORTS_TOKEN_CAP`, `LOOPKNOWLEDGE_GRAPH_EXTRACTION_TOKEN_CAP`).
 *
 * A typo must NEVER silently disable the fail-closed cost ceiling (the v5 M1 review
 * bug). Unset/empty → undefined (no cap). 0 → cap of 0 (generate/extract nothing).
 * Any non-finite or negative value THROWS at boot so the operator fixes it (Rule 8).
 */
export function parseTokenCap(raw: string | undefined, envName: string): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`[worker] invalid ${envName}='${raw}': must be a finite number >= 0 (parsed: ${parsed}).`);
  }
  return parsed;
}
