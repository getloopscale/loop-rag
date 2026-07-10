---
slug: v4-salesforce-connector
created_at: 2026-07-10
goal: Add a Salesforce connector that syncs records of a configured sObject into a collection with a SystemModstamp cursor, proven end-to-end without live Salesforce credentials.
roadmap: ROADMAP-v4.md
milestone: M3
---

# Plan — Salesforce connector (ROADMAP-v4 M3 — CRM SaaS tail)

## Context

ROADMAP-v4 M3 adds Salesforce (CRM, 4/5 demand). Salesforce is OAuth2-refresh BUT each org has a per-instance API URL (`instance_url`) returned on every refresh — which does NOT fit the shared `OAuthTokenService` contract (its material is a bare access-token string). Rather than change the core sync worker, Salesforce joins the **config axis** (like S3/GitHub, `NON_OAUTH_PROVIDERS`): the credential is an encrypted `{refreshToken, instanceUrl, object, fields}` blob, and the Salesforce client refreshes its OWN access token (env client id/secret). Reuses the M12 framework + the S3/GitHub config-JSON pattern + the Dropbox raw-fetch pattern. Scope: records of ONE configured sObject (e.g. Knowledge articles / Cases) — the RAG-primary Salesforce content.

## Goal

Ship a `salesforce` `Connector` (descriptor + adapter + raw-fetch client with internal refresh + config parse/serialize + worker dispatch + connect route) that discovers records of the configured sObject via SOQL (incremental `SystemModstamp` cursor) and fetches each record's text fields — syncing via the existing idempotent path — such that the full connector test lane is green WITHOUT live Salesforce credentials.

**Single observable metric:** `pnpm --filter @usetheo/rag-api test` exits 0 with new Salesforce unit + sync + contract tests passing (hermetic: fake client / injected fetch), AND the Salesforce PG isolation test passes with `THEORAG_PG_URI` (skips otherwise) — zero live Salesforce env.

## Baseline Context

### Files that will be touched

| File | LoC today | Last touch | Role |
|---|---|---|---|
| `packages/core/src/domain/connectors/connector.ts` | ~280 | v4 M2 | ADD `salesforceDescriptor` (config axis). |
| `packages/api/src/server/connectors/salesforce-connector.ts` | (NEW) | — | `createSalesforceConnector(client, object, fields)` + `parseSalesforceConfig`/`serializeSalesforceConfig` + `SalesforceClient` port + `SalesforceApiError`. |
| `packages/api/src/server/connectors/salesforce-client.ts` | (NEW) | — | `createSalesforceClient({refreshToken, instanceUrl, clientId, clientSecret, fetchImpl?})` — raw-fetch + internal token refresh + SOQL. |
| `packages/api/src/worker.ts` | (dispatch) | v4 M2 | ADD `salesforce` to `ConnectorBuilderSet` + factory branch + `NON_OAUTH_PROVIDERS` + `bootWorker` builder (env SALESFORCE_OAUTH_CLIENT_ID/SECRET). |
| `packages/api/src/server/handlers/connectors.ts` | (routes) | v4 M2 | ADD `POST /v1/connectors/salesforce/connect` + `instance_url`/`object`/`fields` fields on `ConnectBody`. |
| `packages/api/src/server/connectors/connector-sync.test.ts` | (sync) | v4 M2 | ADD a Salesforce branch. |
| `packages/api/tests/contract/connectors.contract.test.ts` | (contract) | v4 M2 | ADD Salesforce connect cases. |
| `packages/api/tests/integration/salesforce-connector-isolation-pg.integration.test.ts` | (NEW) | — | PG isolation + encryption-at-rest. |
| `CHANGELOG.md` | — | — | `### Added` entry (ROADMAP-v4 M3). |

### Current callers / dependents

- The `Connector` port + `syncConnection` + `resolveIngest` + vault — reused UNCHANGED.
- `NON_OAUTH_PROVIDERS` (`worker.ts`) — Salesforce joins it (config axis, self-refresh).
- `fileToText` — NOT needed (SOQL returns text field values directly; the connector composes the text).
- The `connections` table — provider-agnostic; NO migration.

