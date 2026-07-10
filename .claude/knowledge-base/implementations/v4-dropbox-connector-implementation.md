# Implementation — Dropbox connector (ROADMAP-v4 M0)

**Plan:** `.claude/knowledge-base/plans/v4-dropbox-connector-plan.md` (SHIPPABLE 100)
**Result:** Dropbox connector shipped reusing the M12 framework; full test lane green WITHOUT live Dropbox creds.

## Tasks (TDD RED→GREEN, atomic commits)

| Task | What |
|---|---|
| T1.1 | `dropboxDescriptor` (OAuth2-refresh, `token_access_type=offline`). |
| T1.2 | `createDropboxConnector` (path-identity discover full/incremental + fetch→fileToText) + `createDropboxClient` (raw fetch, injectable, typed `DropboxApiError`, pagination). |
| T1.3 | `createDropboxTokenRefresher` (fetch OAuth2 refresh; `invalid_grant`→`OAuthRevokedError`). |
| T2.1 | Worker dispatch: `ConnectorBuilderSet.dropbox`, factory branch, explicit token-service branch, `bootWorker` composition (`DROPBOX_OAUTH_CLIENT_ID/SECRET`). |
| T2.2 | `POST /v1/connectors/dropbox/connect` (rag:write, encrypted, no-token-in-body, 503 fail-closed). |
| T2.3 | Sync lifecycle: ingest / no-op / version-bump / delete-on-removed / revoked→status. |
| T3.1 | PG isolation + encryption-at-rest (real Postgres). |
| T3.2 | Full gate chain + CHANGELOG. |

## Key design decisions

- **external_id = Dropbox path (path_lower), NOT file id.** Dropbox delta `deleted` entries carry only a path (no id) — a path-based identity is the only way deletions propagate. Trade-off: rename/move = delete+add (a moved file is a new source). Documented in code.
- **Raw `fetch` client, zero new dependency** (ADR-1). The official `dropbox` SDK is a heavy tree for ~4 REST calls; injectable `fetch` gives fully hermetic tests (docling-client precedent).
- **Everything reused unchanged:** the `Connector` port, credential vault, `OAuthTokenService`, sync worker, cursor persistence, `resolveIngest` (M11), the `connections` table (no migration).

## Wiring triad

- **Caller (a):** `buildConnectorFactory` dispatches `dropbox` → `createDropboxConnector`; `syncConnection` calls it. Connect route creates the connection.
- **Integration test (b):** `dropbox-connector-isolation-pg.integration.test.ts` (real Postgres) + `connector-sync.test.ts` Dropbox lifecycle.
- **Runtime metric (c):** sync `SyncResult` (ingested/bumped/deleted) + connection status transitions — the reused observable path.

## Evidence (100% functional, NO live Dropbox creds)

- Unit: dropbox-connector 4, dropbox-client 5, dropbox-token-refresher 2, descriptor 1.
- Wiring: worker-boot dispatch tests; contract 3 (encrypted/no-token, 422, 403).
- Sync lifecycle: 4 (ingest/version-bump/delete/revoked).
- PG isolation: 1 (real Postgres, encryption-at-rest).
- Full suites: **api 1189 pass, core 720 pass**; typecheck 0 errors (both); lint 0 errors (both); `/code-quality` PASS.
