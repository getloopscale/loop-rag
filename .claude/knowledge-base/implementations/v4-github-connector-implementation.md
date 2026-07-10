# Implementation — GitHub connector (ROADMAP-v4 M2)

**Plan:** `.claude/knowledge-base/plans/v4-github-connector-plan.md` (SHIPPABLE 100)
**Result:** GitHub connector shipped on the api-key axis; full test lane green without live GitHub creds.

## Key design
- **api-key axis** (ADR-1): static token; `github` in `NON_OAUTH_PROVIDERS`; credential = encrypted `{token, repos}` config (S3 pattern).
- **Raw fetch, zero dep** (ADR-2): GitHub REST via stdlib fetch (injectable); full-sweep + M11 sha-dedup (no delta cursor).
- **external_id = `owner/repo:path`** (split on FIRST colon — a path may contain colons).
- **Shared `mimeFromName`** extracted at rule-of-three (Dropbox migrated); S3 keeps its own SUPERSET (images) — different knowledge, documented.

## Wiring triad
- Caller: `buildConnectorFactory` github branch → parses config → `createGithubConnector`.
- Integration: `github-connector-isolation-pg.integration.test.ts` (real Postgres) + `connector-sync.test.ts` github lifecycle.
- Runtime metric: sync `SyncResult` (ingested/bumped) + status.

## Review (adversarial + cross-val) — disagreement protocol
- **BLOCKER "Bearer auth wrong" → FALSE POSITIVE** (verified): GitHub's current docs use `Authorization: Bearer <token>` for PATs; the `token` prefix is legacy. Kept Bearer.
- **HIGH "truncated tree silently drops data" → FIXED**: `listPaths` now fails LOUD on `truncated:true` (Rule 8) + `test_truncated_tree_fails_loud`.
- **HIGH "S3 MIME not migrated (DRY)" → verified NOT a violation**: S3's set is a superset (images) — different requirement; documented in the shared helper.
- Added `test_429_maps_to_typed_GithubApiError` + `test_empty_repo_returns_no_paths`.

## Evidence (100% functional, NO live GitHub creds)
- Unit: connector 5, client 6 (incl. truncated/429/empty), descriptor 1.
- Wiring: worker-boot dispatch; contract 5 (encrypted/no-token, 422 token, 422 repos, 403, 503).
- Sync 2 (ingest / version bump). PG isolation 1 (real Postgres).
- Full suites: **api 1228 pass, core 722 pass**; typecheck 0 (both); lint 0 (both); `/code-quality` PASS.
