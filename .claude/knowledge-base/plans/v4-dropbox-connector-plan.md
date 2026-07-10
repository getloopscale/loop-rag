---
slug: v4-dropbox-connector
created_at: 2026-07-10
goal: Add a Dropbox connector reusing the M12 Connector framework so a workspace can sync Dropbox files into a collection with incremental cursor, proven end-to-end without live Dropbox credentials.
roadmap: ROADMAP-v4.md
milestone: M0
---

# Plan — Dropbox connector (ROADMAP-v4 M0 — complete the table-stakes 7)

## Context

ROADMAP-v4 (`ROADMAP-v4.md § M0`) opens the connector-catalogue continuation. Dropbox is the highest-demand
remaining table-stakes file source (`.claude/knowledge-base/competitive/rag-connectors-demand-2026-07-03.md` —
Dropbox 5/5 across segments). The M12 `Connector` framework (`packages/core/src/domain/connectors/connector.ts`)
is proven across 8 connectors on the OAuth2-refresh axis (Google Drive) — Dropbox reuses that axis exactly. The
only new code is a provider descriptor + an adapter + a raw-fetch client + a token refresher + dispatch wiring;
the vault, OAuth token service, sync worker, cursor persistence, and idempotent re-ingest are reused UNCHANGED.

## Goal

Ship a `dropbox` `Connector` (descriptor + adapter + client + token refresher + worker dispatch + connect route)
that discovers Dropbox files (full first sync + incremental `list_folder/continue` cursor), fetches file text,
and syncs via the existing idempotent path — such that the full connector test lane (unit + sync-integration +
contract + PG isolation) is green WITHOUT any live Dropbox OAuth credentials.

**Single observable metric:** `pnpm --filter @usetheo/rag-api test` exits 0 with new Dropbox unit + sync +
contract tests passing (hermetic, fake client / injected fetch), AND `pnpm --filter @usetheo/rag-api test:integration`
Dropbox isolation test passes when `THEORAG_PG_URI` is set (skips cleanly otherwise) — zero `DROPBOX_*` env required.

## Baseline Context

### Files that will be touched

| File | LoC today | Last touch | Role |
|---|---|---|---|
| `packages/core/src/domain/connectors/connector.ts` | 228 | connector milestones | Declarative descriptors (`googleDriveDescriptor`…). ADD `dropboxDescriptor`. |
| `packages/api/src/server/connectors/dropbox-connector.ts` | (NEW) | — | `createDropboxConnector(client)` implementing the `Connector` port (mirror `google-drive-connector.ts:57`). |
| `packages/api/src/server/connectors/dropbox-client.ts` | (NEW) | — | `createDropboxClient({accessToken, fetchImpl?})` — raw-fetch REST client behind the `DropboxClient` port. |
| `packages/api/src/server/connectors/dropbox-token-refresher.ts` | (NEW) | — | `createDropboxTokenRefresher({clientId,clientSecret,fetchImpl?})` implementing `TokenRefresher` (mirror `google-token-refresher.ts:18`). |
| `packages/api/src/worker.ts` | (dispatch) | connector milestones | ADD `dropbox` to `ConnectorBuilderSet` + `buildConnectorFactory` + `bootWorker` composition + token-service fallback. |
| `packages/api/src/server/handlers/connectors.ts` | (routes) | connector milestones | ADD `POST /v1/connectors/dropbox/connect` (mirror the google-drive route). |
| `packages/api/src/server/connectors/connector-sync.test.ts` | (sync tests) | connector milestones | ADD a Dropbox branch (sync lifecycle with fake client + real vault). |
| `packages/api/tests/contract/connectors.contract.test.ts` | (contract) | connector milestones | ADD Dropbox connect-route contract cases. |
| `packages/api/tests/integration/dropbox-connector-isolation-pg.integration.test.ts` | (NEW) | — | PG isolation + encryption-at-rest (mirror `connector-isolation-pg.integration.test.ts`). |
| `CHANGELOG.md` | — | — | `### Added` entry (ROADMAP-v4 M0). |

### Current callers / dependents

