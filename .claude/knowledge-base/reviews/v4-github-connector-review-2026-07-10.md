# Review: v4-github-connector (ROADMAP-v4 M2)

**Date:** 2026-07-10
**Reviewers:** adversarial + cross-validation lens
**Findings:** 1 BLOCKER (false-positive, verified), 2 HIGH (1 fixed, 1 not-a-violation), 3 MEDIUM (fixed/accepted)
**Verdict:** READY_TO_MERGE

## Disagreement protocol — verified, not voted
| # | Severity | Finding | Resolution |
|---|---|---|---|
| F1 | BLOCKER | "Bearer auth wrong for PAT" | **FALSE POSITIVE** — GitHub's current REST docs use `Authorization: Bearer <token>` for PATs (`token` is legacy). Verified; kept Bearer. |
| F2 | HIGH | truncated tree silently drops files (large repos) | **FIXED** — `listPaths` fails LOUD on `truncated:true` (Rule 8) + `test_truncated_tree_fails_loud`. |
| F3 | HIGH | S3 MIME table not migrated (DRY) | **NOT a violation** — S3's set is a superset (image types for OCR); different knowledge, not the same. Documented in `mime-from-name.ts`. |
| F4 | MEDIUM | missing 429 / empty-repo tests | **FIXED** — added both. |
| F5 | MEDIUM | parseGithubConfig uses status 0 for validation errors | **Accepted** — consistent with `parseS3Config` (typed + caught). |
| F6 | LOW | GithubApiError lacks response-body context | Accepted — consistent with existing connectors. |

## Agreed correct (verified)
external_id first-colon split (tested), api-key wiring (NON_OAUTH, raw credential passed), full-sweep sha-dedup (S3 precedent), typed errors, security (token encrypted/never echoed/503 fail-closed/rag:write), Dropbox migration to shared helper (no behavior change).

## Quality gates (post-fix)
api 1228 pass, core 722 pass; typecheck 0 (both); lint 0 (both); PG isolation on real Postgres; `/code-quality` PASS.

## Handoff
READY_TO_MERGE. The adversarial-verified BLOCKER was a false positive (Bearer is current); the real HIGH (truncated tree) is fixed with fail-loud + test. Zero live GitHub credentials required.