### Domain glossary

- **config credential** — the encrypted JSON `{refreshToken, instanceUrl, object, fields}`.
- **internal refresh** — the Salesforce client refreshes its own access token (POST `{instanceUrl}/services/oauth2/token`), because the per-instance URL does not fit the shared OAuth material contract.
- **SystemModstamp** — Salesforce's per-record last-modified timestamp; the incremental cursor.
- **external_id** — the Salesforce record `Id` (18-char) — the stable per-record identity.

### Architecture boundaries affected

DIP preserved: the domain declares the descriptor; Salesforce HTTP + SOQL live only in `salesforce-client.ts`. Model-B isolation + Rule-8 secret handling (refreshToken encrypted, never echoed; rag:write; 503 fail-closed). Config axis → NON_OAUTH_PROVIDERS.

## Prior Art & Related Work

- **Config-axis template:** `packages/api/src/server/connectors/github-connector.ts` (v4 M2) + `s3-connector.ts` (M15) — config-JSON parse/serialize + NON_OAUTH.
- **Raw-fetch + internal-refresh template:** `packages/api/src/server/connectors/dropbox-client.ts` (M0, raw fetch) + `dropbox-token-refresher.ts` (M0, the OAuth2 refresh POST) — Salesforce folds the refresh INTO its client.
- **Descriptor prior art:** `.claude/knowledge-base/references/nango/packages/providers/providers.yaml` (Salesforce OAuth endpoints).

## ADRs

### ADR-1 — Salesforce on the config axis with INTERNAL refresh (not the shared OAuthTokenService)

**Decision:** `salesforce` is `authMode:'api-key'` in `NON_OAUTH_PROVIDERS`; the credential is `{refreshToken, instanceUrl, object, fields}`; the client refreshes its own access token against `{instanceUrl}/services/oauth2/token`.
**Rejected alternative — reuse the shared `OAuthTokenService` (like Dropbox/Gmail):** rejected because Salesforce's API base is the per-org `instance_url` (returned on every refresh), which the shared service's bare-access-token material cannot carry; wiring it through would require changing the CORE sync worker's credential resolution (a change every prior connector avoided). Folding the refresh into the Salesforce client keeps the core untouched (the DRY tension — a second refresh path — is accepted and localized). Cited: GitHub config-axis precedent (M2).

### ADR-2 — Raw `fetch` + SOQL, NOT the `jsforce` SDK; per-record fetch keyed by Id

**Decision:** `salesforce-client.ts` calls the Salesforce REST/SOQL API via stdlib `fetch` (injectable); `discover` runs `SELECT Id, SystemModstamp FROM {object} WHERE SystemModstamp > {cursor} ORDER BY SystemModstamp`; `fetch` runs `SELECT {fields} FROM {object} WHERE Id = {id}` and composes the text.
**Rejected alternative — the `jsforce` SDK:** rejected — a heavy tree for ~3 SOQL calls (parsimony rung 2/4, Rule 9 thin-abstraction; injectable fetch gives hermetic tests — Dropbox precedent, zero new dep).

## Dependencies

**No new runtime or dev dependencies** (ADR-2).

| Package | Version | Change | Rule-9 justification |
|---|---|---|---|
| (none) | — | no dependency added | Salesforce REST/SOQL via stdlib fetch; `jsforce` is the rejected heavyweight alternative (ADR-2). |

## Dependency Graph

```
Phase 1 (adapter, TDD unit)     →  Phase 2 (wiring + contract)         →  Phase 3 (isolation + integration)
  T1.1 salesforceDescriptor ─┐
  T1.2 connector+client+config ┴─ hermetic  →  T2.1 worker dispatch  →  T3.1 PG isolation
                                                T2.2 connect route      T3.2 full-gate + CHANGELOG
                                                T2.3 sync-lifecycle
```
Phase 1 → Phase 2 → Phase 3.

## Phase 1 — Salesforce adapter (descriptor + connector + client + config)

