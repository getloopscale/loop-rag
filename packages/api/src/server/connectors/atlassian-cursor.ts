/**
 * M18 — the shared Atlassian `{since}` watermark cursor codec.
 *
 * Both the Confluence and Jira connectors store a single `lastModified` / `updated`
 * watermark as a JSON `{since: "<rfc3339>"}` cursor (M14 cursor-map shape). Defined ONCE
 * here (DRY — the cursor contract is shared knowledge). `parseSince` is defensive: an
 * empty / unparseable / non-object / non-string cursor → `undefined` (first sync). It ALSO
 * validates the RFC3339 shape before returning — the watermark is interpolated into a CQL /
 * JQL query string, so a stray value that does not look like a timestamp is rejected
 * (defense-in-depth against a corrupted cursor ever becoming a query-injection vector; the
 * cursor is server-written today, but the guard makes the trust boundary explicit).
 */

// A pragmatic RFC3339 / ISO-8601 timestamp shape (date, optional time + zone). Not a full
// calendar validator — enough to reject anything a CQL/JQL predicate should never see.
const RFC3339_SHAPE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/** Parse a `{since}` cursor to a validated RFC3339 watermark, or `undefined` (first sync). */
export function parseSince(cursor: string | undefined): string | undefined {
  if (cursor === undefined || cursor === '') return undefined;
  try {
    const parsed: unknown = JSON.parse(cursor);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const since = (parsed as Record<string, unknown>)['since'];
      if (typeof since === 'string' && RFC3339_SHAPE.test(since)) return since;
    }
  } catch {
    /* fall through to first-sync */
  }
  return undefined;
}
