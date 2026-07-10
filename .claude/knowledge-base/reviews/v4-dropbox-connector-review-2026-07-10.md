# Review: v4-dropbox-connector (ROADMAP-v4 M0)

**Date:** 2026-07-10
**Reviewers:** 2 independent lenses — (correctness/adversarial API) + (cross-validation/test-quality)
**Findings:** 0 BLOCKER, 2 HIGH (1 real→fixed, 1 false-positive→verified), 2 MEDIUM (fixed), 1 LOW (accepted)
**Verdict:** READY_TO_MERGE

## Disagreement protocol — verified, not voted

The correctness lens returned CLEAN + a HIGH docstring bug; the cross-validation lens returned FINDINGS with 3 "missing tests". Per honesty (Rule 3) each was verified against the tree:

- **Cross-val HIGH "T2.1 dispatch untested" — FALSE POSITIVE.** The agent grepped `worker.test.ts`; the Dropbox factory + token-service assertions live in `worker-boot.test.ts:210,239-241`. Verified present → not missing.
- Every other finding was verified real and fixed.

## Findings + resolution

| # | Lens | Severity | Finding | Resolution |
|---|---|---|---|---|
| F1 | correctness | HIGH→fixed | `dropbox-connector.ts` top docstring said "file id is the external_id" — contradicted the path-identity code | Docstring corrected to state path (`path_lower`) identity + the deletion rationale |
| F2 | cross-val | HIGH→fixed | T2.2 vault-unconfigured 503 had no Dropbox test | Added `test_dropbox_connect_fails_closed_without_vault_503` |
| F3 | cross-val | MEDIUM→fixed | `getLatestCursor` had no direct client HTTP test | Added `test_get_latest_cursor_calls_endpoint_and_returns_cursor` |
| F4 | cross-val | MEDIUM→fixed | Only 429 tested, not 5xx | Added `test_5xx_maps_to_typed_DropboxApiError` |
| F5 | cross-val | HIGH→verified | T2.1 dispatch "untested" | FALSE POSITIVE — covered in `worker-boot.test.ts` |
| F6 | correctness | LOW→accepted | Token-refresher error message includes the failed-refresh response body | Accepted — the body of a FAILED refresh is an error description (never the token); this is the Rule-8 "log with context" diagnostic, not a secret leak |

## What both lenses agreed on (verified correct)

- **Dropbox REST v2 usage correct:** list_folder / list_folder/continue / get_latest_cursor / content download (Dropbox-API-Arg header) — endpoints, bodies, headers all correct.
- **Path-identity sound:** deletions (path-only) propagate; `path_lower` is normalized; rename=delete+add documented trade-off.
- **Pagination safe:** `has_more` drain terminates (tested); no missed entries.
- **Error handling fail-safe:** typed `DropboxApiError`; cursor not advanced on failure (no data loss); `FileParseError`→`SourceUnavailableError(externalId,cause)` correct.
- **Security:** rag:write enforced; refresh_token encrypted before persist, never echoed; 503 fail-closed; token never logged; encryption-at-rest proven on real Postgres.
- **DIP/reuse:** zero provider SDK, zero new dependency; only the descriptor touches core; explicit dropbox token-service branch (no wrong-provider fallback).

## Quality gates (post-fix)

- Unit: connector 4, client 7 (incl. getLatestCursor + 5xx), refresher 2, descriptor 1.
- Wiring: worker-boot dispatch (factory + token service); contract 4 (encrypted/no-token, 422, 403, 503).
- Sync lifecycle 4 (ingest/version-bump/delete/revoked). PG isolation 1 (real Postgres).
- Full suites: **api 1192 pass, core 720 pass**; typecheck 0 errors (both); lint 0 errors (both); `/code-quality` PASS.

## Handoff

**READY_TO_MERGE.** All plan acceptance criteria are now test-backed; the adversarial-verified docstring bug + the 3 real test gaps are fixed; the "T2.1 untested" HIGH was a false positive (verified). Zero live Dropbox credentials required. Proceed to `/release`.
