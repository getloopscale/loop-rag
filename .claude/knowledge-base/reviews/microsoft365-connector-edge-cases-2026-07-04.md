# Edge Case Review — microsoft365-connector (M14)

Date: 2026-07-04
Tasks analyzed: 8 (T1.1, T1.2, T2.1, T3.1, T4.1, T4.2, T5.1)
Cases found: 8 (EDGE: 3, NEGATIVE: 5 | MUST FIX: 2, SHOULD TEST: 4, DOCUMENT: 2)

## MUST FIX

### EC-1: composite `externalId` split must use the FIRST colon, not `split(':')`
- **Affected task:** T3.1 (`fetch` splits `"{driveId}:{itemId}"`)
- **Kind:** NEGATIVE (malformed parse)
- **Family:** Format
- **Scenario:** Graph `driveItem.id` and SharePoint `drive.id` are opaque provider strings. If an item id (or a SharePoint composite drive id) contains a `:`, `externalId.split(':')` yields >2 segments and `fetch` addresses the wrong `driveId`/`itemId` → download fails or hits the wrong drive.
- **Impact:** wrong-item fetch / 404 on otherwise-valid items; silent for ids without a colon (passes tests, fails in prod).
- **Suggested fix:** split on the FIRST colon only: `const i = externalId.indexOf(':'); const driveId = externalId.slice(0, i); const itemId = externalId.slice(i + 1);` — driveId (from `/drives` enumeration) is colon-free; the itemId absorbs any remaining colons. Add a unit test with an itemId containing `:`.

### EC-2: `discover` must skip non-`file` items (folders) — they have no `file.mimeType`
- **Affected task:** T3.1 (`discover` maps delta items → SourceRef)
- **Kind:** NEGATIVE (invalid input for the fetch contract)
- **Family:** Format
- **Scenario:** a delta feed returns folders (`folder` facet, no `file` facet) alongside files. The plan says "skip MIME ∉ SUPPORTED_MIMES", but a folder has NO `file.mimeType` — `ref.mimeType` is undefined → `fetch`→`fileToText(buf, undefined, ...)` throws `FileParseError`, or the folder is emitted as a spurious source.
- **Impact:** folders ingested as failed documents / thrown parse errors mid-sync.
- **Suggested fix:** in discover, emit a SourceRef ONLY for items with a `file` facet AND a supported `file.mimeType`; skip folders and unsupported types (and `deleted` items still map to removed=true regardless of facet). Add a unit test with a folder item → not emitted.

## SHOULD TEST

### EC-3: a malformed / non-JSON stored cursor must fall back to first-sync, not throw
- **Affected task:** T3.1 (`discover` parses the `{driveId: deltaLink}` JSON cursor)
- **Kind:** NEGATIVE
- **Suggested test:** `test_discover_treats_unparseable_cursor_as_first_sync` — a cursor of `"not-json"` (corruption / a legacy cursor) → discover does NOT throw; it re-enumerates all drives full (empty-cursor path) and returns a fresh JSON cursor. Assert no throw + full enumeration.

### EC-4: `Retry-After` as an HTTP-date (not integer seconds) must not break backoff
- **Affected task:** T2.1 (`Microsoft365ApiError.retryAfter` parse)
- **Kind:** NEGATIVE
- **Suggested test:** `test_retry_after_httpdate_falls_back_to_default` — a 429 with `Retry-After: Wed, 21 Oct 2026 07:28:00 GMT` → `retryAfter` parses to a sensible default (e.g. a fixed backoff) rather than `NaN`. Assert the typed error carries a numeric fallback backoff.

### EC-5: empty delta / zero drives — discover emits nothing but still returns a valid cursor
- **Affected task:** T3.1
- **Kind:** EDGE (empty-but-valid)
- **Suggested test:** `test_discover_empty_drives_and_empty_delta` — `listDrives()` returns `[]` (no OneDrive, no site access) → discover emits zero sources + cursor `{}`; a drive whose delta `value` is `[]` → no sources for it but its deltaLink is recorded. Assert cursor advances (no crash, sync marks active).

### EC-6: token endpoint 200 with no `access_token` must throw (parity with Google)
- **Affected task:** T1.1
- **Kind:** NEGATIVE
- **Suggested test:** `test_ms_refresher_missing_access_token_throws` — a 200 body `{expires_in:3599}` (no access_token) → `OAuthRevokedError('...','error')`, not a silent `accessToken: undefined`. Mirrors `google-token-refresher.ts:32`.

## DOCUMENT

### EC-7: per-drive delta accumulates a full page-set in memory
- **Kind:** EDGE
- **Accepted risk:** `client.delta` follows `@odata.nextLink` and returns the concatenated items for one drive before the connector streams them — the same array-return shape as the M12 Google `listChanges`. For a single drive with a very large change-set this holds one page-set in memory; the SYNC still processes sources one-at-a-time (the memory bound that matters for ingest). Streaming the delta as an AsyncIterable is a future optimization, not an M14 blocker (consistent with the M12/M13 precedent). Note in the plan.

### EC-8: `tokenServiceFor(providerId)` for an unknown provider defaults to the never-refresh path
- **Kind:** NEGATIVE
- **Accepted risk:** a connection whose `provider_id` is not in the map (future provider / corruption) routes to a default token service. For `notion` (no refresh, far-future expiry) this never refreshes; for a genuinely unknown provider it would attempt a Google refresh and fail-closed (`revoked`/`error`) — a safe failure, not a corruption. Document the default branch; a truly unknown provider is out of scope (only wired providers create connections).

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T1.1 | 0 | 1 | 0 | 1 | 0 |
| T1.2 | 0 | 0 | 0 | 0 | 1 |
| T2.1 | 0 | 1 | 0 | 1 | 0 |
| T3.1 | 3 | 2 | 2 | 2 | 1 |
| T4.x | 0 | 1 | 0 | 0 | 0 |

**Coverage check:** every I/O-boundary task (T1.1 Entra, T2.1 Graph, T3.1 connector, T5.1 sync) has both an EDGE and a NEGATIVE case. The 2 MUST FIX (composite-id split, skip folders) close the only silent-in-prod correctness holes.

**Verdict:** PLAN NEEDS ADJUSTMENT — absorb EC-1 (first-colon split) + EC-2 (skip non-`file` folders) into T3.1; fold EC-3/EC-4/EC-5/EC-6 into the T3.1/T2.1/T1.1 TDD; note EC-7/EC-8.