- The `Connector` port (`packages/core/src/domain/connectors/connector.ts:46`) — implemented by each adapter; consumed by `connector-sync.ts syncConnection` via `connectorFactory`.
- `TokenRefresher` / `OAuthTokenService` (`packages/api/src/server/connectors/oauth-token-service.ts`) — reused; the Dropbox refresher plugs into `createOAuthTokenService` unchanged.
- `buildConnectorFactory` (`packages/api/src/worker.ts:~536`) — the provider dispatch; Dropbox adds one branch.
- `resolveIngest` (the M11 idempotent path) — reused unchanged via `syncConnection`.
- The `connections` table (`packages/core/src/infrastructure/db/schema.ts`) — provider-agnostic (`provider_id` text); NO migration.

### Domain glossary

- **descriptor** — the declarative provider auth/endpoint record (`ProviderDescriptor`, `connector.ts:67`).
- **cursor** — the provider delta token persisted on `connections.cursor`; for Dropbox it is the `list_folder` cursor.
- **DropboxClient port** — the DIP boundary over Dropbox REST; the concrete client uses raw `fetch` (injectable for tests).
- **idempotent re-ingest** — `resolveIngest`: `external_id` + `sha256` → unchanged = no-op, changed = version bump (M11).
- **single-flight** — the sync worker's atomic CAS claim (`claimForSync`) that prevents concurrent syncs of one connection.

### Architecture boundaries affected

DIP (`rules/architecture.md § 2`) is preserved: the domain declares the `Connector`/`ProviderDescriptor` contract; the Dropbox SDK/HTTP lives only in the infra adapter (`dropbox-client.ts`). No provider HTTP in the domain layer. The connect route enforces `requireScopeOnPrincipal('rag:write')` and workspace-scoped persistence (Model-B — `theo-data/CLAUDE.md § invariants`). Secrets: the refresh_token is encrypted by the vault before persistence and never returned/logged (Rule 8).

## Prior Art & Related Work

- **Connector foundation blueprint:** `.claude/knowledge-base/discoveries/blueprints/connector-foundation-blueprint.md` (the DIP port + descriptor + sync design).
- **Exemplar OAuth2-refresh connector:** Google Drive — `packages/api/src/server/connectors/google-drive-connector.ts`, `google-drive-client.ts`, `google-token-refresher.ts`. Dropbox mirrors this trio.
- **Descriptor prior art:** `.claude/knowledge-base/references/nango/packages/providers/providers.yaml` (Dropbox OAuth endpoints + `token_access_type=offline` for a refresh_token).
- **Injectable-fetch client precedent (this codebase):** `packages/core/src/domain/loaders/docling-loader.ts` `createDoclingConvert({fetchImpl})` — the hermetic-testable raw-fetch pattern reused for `dropbox-client.ts`.

## ADRs

### ADR-1 — Raw `fetch` client, NOT the official `dropbox` SDK

**Decision:** `dropbox-client.ts` calls the Dropbox REST API directly via stdlib `fetch` (injectable for tests), behind the `DropboxClient` port.
**Rejected alternative — add the official `dropbox` npm SDK:** rejected because the used surface is ~4 REST calls (`list_folder`, `list_folder/continue`, `list_folder/get_latest_cursor`, `files/download`) + one token refresh; the official SDK is a heavy transitive-dep tree for that surface (`rules/parsimony-ladder.md` rung 2/4 — stdlib does it, no redundant dep). Rule 9 permits building when the abstraction is thin (`CLAUDE.md § 9` "aceitável construir do zero"); injectable `fetch` gives fully hermetic tests (docling-client precedent). Zero new dependency.

### ADR-2 — Mirror Google Drive's discover shape (full list + baseline cursor, then delta)

**Decision:** `DropboxClient` exposes `listFiles()` + `getLatestCursor()` (first sync, parallel) and `listChanges(cursor)` (incremental) — the exact shape of `DriveClient` (`google-drive-connector.ts:35`).
**Rejected alternative — use `list_folder`'s own returned cursor as the delta baseline:** valid, but diverging from the proven Drive shape adds cognitive load and a bespoke pagination path; mirroring Drive maximizes reuse of the connector logic + test structure. Dropbox `get_latest_cursor` is the direct analogue of Drive's `getStartPageToken`.

