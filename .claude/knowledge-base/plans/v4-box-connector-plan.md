---
slug: v4-box-connector
created_at: 2026-07-10
goal: Add a Box connector (OAuth2-refresh) that syncs text/markdown files from the account into a collection, proven end-to-end without live Box credentials.
roadmap: ROADMAP-v4.md
milestone: M4
---

# Plan — Box connector (ROADMAP-v4 M4 — enterprise file source)

## Context

ROADMAP-v4 M4 adds Box (enterprise file source, stretch). Box is OAuth2-refresh with a ROTATING refresh_token — the exact axis the shared `OAuthTokenService` handles (M12), the same as Dropbox (M0). The connector reuses the M12 framework + the Dropbox OAuth-refresh trio (descriptor + refresher + dedicated token service) + the GitHub folder-walk file listing + the shared `mimeFromName`. Scope: **text/markdown files** from the account (recursive folder walk), full sweep + sha-dedup (S3 model). Box file id is the stable identity.

## Goal

Ship a `box` `Connector` (descriptor + adapter + raw-fetch client + token refresher + worker dispatch + connect route) that discovers text/markdown files (recursive folder items) and fetches file text (download → fileToText), syncing via the existing idempotent path — such that the full connector test lane is green WITHOUT live Box credentials.

**Single observable metric:** `pnpm --filter @usetheo/rag-api test` exits 0 with new Box unit + sync + contract tests passing (hermetic: fake client / injected fetch), AND the Box PG isolation test passes with `THEORAG_PG_URI` (skips otherwise) — zero live Box env.

## Baseline Context

### Files that will be touched

| File | LoC today | Last touch | Role |
|---|---|---|---|
| `packages/core/src/domain/connectors/connector.ts` | ~300 | v4 M3 | ADD `boxDescriptor` (OAuth2-refresh). |
| `packages/api/src/server/connectors/box-connector.ts` | (NEW) | — | `createBoxConnector(client)` + `BoxClient` port + `BoxApiError` (mirror dropbox-connector). |
| `packages/api/src/server/connectors/box-client.ts` | (NEW) | — | `createBoxClient({accessToken, fetchImpl?})` — recursive folder walk + download. |
| `packages/api/src/server/connectors/box-token-refresher.ts` | (NEW) | — | `createBoxTokenRefresher({clientId,clientSecret,fetchImpl?})` (rotating refresh_token, mirror dropbox-token-refresher). |
| `packages/api/src/worker.ts` | (dispatch) | v4 M3 | ADD `box` builder + factory branch + dedicated `box` token service (rotating refresh, like Dropbox). |
| `packages/api/src/server/handlers/connectors.ts` | (routes) | v4 M3 | ADD `POST /v1/connectors/box/connect` (mirror dropbox route). |
| `packages/api/src/server/connectors/connector-sync.test.ts` | (sync) | v4 M3 | ADD a Box branch. |
| `packages/api/tests/contract/connectors.contract.test.ts` | (contract) | v4 M3 | ADD Box connect cases. |
| `packages/api/tests/integration/box-connector-isolation-pg.integration.test.ts` | (NEW) | — | PG isolation + encryption-at-rest. |
| `CHANGELOG.md` | — | — | `### Added` entry (ROADMAP-v4 M4). |

### Current callers / dependents

- The `Connector` port + `syncConnection` + `resolveIngest` + vault + `OAuthTokenService` — reused UNCHANGED.
- The shared `OAuthTokenService` handles Box's ROTATING refresh_token (persists the updated credential on refresh — the M12 rotation path, proven by Dropbox/MS365).
- `mimeFromName` (v4 M2 shared helper) + `fileToText` — reused.
- The `connections` table — provider-agnostic; NO migration.

### Domain glossary

- **rotating refresh_token** — Box issues a NEW refresh_token on every refresh; the shared token service persists it (M12 rotation path).
- **folder walk** — Box has no single recursive listing; the client walks `/2.0/folders/{id}/items` from root, recursing into subfolders.
- **external_id** — the Box file `id` (stable across rename/move) — the per-file identity.

### Architecture boundaries affected

DIP preserved: the domain declares the descriptor; Box HTTP lives only in `box-client.ts`. Model-B isolation + Rule-8 secret handling (refresh_token encrypted, never echoed; rag:write; 503 fail-closed).

## Prior Art & Related Work

- **OAuth2-refresh trio template:** `packages/api/src/server/connectors/dropbox-connector.ts` + `dropbox-token-refresher.ts` (M0) — descriptor + refresher + dedicated token service + raw fetch.
- **Folder-walk file listing template:** `packages/api/src/server/connectors/github-connector.ts` (M2) — enumerate files, filter by `mimeFromName`, download → fileToText.
- **Descriptor prior art:** `.claude/knowledge-base/references/nango/packages/providers/providers.yaml` (Box OAuth endpoints + rotating refresh).

