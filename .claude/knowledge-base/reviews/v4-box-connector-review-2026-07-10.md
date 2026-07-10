# Review: v4-box-connector (ROADMAP-v4 M4)
**Date:** 2026-07-10 · **Verdict:** READY_TO_MERGE
**Findings:** 2 BLOCKER (1 false-positive-verified, 1 fixed), 2 HIGH (accepted+documented), 3 MEDIUM (2 fixed, 1 accepted), LOW accepted.
## Disagreement protocol — verified
| # | Sev | Finding | Resolution |
|---|---|---|---|
| F1 | BLOCKER | "OR pagination causes premature exit (999 of 2000)" | Premise FALSE — Box returns FULL pages until the last. Simplified to canonical `entries.length < pageLimit` break (clearer) + multi-page test. |
| F2 | BLOCKER | no multi-page pagination test | FIXED — `test_client_paginates_a_folder_across_offset_pages` (pageLimit injectable). |
| F5 | MEDIUM | recursive walk stack overflow (deep tree) | FIXED — converted to ITERATIVE BFS queue (no recursion). |
| F6 | MEDIUM | rotating-refresh persistence untested e2e | FIXED — `test_box_rotated_refresh_token_is_persisted` (asserts the DB credential holds the rotated token). |
| F3 | HIGH | error message includes refresh response body | Accepted — a FAILED-refresh body is an error description (never the token); consistent with Dropbox (Rule-8 diagnostic). |
| F4 | HIGH | 302 download redirect untested | Accepted+documented — Box's 302 Location is a self-authenticating pre-signed URL; fetch follows it (comment added). Injected-fetch can't exercise real redirect-following. |
| F9 | LOW | 401 vs 429 not distinguished | Accepted — full-sweep (no cursor to corrupt); the shared sync handles error status. |
## Agreed correct
Descriptor OAuth2-refresh; dedicated Box token service (not fallback); rotating refresh surfaced; security (encrypted/never-echoed/503/rag:write); DIP/reuse (shared OAuthTokenService, mimeFromName, fileToText); zero dep.
## Gates: api 1261 pass, core 724 pass; typecheck 0; lint 0; PG isolation real Postgres; /code-quality PASS.
## Handoff: READY_TO_MERGE. Zero live Box credentials required.