## Dependencies

**No new runtime or dev dependencies** (ADR-1). The client uses stdlib `fetch`; `fileToText` (existing) converts downloaded bytes to text.

| Package | Version | Change | Rule-9 justification |
|---|---|---|---|
| (none) | — | no dependency added | Dropbox REST is called via stdlib fetch; the official SDK is the rejected heavyweight alternative (ADR-1). |

## Dependency Graph

```
Phase 1 (adapter, TDD unit)         →  Phase 2 (wiring + contract)          →  Phase 3 (isolation + integration)
  T1.1 dropboxDescriptor ─┐
  T1.2 connector+client ──┼─ hermetic (fake client / injected fetch)  →  T2.1 worker dispatch  →  T3.1 PG isolation
  T1.3 token refresher ───┘                                              T2.2 connect route     T3.2 full-gate + CHANGELOG
                                                                         T2.3 sync-lifecycle test
```
T1.1→T1.2→T1.3 order (descriptor first; client feeds the connector). Phase 2 depends on Phase 1. Phase 3 on Phase 2.

## Phase 1 — Dropbox adapter (descriptor + connector + client + token refresher)

### T1.1 — `dropboxDescriptor` (declarative provider record)

#### Why this step
The descriptor is the declarative auth/endpoint record every connector needs (`connector.ts:67`). Dropbox is OAuth2-refresh: `token_access_type=offline` (mapped to `accessType:'offline'`) yields a long-lived refresh_token so the connection survives the ~4h access-token lifetime. Rationale: mirror `googleDriveDescriptor` (`connector.ts:84`).

#### Files to edit
- `packages/core/src/domain/connectors/connector.ts` — add `dropboxDescriptor`.
- `packages/core/src/domain/connectors/connector.test.ts` — RED assertion.

#### TDD
- RED `test_dropbox_descriptor_is_oauth2_refresh`: asserts `dropboxDescriptor.authMode === 'oauth2'`, `authorizationUrl === 'https://www.dropbox.com/oauth2/authorize'`, `tokenUrl === 'https://api.dropboxapi.com/oauth2/token'`, `authorizeParams.accessType === 'offline'`, and `defaultScopes` includes `files.content.read`.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_dropbox_descriptor_is_oauth2_refresh` asserts the five field values above via `expect`.
- `pnpm --filter @usetheo/rag typecheck` exits 0.

#### DoD
- `pnpm --filter @usetheo/rag test connector` exits 0; typecheck + lint clean.

### T1.2 — `DropboxClient` port + `createDropboxConnector` + `createDropboxClient`

#### Why this step
The adapter implements the `Connector` port; the client hides Dropbox REST behind a DIP port so the connector logic is hermetic-testable with a fake, and the concrete client's HTTP is testable with an injected `fetch`. Rationale: mirror `google-drive-connector.ts:57` + the docling injectable-fetch client.

#### Files to edit
- `packages/api/src/server/connectors/dropbox-connector.ts` (NEW) — `DropboxClient` port (`listFiles`/`getLatestCursor`/`listChanges`/`downloadText`), `createDropboxConnector(client)`, `DropboxApiError`.
- `packages/api/src/server/connectors/dropbox-client.ts` (NEW) — `createDropboxClient({accessToken, fetchImpl?})` raw-fetch impl mapping REST → the port; downloads bytes then `fileToText`.
- `packages/api/src/server/connectors/dropbox-connector.test.ts` (NEW) — RED cases (fake client).
- `packages/api/src/server/connectors/dropbox-client.test.ts` (NEW) — RED cases (injected fetch).

#### TDD
- RED `test_first_sync_lists_files_and_captures_cursor`: fake client `listFiles`→[f1], `getLatestCursor`→'CUR1'; `connector.discover()` yields a SourceRef with `externalId==='id:f1'` and `nextCursor==='CUR1'`.
- RED `test_incremental_sync_uses_listChanges_with_prior_cursor`: `connector.discover('CUR1')` calls `client.listChanges('CUR1')`; a Dropbox `deleted` entry maps to `removed:true`.
- RED `test_fetch_returns_downloaded_text`: `connector.fetch(ref)` returns `client.downloadText(ref.externalId)` output as `SourceContent.text`.
- RED `test_client_builds_list_folder_request_and_parses_entries` (injected fetch): `createDropboxClient` posts to `/2/files/list_folder` with `{recursive:true}` and parses `entries[]` (file `.tag`) into `DropboxFile[]`; a `429` maps to a typed `DropboxApiError` with `status===429`.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_first_sync_lists_files_and_captures_cursor` asserts `externalId` and `nextCursor` values.
- `test_incremental_sync_uses_listChanges_with_prior_cursor` asserts `client.listChanges` was called with `'CUR1'` and a deleted entry yields `removed===true`.
- `test_client_builds_list_folder_request_and_parses_entries` asserts the request URL/body and that a 429 response throws `DropboxApiError` (status 429).