## ADRs

### ADR-1 — Reuse the shared OAuthTokenService (Box is clean OAuth2-refresh, unlike Salesforce)

**Decision:** `box` is `authMode:'oauth2'`; a dedicated `BoxTokenRefresher` + Box `OAuthTokenService` (like Dropbox); the shared service handles the rotating refresh_token.
**Rejected alternative — config axis + internal refresh (like Salesforce M3):** rejected — Box has a FIXED API base (`api.box.com`), so unlike Salesforce it fits the shared bare-access-token material cleanly; reusing the shared service (with its refresh-margin + rotation-persist logic) is the correct, DRY choice.

### ADR-2 — Raw `fetch` client + recursive folder walk + full-sweep sha-dedup (NOT the `box-node-sdk`)

**Decision:** `box-client.ts` calls the Box REST API via stdlib `fetch` (injectable); `listFiles` walks `/2.0/folders/{id}/items` recursively; full sweep relies on the M11 sha-dedup (no delta cursor).
**Rejected alternatives:** (a) the `box-node-sdk` — heavy tree for ~2 REST calls (parsimony rung 2/4; injectable fetch gives hermetic tests — Dropbox precedent, zero new dep); (b) a Box-events delta cursor — the sha-dedup covers unchanged files cheaply (S3 ADR-2). Deletions are a documented follow-up (like S3).

## Dependencies

**No new runtime or dev dependencies** (ADR-2).

| Package | Version | Change | Rule-9 justification |
|---|---|---|---|
| (none) | — | no dependency added | Box REST via stdlib fetch; `box-node-sdk` is the rejected heavyweight alternative (ADR-2). |

## Dependency Graph

```
Phase 1 (adapter, TDD unit)     →  Phase 2 (wiring + contract)         →  Phase 3 (isolation + integration)
  T1.1 boxDescriptor ─┐
  T1.2 connector+client ┼─ hermetic  →  T2.1 worker dispatch  →  T3.1 PG isolation
  T1.3 token refresher ┘                 T2.2 connect route      T3.2 full-gate + CHANGELOG
                                         T2.3 sync-lifecycle
```

## Phase 1 — Box adapter (descriptor + connector + client + token refresher)

### T1.1 — `boxDescriptor`

#### Why this step
Declarative OAuth2-refresh descriptor for Box, mirroring `dropboxDescriptor`.

#### Files to edit
- `packages/core/src/domain/connectors/connector.ts` — add `boxDescriptor`.
- `packages/core/src/domain/connectors/connector.test.ts` — RED assertion.

#### TDD
- RED `test_box_descriptor_is_oauth2_refresh`: asserts `boxDescriptor.authMode === 'oauth2'`, `authorizationUrl` contains `account.box.com`, `tokenUrl` contains `box.com/oauth2/token`, `authorizeParams.accessType === 'offline'`.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_box_descriptor_is_oauth2_refresh` asserts the four field values via `expect`.

#### DoD
- `pnpm --filter @usetheo/rag test connector` exits 0; typecheck + lint clean.

### T1.2 — `BoxClient` port + `createBoxConnector` + `createBoxClient`

#### Why this step
The adapter implements the `Connector` port over a `BoxClient` port (hermetic-testable); the client walks folders + downloads via raw fetch (injectable). `discover` full-sweeps text files; `fetch` downloads → fileToText. Rationale: mirror Dropbox (connector shape) + GitHub (folder walk + mimeFromName).

#### Files to edit
- `packages/api/src/server/connectors/box-connector.ts` (NEW) — `BoxClient` port (`listFiles()`/`download(id)`), `createBoxConnector`, `BoxApiError`.
- `packages/api/src/server/connectors/box-client.ts` (NEW) — `createBoxClient({accessToken, fetchImpl?})` (recursive folder walk + content download).
- `packages/api/src/server/connectors/box-connector.test.ts` (NEW) — RED cases (fake client).
- `packages/api/src/server/connectors/box-client.test.ts` (NEW) — RED cases (injected fetch).

#### TDD
- RED `test_discover_lists_text_files`: fake `listFiles`→[{id:'f1', name:'readme.txt'}]; `discover()` yields SourceRef `externalId==='f1'`, `mimeType==='text/plain'`, `nextCursor===''`.
- RED `test_unsupported_extension_is_skipped`: a `.png` file → skipped.
- RED `test_fetch_downloads_and_converts_to_text`: `fetch(ref)` returns the client's downloaded text.
- RED `test_client_walks_folders_recursively` (injected fetch): `createBoxClient.listFiles` walks `/2.0/folders/0/items`, recurses into a subfolder, returns files from both; a 429 maps to a typed `BoxApiError` (status 429).

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_discover_lists_text_files` asserts externalId/mimeType/cursor.
- `test_client_walks_folders_recursively` asserts files from root + subfolder are returned and a 429 throws `BoxApiError`.