### T1.1 — `salesforceDescriptor` (config axis)

#### Why this step
The declarative config-axis descriptor (no shared OAuth endpoints — the client self-refreshes per instance), mirroring `s3Descriptor`. Rationale: ADR-1.

#### Files to edit
- `packages/core/src/domain/connectors/connector.ts` — add `salesforceDescriptor`.
- `packages/core/src/domain/connectors/connector.test.ts` — RED assertion.

#### TDD
- RED `test_salesforce_descriptor_declares_config_axis`: asserts `salesforceDescriptor.authMode === 'api-key'` and `providerId === 'salesforce'`.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_salesforce_descriptor_declares_config_axis` asserts the two field values via `expect`.

#### DoD
- `pnpm --filter @usetheo/rag test connector` exits 0; typecheck + lint clean.

### T1.2 — `SalesforceClient` port + `createSalesforceConnector` + `createSalesforceClient` + config parse/serialize

#### Why this step
The adapter implements the `Connector` port over a `SalesforceClient` port (hermetic-testable); the client hides SOQL + internal refresh behind raw fetch (injectable). `discover` queries record ids since the cursor; `fetch` queries one record's fields and composes the text. Config parse/serialize keep the credential-blob contract in one module. Rationale: mirror GitHub (config) + Dropbox (raw fetch + refresh POST).

#### Files to edit
- `packages/api/src/server/connectors/salesforce-connector.ts` (NEW) — `SalesforceClient` port (`queryIds(sinceModstamp)`/`getRecordText(id)`), `createSalesforceConnector(client)`, `parseSalesforceConfig`/`serializeSalesforceConfig`, `SalesforceApiError`.
- `packages/api/src/server/connectors/salesforce-client.ts` (NEW) — `createSalesforceClient({refreshToken, instanceUrl, clientId, clientSecret, object, fields, fetchImpl?})` (internal refresh + SOQL).
- `packages/api/src/server/connectors/salesforce-connector.test.ts` (NEW) — RED cases (fake client).
- `packages/api/src/server/connectors/salesforce-client.test.ts` (NEW) — RED cases (injected fetch).

#### TDD
- RED `test_discover_queries_ids_and_advances_modstamp`: fake `queryIds`→{ids:['001x'], maxModstamp:'2026-07-01T00:00:00Z'}; `discover('2026-06-01…')` yields SourceRef `externalId==='001x'` and `nextCursor==='2026-07-01T00:00:00Z'`.
- RED `test_fetch_returns_composed_record_text`: `fetch(ref)` returns the client's `getRecordText` output.
- RED `test_parse_salesforce_config_validates_fields`: `parseSalesforceConfig` accepts `{refreshToken, instanceUrl, object, fields:["Title"]}`, rejects missing instanceUrl / empty fields with a typed error.
- RED `test_client_refreshes_then_queries` (injected fetch): the client POSTs the token endpoint (refresh) then GETs the SOQL query endpoint with `Authorization: Bearer <new access token>`; a 401 on query triggers ONE re-refresh; a sustained 403 maps to a typed `SalesforceApiError`.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_discover_queries_ids_and_advances_modstamp` asserts the externalId + cursor.
- `test_parse_salesforce_config_validates_fields` asserts accept + typed reject.
- `test_client_refreshes_then_queries` asserts the refresh POST precedes the query GET, the bearer header carries the refreshed token, and a 403 throws `SalesforceApiError`.

#### DoD
- `pnpm --filter @usetheo/rag-api test salesforce` exits 0; typecheck + lint clean.

## Phase 2 — Wiring (worker dispatch + connect route + sync lifecycle)

### T2.1 — Worker dispatch (builder + factory + NON_OAUTH)

#### Why this step
Register `salesforce` so a connection builds a `SalesforceConnector` from the parsed config + env client id/secret; Salesforce joins `NON_OAUTH_PROVIDERS`. Rationale: mirror the GitHub dispatch (ADR-1).