#### DoD
- `pnpm --filter @usetheo/rag-api test dropbox` exits 0; typecheck + lint clean.

### T1.3 — `createDropboxTokenRefresher` (fetch-based OAuth2 refresh)

#### Why this step
A `dropbox` connection stores a refresh_token; the sync worker refreshes the access token before expiry via the `TokenRefresher` port. Dropbox refresh is `POST /oauth2/token` (grant_type=refresh_token) returning `{access_token, expires_in}` (no refresh rotation). Rationale: mirror `google-token-refresher.ts:18`, `invalid_grant`→`OAuthRevokedError`.

#### Files to edit
- `packages/api/src/server/connectors/dropbox-token-refresher.ts` (NEW).
- `packages/api/src/server/connectors/dropbox-token-refresher.test.ts` (NEW).

#### TDD
- RED `test_refresh_returns_access_token_and_expiry` (injected fetch): a 200 `{access_token:'at', expires_in:14400}` → `{accessToken:'at', expiresAt≈now+14400s}`.
- RED `test_refresh_invalid_grant_raises_OAuthRevokedError`: a 400 `{error:'invalid_grant'}` → throws `OAuthRevokedError` with `nextStatus==='revoked'`.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_refresh_returns_access_token_and_expiry` asserts `accessToken` and a future `expiresAt`.
- `test_refresh_invalid_grant_raises_OAuthRevokedError` asserts the thrown type is `OAuthRevokedError` and `nextStatus==='revoked'`.

#### DoD
- `pnpm --filter @usetheo/rag-api test dropbox-token` exits 0; typecheck + lint clean.

## Phase 2 — Wiring (worker dispatch + connect route + sync lifecycle)

### T2.1 — Worker dispatch (builder set + factory + token-service fallback + composition)

#### Why this step
The sync worker dispatches by `provider_id`; Dropbox must be registered so a `dropbox` connection builds a `DropboxConnector` and resolves via the Dropbox token service. Rationale: `worker.ts` `ConnectorBuilderSet` + `buildConnectorFactory` (`worker.ts:~536`) + `buildTokenServiceFor` (`worker.ts:~592`).

#### Files to edit
- `packages/api/src/worker.ts` — add `dropbox` to `ConnectorBuilderSet`, a `buildConnectorFactory` branch, the `bootWorker` builder/refresher/service instantiation, and the token-service dispatch (Dropbox uses a dedicated `dropbox` service, not a fallback, so the wrong refresher is never used).
- `packages/api/src/worker.test.ts` (or the existing worker dispatch test) — RED cases.

#### TDD
- RED `test_factory_builds_dropbox_connector`: `buildConnectorFactory(builders)('dropbox', material).providerId === 'dropbox'`.
- RED `test_token_service_resolves_dropbox`: `buildTokenServiceFor({...,dropbox})('dropbox')` returns the Dropbox service (not undefined, not the wrong provider).

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_factory_builds_dropbox_connector` asserts `providerId === 'dropbox'`.
- `test_token_service_resolves_dropbox` asserts a defined Dropbox `OAuthTokenService` is returned.

#### DoD
- `pnpm --filter @usetheo/rag-api test worker` exits 0; typecheck + lint clean.

### T2.2 — `POST /v1/connectors/dropbox/connect` route