#### DoD
- `pnpm --filter @usetheo/rag-api test box` exits 0; typecheck + lint clean.

### T1.3 — `createBoxTokenRefresher` (rotating refresh_token)

#### Why this step
Box refresh is `POST /oauth2/token` (grant_type=refresh_token) returning a NEW access_token AND a NEW refresh_token (rotation); the shared token service persists the rotated credential. Rationale: mirror `dropbox-token-refresher.ts`, but RETURN the rotated refresh_token.

#### Files to edit
- `packages/api/src/server/connectors/box-token-refresher.ts` (NEW).
- `packages/api/src/server/connectors/box-token-refresher.test.ts` (NEW).

#### TDD
- RED `test_refresh_returns_rotated_refresh_token`: a 200 `{access_token, refresh_token:'rt2', expires_in:3600}` → `{accessToken, expiresAt, refreshToken:'rt2'}` (rotation surfaced).
- RED `test_refresh_invalid_grant_raises_OAuthRevokedError`: a 400 `{error:'invalid_grant'}` → throws `OAuthRevokedError` with `nextStatus==='revoked'`.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_refresh_returns_rotated_refresh_token` asserts the rotated `refreshToken` is returned.
- `test_refresh_invalid_grant_raises_OAuthRevokedError` asserts the thrown type + `nextStatus`.

#### DoD
- `pnpm --filter @usetheo/rag-api test box-token` exits 0; typecheck + lint clean.

## Phase 2 — Wiring (worker dispatch + connect route + sync lifecycle)

### T2.1 — Worker dispatch (builder + factory + dedicated token service)

#### Why this step
Register `box` so a connection builds a `BoxConnector` and resolves via a dedicated Box token service (rotating refresh). Rationale: mirror the Dropbox dispatch (dedicated refresher + service).

#### Files to edit
- `packages/api/src/worker.ts` — add `box` to `ConnectorBuilderSet` + factory branch + `bootWorker` builder + a `box` token-service branch (env BOX_OAUTH_CLIENT_ID/SECRET).
- `packages/api/src/worker-boot.test.ts` — RED cases.

#### TDD
- RED `test_factory_builds_box_connector`: `buildConnectorFactory(builders)('box', tok).providerId === 'box'`.
- RED `test_token_service_resolves_box`: `buildTokenServiceFor({..., box})('box')` returns the Box service (not undefined, not the wrong provider).

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_factory_builds_box_connector` asserts `providerId === 'box'`.
- `test_token_service_resolves_box` asserts a defined Box `OAuthTokenService` is returned.

#### DoD
- `pnpm --filter @usetheo/rag-api test worker` exits 0; typecheck + lint clean.

### T2.2 — `POST /v1/connectors/box/connect`

#### Why this step
Create a Box connection (refresh_token, encrypted, no-token-in-body, 503 fail-closed, rag:write). Rationale: mirror the Dropbox connect route.

#### Files to edit
- `packages/api/src/server/handlers/connectors.ts` — add the Box connect route.
- `packages/api/tests/contract/connectors.contract.test.ts` — RED cases.

#### TDD
- RED `test_box_connect_requires_write_scope`: read-only key → 403.
- RED `test_box_connect_missing_refresh_token_is_422`: empty refresh_token → 422.
- RED `test_box_connect_persists_encrypted_and_returns_no_token`: 201, no token in body, ciphertext excludes plaintext.
- RED `test_box_connect_fails_closed_without_vault_503`: no vault → 503.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
- Vault unconfigured → 503 `connector_vault_unconfigured`.

#### Acceptance criteria
- The four RED cases assert 403 / 422 / (201 + no-token + ciphertext-excludes-plaintext) / 503.

#### DoD
- `pnpm --filter @usetheo/rag-api test connectors.contract` exits 0; typecheck + lint clean.

### T2.3 — Box sync lifecycle (fake client + real vault)

#### Why this step
Prove the end-to-end sync (decrypt → refresh → discover → fetch → idempotent ingest → status active), incl. version bump on change. Rationale: mirror the Dropbox/GitHub sync cases.

#### Files to edit
- `packages/api/src/server/connectors/connector-sync.test.ts` — add a Box branch + cases.

#### TDD
- RED `test_box_sync_ingests_each_file_with_external_id`: 2 files → `ingested===2`, each external_id present, status `active`.
- RED `test_box_resync_unchanged_is_noop_changed_bumps_version`: re-sweep same file unchanged → no bump; changed → `bumped===1`.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
- Token revoked (fake refresher throws `OAuthRevokedError`) → status `revoked`, sync skipped.