#### Files to edit
- `packages/api/src/worker.ts` — add `salesforce` to `ConnectorBuilderSet` + factory branch + `NON_OAUTH_PROVIDERS` + `bootWorker` builder (parse config → client with env creds → connector).
- `packages/api/src/worker-boot.test.ts` — RED cases.

#### TDD
- RED `test_factory_builds_salesforce_connector`: `buildConnectorFactory(builders)('salesforce', '{"refreshToken":"r","instanceUrl":"https://x.my","object":"Case","fields":["Subject"]}').providerId === 'salesforce'`.
- RED `test_salesforce_is_non_oauth`: `buildTokenServiceFor({google})('salesforce')` is `undefined`.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_factory_builds_salesforce_connector` asserts `providerId === 'salesforce'`.
- `test_salesforce_is_non_oauth` asserts `undefined`.

#### DoD
- `pnpm --filter @usetheo/rag-api test worker` exits 0; typecheck + lint clean.

### T2.2 — `POST /v1/connectors/salesforce/connect`

#### Why this step
Create a Salesforce connection: validate `refresh_token`, `instance_url`, `object`, `fields`; encrypt the config JSON; persist scoped to the workspace; return no token. Rationale: mirror the GitHub/S3 config connect route.

#### Files to edit
- `packages/api/src/server/handlers/connectors.ts` — add the Salesforce connect route + `instance_url`/`object`/`fields` on `ConnectBody`.
- `packages/api/tests/contract/connectors.contract.test.ts` — RED cases.

#### TDD
- RED `test_salesforce_connect_requires_write_scope`: read-only key → 403.
- RED `test_salesforce_connect_missing_instance_url_is_422`: missing instance_url → 422.
- RED `test_salesforce_connect_persists_encrypted_and_returns_no_token`: 201, no token in body, ciphertext excludes plaintext refresh_token.
- RED `test_salesforce_connect_fails_closed_without_vault_503`: no vault → 503.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
- Vault unconfigured → 503 `connector_vault_unconfigured`.

#### Acceptance criteria
- The four RED cases assert 403 / 422 / (201 + no-token + ciphertext-excludes-plaintext) / 503.

#### DoD
- `pnpm --filter @usetheo/rag-api test connectors.contract` exits 0; typecheck + lint clean.

### T2.3 — Salesforce sync lifecycle (fake client + real vault)

#### Why this step
Prove the end-to-end sync (decrypt config → build connector → discover → fetch → idempotent ingest → SystemModstamp cursor advance → status active), incl. version bump on change. Rationale: mirror the GitHub/Dropbox sync cases.

#### Files to edit
- `packages/api/src/server/connectors/connector-sync.test.ts` — add a Salesforce branch + cases.

#### TDD
- RED `test_salesforce_sync_ingests_each_record_with_external_id`: 2 records → `ingested===2`, each external_id present, cursor advanced, status `active`.
- RED `test_salesforce_resync_unchanged_is_noop_changed_bumps_version`: re-query same record unchanged → no bump; changed → `bumped===1`.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
- A record that fails to fetch (`SourceUnavailableError`) → per-source skip, sync continues.

#### Acceptance criteria
- The two RED cases assert `ingested===2` + cursor advance; `bumped===1` + version 2.

#### DoD
- `pnpm --filter @usetheo/rag-api test connector-sync` exits 0; typecheck + lint clean.

## Phase 3 — Isolation + Integration Validation

### T3.1 — Salesforce PG isolation + encryption-at-rest

#### Why this step
Prove Model-B tenancy against real Postgres: a `salesforce` connection is workspace-scoped, the refresh_token encrypted at rest. Rationale: mirror the GitHub/Dropbox isolation test; gated on `THEORAG_PG_URI`.

#### Files to edit
- `packages/api/tests/integration/salesforce-connector-isolation-pg.integration.test.ts` (NEW).

#### TDD
- RED `test_salesforce_connection_is_workspace_scoped`: a `salesforce` connection for `default` readable by `default`, undefined for `ws_b`; the stored credentials column excludes the plaintext refresh_token. Skips without `THEORAG_PG_URI`.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
(none — the test reads a stable DB state; no external provider I/O)

#### Acceptance criteria
- `test_salesforce_connection_is_workspace_scoped` asserts owner-read defined, cross-tenant-read undefined, plaintext token absent; skips cleanly without `THEORAG_PG_URI`.

#### DoD
- `pnpm --filter @usetheo/rag-api test:integration salesforce` passes with `THEORAG_PG_URI`, skips without.

### T3.2 — Integration Validation (full gate chain)

#### Why this step
The connector is not done until the full chain is green + CHANGELOG records it.

#### Files to edit
- `CHANGELOG.md` — `### Added` entry (ROADMAP-v4 M3 Salesforce).