#### Why this step
Creating a Dropbox connection: validate `refresh_token` + collection ownership, encrypt the credential, persist scoped to the caller's workspace, return the connection WITHOUT the token. Rationale: mirror the google-drive route (`handlers/connectors.ts`), Rule 8 (never echo secret) + Model-B isolation.

#### Files to edit
- `packages/api/src/server/handlers/connectors.ts` — add the Dropbox connect route.
- `packages/api/tests/contract/connectors.contract.test.ts` — RED cases.

#### TDD
- RED `test_dropbox_connect_requires_write_scope`: a principal without `rag:write` → 403.
- RED `test_dropbox_connect_missing_refresh_token_is_422`: empty `refresh_token` → 422.
- RED `test_dropbox_connect_persists_encrypted_and_returns_no_token`: 201, response body has no `refresh_token`/`access_token`, and the stored `encrypted_credentials` does not contain the plaintext token.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
- Vault unconfigured → 503 `connector_vault_unconfigured` (fail-closed, mirror google-drive route).

#### Acceptance criteria
- The three RED cases assert 403 / 422 / (201 + no-token-in-body + ciphertext-excludes-plaintext) respectively.

#### DoD
- `pnpm --filter @usetheo/rag-api test connectors.contract` exits 0; typecheck + lint clean.

### T2.3 — Dropbox sync lifecycle (integration with fake client + real vault)

#### Why this step
Prove the end-to-end sync for Dropbox: decrypt → resolve token → discover → fetch → idempotent ingest → cursor advance → status active, incl. version bump on change and delete on `removed`. Rationale: mirror the Drive cases in `connector-sync.test.ts`, reusing `syncConnection` unchanged.

#### Files to edit
- `packages/api/src/server/connectors/connector-sync.test.ts` — add a Dropbox `connectorFactory` branch + cases.

#### TDD
- RED `test_dropbox_sync_ingests_each_file_with_external_id`: seed a `dropbox` connection (encrypted cred) + fake Dropbox client (2 files); `syncConnection` → `ingested===2`, each `external_id` present, cursor advanced, status `active`.
- RED `test_dropbox_resync_unchanged_is_noop_changed_bumps_version`: re-sync same file unchanged → no bump; changed content → `bumped===1`, version 2 (M11 path).
- RED `test_dropbox_removed_source_deletes_document`: a `removed:true` source deletes the previously-ingested document.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
- Token revoked (fake refresher throws `OAuthRevokedError`) → connection status flips to `revoked`, sync skipped (fail-closed) — asserted.

#### Acceptance criteria
- The three RED cases assert `ingested===2` + cursor advance; `bumped===1` + version 2; document deleted on removal. The failure case asserts status `revoked`.

#### DoD
- `pnpm --filter @usetheo/rag-api test connector-sync` exits 0; typecheck + lint clean.

## Phase 3 — Isolation + Integration Validation

### T3.1 — Dropbox PG isolation + encryption-at-rest

#### Why this step
Prove Model-B tenancy against real Postgres: a Dropbox connection is workspace-scoped and the refresh_token is encrypted at rest. Rationale: mirror `tests/integration/connector-isolation-pg.integration.test.ts`; gated on `THEORAG_PG_URI` (skips otherwise).

#### Files to edit
- `packages/api/tests/integration/dropbox-connector-isolation-pg.integration.test.ts` (NEW).

#### TDD
- RED `test_dropbox_connection_is_workspace_scoped`: a `dropbox` connection created for workspace `default` is readable by `default`, `undefined` for tenant `ws_b`; the stored `encrypted_credentials` column does not contain the plaintext refresh_token.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
(none — the test reads a stable DB state; no external provider I/O)

#### Acceptance criteria
- `test_dropbox_connection_is_workspace_scoped` asserts owner-read defined, cross-tenant-read undefined, and plaintext token absent from the DB column. Skips cleanly when `THEORAG_PG_URI` unset.

#### DoD
- `pnpm --filter @usetheo/rag-api test:integration dropbox` passes with `THEORAG_PG_URI`, skips without; typecheck + lint clean.

### T3.2 — Integration Validation (full gate chain)

#### Why this step
Eat-your-own-cooking: the connector is not done until the full chain is green and the CHANGELOG records it.