#### Acceptance criteria
- The two RED cases assert `ingested===2`; `bumped===1` + version 2. The failure case asserts status `revoked`.

#### DoD
- `pnpm --filter @usetheo/rag-api test connector-sync` exits 0; typecheck + lint clean.

## Phase 3 — Isolation + Integration Validation

### T3.1 — Box PG isolation + encryption-at-rest

#### Why this step
Prove Model-B tenancy against real Postgres: a `box` connection is workspace-scoped, the refresh_token encrypted at rest. Rationale: mirror the Dropbox isolation test; gated on `THEORAG_PG_URI`.

#### Files to edit
- `packages/api/tests/integration/box-connector-isolation-pg.integration.test.ts` (NEW).

#### TDD
- RED `test_box_connection_is_workspace_scoped`: a `box` connection for `default` readable by `default`, undefined for `ws_b`; the stored credentials column excludes the plaintext refresh_token. Skips without `THEORAG_PG_URI`.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
(none — the test reads a stable DB state; no external provider I/O)

#### Acceptance criteria
- `test_box_connection_is_workspace_scoped` asserts owner-read defined, cross-tenant-read undefined, plaintext token absent; skips cleanly without `THEORAG_PG_URI`.

#### DoD
- `pnpm --filter @usetheo/rag-api test:integration box` passes with `THEORAG_PG_URI`, skips without.

### T3.2 — Integration Validation (full gate chain)

#### Why this step
The connector is not done until the full chain is green + CHANGELOG records it.

#### Files to edit
- `CHANGELOG.md` — `### Added` entry (ROADMAP-v4 M4 Box).

#### TDD
- No new unit; aggregate gate.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `pnpm --filter @usetheo/rag test` + `pnpm --filter @usetheo/rag-api test` each exit 0.
- typecheck + lint (both packages) exit 0; `pnpm --filter @usetheo/rag-api test:integration` Box isolation passes with `THEORAG_PG_URI` (or skips).
- `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}.

#### DoD
- All gates green; CHANGELOG updated; `/review` = READY_TO_MERGE.

## Coverage Matrix

| Goal claim / element | Task(s) |
|---|---|
| Box descriptor (OAuth2-refresh) | T1.1 |
| Discover text files (folder walk) | T1.2, T2.3 |
| Fetch file → text | T1.2 |
| Raw-fetch client, zero new dep | T1.2, ADR-2, Dependencies |
| Rotating refresh + shared token service | T1.3, T2.1, ADR-1 |
| Connect route (scope, no-token, encrypted, 503) | T2.2 |
| Idempotent sweep (no-op / version bump) | T2.3 |
| Model-B isolation + encryption at rest | T3.1 |
| 100% functional WITHOUT live creds | all tests hermetic; T3.2 |
| Full-chain green | T3.2 |

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| File DELETIONS not propagated (full-sweep, no events cursor) | MEDIUM | Documented follow-up like S3; sha-dedup keeps unchanged files cheap. | plan |
| Deep folder trees → many folder-item calls (latency) | MEDIUM | The walk paginates per folder + filters text files; a client test covers the recursive walk. | plan |
| Rotating refresh_token not persisted → next sync fails | HIGH | The shared OAuthTokenService persists the rotated credential (M12 path, proven by Dropbox/MS365); the refresher RETURNS the rotated token (tested). | plan |
| Box 429 rate limits | MEDIUM | Typed `BoxApiError`; the full sweep restarts next run (no cursor to corrupt); a client test asserts 429 mapping. | plan |

## Unresolved Questions

(none — every decision is resolved at plan time)

## Failure scenarios

External I/O = the Box REST API (via injected `fetch`) + Postgres (integration only). Scenarios:
- **Token revoked (invalid_grant)** → `OAuthRevokedError`, status → `revoked`, skip (fail-closed) — T1.3.
- **Box 429/5xx** → typed `BoxApiError`; full sweep restarts next run — T1.2.
- **A file vanished mid-walk** → per-source skip (reused sync behavior) — T2.3.
- **Vault unconfigured** → connect route 503 — T2.2.

## Global Definition of Done

- All Phase 1–3 task DoD met.
- `pnpm --filter @usetheo/rag test` + `pnpm --filter @usetheo/rag-api test` exit 0; typecheck + lint (both) exit 0.
- `pnpm --filter @usetheo/rag-api test:integration` Box isolation passes with `THEORAG_PG_URI` (skips without) — zero live Box env.
- File-size budget: each new file < 250 LoC.
- CHANGELOG `### Added` entry (ROADMAP-v4 M4).
- `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; `/review` = READY_TO_MERGE.
- No new dependency (ADR-2).