#### TDD
- No new unit; aggregate gate.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `pnpm --filter @usetheo/rag test` + `pnpm --filter @usetheo/rag-api test` each exit 0.
- typecheck + lint (both packages) exit 0; `pnpm --filter @usetheo/rag-api test:integration` Salesforce isolation passes with `THEORAG_PG_URI` (or skips).
- `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}.

#### DoD
- All gates green; CHANGELOG updated; `/review` = READY_TO_MERGE.

## Coverage Matrix

| Goal claim / element | Task(s) |
|---|---|
| Salesforce descriptor (config axis) | T1.1 |
| Discover records via SOQL + SystemModstamp cursor | T1.2, T2.3 |
| Fetch record fields → text | T1.2 |
| Config JSON parse/serialize | T1.2 |
| Raw-fetch client + internal refresh, zero new dep | T1.2, ADR-1/2, Dependencies |
| NON_OAUTH dispatch | T2.1, ADR-1 |
| Connect route (scope, no-token, encrypted, 503) | T2.2 |
| Idempotent sync (no-op / version bump) | T2.3 |
| Model-B isolation + encryption at rest | T3.1 |
| 100% functional WITHOUT live creds | all tests hermetic; T3.2 |
| Full-chain green | T3.2 |

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Internal refresh duplicates the shared OAuthTokenService's refresh logic (DRY tension) | MEDIUM | Accepted + localized (ADR-1) — the per-instance URL genuinely does not fit the shared bare-token material; a core sync-worker change is the riskier alternative. | plan |
| Record DELETIONS not propagated (SOQL only returns live rows) | MEDIUM | Documented follow-up (like S3); the sha-dedup keeps unchanged records cheap; deletions need a full id set-diff (later slice). | plan |
| Salesforce API limits (403/429) | MEDIUM | Typed `SalesforceApiError`; a client test asserts the 403 mapping; the sync leaves the cursor intact on failure (retries next run). | plan |
| Access-token expiry mid-sync | MEDIUM | The client re-refreshes ONCE on a 401 (tested); the refresh_token is long-lived. | plan |

## Unresolved Questions

(none — every decision is resolved at plan time)

## Failure scenarios

External I/O = the Salesforce REST/SOQL API (via injected `fetch`) + Postgres (integration only). Scenarios:
- **Refresh_token invalid (400 invalid_grant)** → typed `SalesforceApiError`; the sync surfaces `error` status (re-connect fixes it) — T1.2.
- **Access token expired mid-sync (401)** → the client re-refreshes once and retries — T1.2.
- **Salesforce 403/429/5xx** → typed `SalesforceApiError`; the sync leaves the cursor intact (retries next run) — T1.2.
- **Vault unconfigured** → connect route 503 — T2.2.

## Global Definition of Done

- All Phase 1–3 task DoD met.
- `pnpm --filter @usetheo/rag test` + `pnpm --filter @usetheo/rag-api test` exit 0; typecheck + lint (both) exit 0.
- `pnpm --filter @usetheo/rag-api test:integration` Salesforce isolation passes with `THEORAG_PG_URI` (skips without) — zero live Salesforce env.
- File-size budget: each new file < 250 LoC.
- CHANGELOG `### Added` entry (ROADMAP-v4 M3).
- `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; `/review` = READY_TO_MERGE.
- No new dependency (ADR-2).