#### Files to edit
- `CHANGELOG.md` — `### Added` entry (ROADMAP-v4 M0 Dropbox).

#### TDD
- No new unit; aggregate gate.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `pnpm --filter @usetheo/rag test` and `pnpm --filter @usetheo/rag-api test` each exit 0 with 0 failures.
- `pnpm --filter @usetheo/rag typecheck` + `pnpm --filter @usetheo/rag-api typecheck` exit 0; `lint` both exit 0.
- `pnpm --filter @usetheo/rag-api test:integration` Dropbox isolation passes with `THEORAG_PG_URI` (or skips).
- `/code-quality` verdict ∈ {PASS, PASS_WITH_CAVEATS}.

#### DoD
- All gates green; CHANGELOG updated; `/review` = READY_TO_MERGE.

## Coverage Matrix

| Goal claim / element | Task(s) |
|---|---|
| Dropbox descriptor (OAuth2-refresh) | T1.1 |
| Discover full + incremental cursor | T1.2 (connector), T2.3 (sync) |
| Fetch file → text | T1.2 (downloadText + fileToText) |
| Raw-fetch client, zero new dep | T1.2, ADR-1, Dependencies |
| Token refresh + revoke handling | T1.3, T2.3 (failure) |
| Worker dispatch (factory + token service) | T2.1 |
| Connect route (scope, no-token, encrypted) | T2.2 |
| Idempotent sync (no-op / version bump / delete) | T2.3 |
| Model-B isolation + encryption at rest | T3.1 |
| 100% functional WITHOUT live creds | all tests hermetic (fake client / injected fetch); T3.2 |
| Full-chain green | T3.2 |

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Dropbox path-id vs cursor semantics differ from Drive → incremental delta bugs | HIGH | `getLatestCursor` mirrors Drive's `getStartPageToken`; `test_incremental_sync_uses_listChanges_with_prior_cursor` + the sync-lifecycle re-sync test pin the delta path; deleted-entry mapping tested. | plan |
| Raw-fetch client hides fewer edge cases than the SDK (retry/pagination) | MEDIUM | Pagination handled explicitly in `listFiles` (`has_more`/`cursor` loop) with a unit test; 429/5xx → typed `DropboxApiError`; injected-fetch tests cover the parsing/error paths. | plan |
| Dropbox does not return a mimeType → wrong `fileToText` routing | MEDIUM | Derive mime from filename extension (existing helper / `fileToText` filename inference); a fetch test asserts a `.pdf`/`.docx` name routes correctly. | plan |
| Token-service dispatch falls through to a wrong provider's refresher | MEDIUM | Explicit `dropbox` branch in `buildTokenServiceFor` (not fallback); `test_token_service_resolves_dropbox` pins it. | plan |

## Unresolved Questions

(none — every decision is resolved at plan time)

## Failure scenarios

External I/O = the Dropbox REST API (via injected `fetch`) + Postgres (integration only). Scenarios:
- **Token revoked/expired** (`invalid_grant`) → `OAuthRevokedError`, connection status → `revoked`, sync skipped (fail-closed) — T1.3 + T2.3.
- **Dropbox 429 / 5xx** → typed `DropboxApiError`; the sync leaves the cursor intact so the next run retries (no partial-corrupt state) — T1.2.
- **File deleted between discover and fetch** → `SourceUnavailableError` per-source skip (reused sync behavior) — noted; the removed-source path is T2.3.
- **Vault unconfigured** → connect route returns 503 (fail-closed) — T2.2.

## Global Definition of Done

- All Phase 1–3 task DoD met.
- `pnpm --filter @usetheo/rag test` + `pnpm --filter @usetheo/rag-api test` exit 0; typecheck + lint (both packages) exit 0.
- `pnpm --filter @usetheo/rag-api test:integration` Dropbox isolation passes with `THEORAG_PG_URI` (skips without) — zero `DROPBOX_*` env.
- File-size budget: each new file < 250 LoC.
- CHANGELOG `### Added` entry (ROADMAP-v4 M0).
- `/code-quality` verdict ∈ {PASS, PASS_WITH_CAVEATS}; `/review` = READY_TO_MERGE.
- No new dependency (ADR-1).
