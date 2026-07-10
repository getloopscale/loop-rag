---
slug: v4-zendesk-connector
created_at: 2026-07-10
goal: Add a Zendesk connector on the api-key axis so a workspace can sync Help Center articles into a collection, proven end-to-end without live Zendesk credentials.
roadmap: ROADMAP-v4.md
milestone: M5
---

# Plan — Zendesk connector (ROADMAP-v4 M5 — support-knowledge, stretch)

## Context

ROADMAP-v4 M5 adds Zendesk (support knowledge, stretch). Zendesk authenticates with an API TOKEN via Basic auth (`{email}/token:{apiToken}`) — a STATIC credential, the api-key axis proven by S3/GitHub. The connector reuses the M12 framework + the GitHub config-JSON pattern + the Salesforce id-then-fetch shape + the Dropbox raw-fetch pattern. Scope: **Help Center articles** (the RAG-primary Zendesk knowledge — title + HTML body). Tickets are a documented follow-up (KISS).

## Goal

Ship a `zendesk` `Connector` (descriptor + adapter + raw-fetch client + config parse/serialize + worker dispatch + connect route) that discovers Help Center article ids (paginated walk) and fetches each article's text (title + HTML body → fileToText), syncing via the existing idempotent path (full sweep + sha-dedup) — such that the full connector test lane is green WITHOUT live Zendesk credentials.

**Single observable metric:** `pnpm --filter @usetheo/rag-api test` exits 0 with new Zendesk unit + sync + contract tests passing (hermetic: fake client / injected fetch), AND the Zendesk PG isolation test passes with `THEORAG_PG_URI` (skips otherwise) — zero live Zendesk env.

## Baseline Context

### Files that will be touched

| File | LoC today | Last touch | Role |
|---|---|---|---|
| `packages/core/src/domain/connectors/connector.ts` | ~320 | v4 M4 | ADD `zendeskDescriptor` (api-key axis). |
| `packages/api/src/server/connectors/zendesk-connector.ts` | (NEW) | — | `createZendeskConnector(client)` + `parseZendeskConfig`/`serializeZendeskConfig` + `ZendeskClient` port + `ZendeskApiError`. |
| `packages/api/src/server/connectors/zendesk-client.ts` | (NEW) | — | `createZendeskClient({subdomain, email, apiToken, fetchImpl?})` — Basic auth + paginated article walk. |
| `packages/api/src/worker.ts` | (dispatch) | v4 M4 | ADD `zendesk` builder + factory branch + `NON_OAUTH_PROVIDERS` + `bootWorker` builder (parse config). |
| `packages/api/src/server/handlers/connectors.ts` | (routes) | v4 M4 | ADD `POST /v1/connectors/zendesk/connect` + `subdomain`/`email`/`api_token` on `ConnectBody`. |
| `packages/api/src/server/connectors/connector-sync.test.ts` | (sync) | v4 M4 | ADD a Zendesk branch. |
| `packages/api/tests/contract/connectors.contract.test.ts` | (contract) | v4 M4 | ADD Zendesk connect cases. |
| `packages/api/tests/integration/zendesk-connector-isolation-pg.integration.test.ts` | (NEW) | — | PG isolation + encryption-at-rest. |
| `CHANGELOG.md` | — | — | `### Added` entry (ROADMAP-v4 M5). |

### Current callers / dependents

- The `Connector` port + `syncConnection` + `resolveIngest` + vault — reused UNCHANGED.
- `NON_OAUTH_PROVIDERS` (`worker.ts`) — Zendesk joins it (api-key, no token service — like S3/GitHub).
- `fileToText` — converts the article HTML body to text.
- The `connections` table — provider-agnostic; NO migration.

### Domain glossary

- **config credential** — the encrypted JSON `{subdomain, email, apiToken}` (GitHub-style config blob).
- **Basic auth** — Zendesk API-token auth: `Authorization: Basic base64("{email}/token:{apiToken}")`.
- **full sweep** — no delta cursor; each run lists all article ids; the sha-dedup makes unchanged articles cheap no-ops (S3 model).
- **external_id** — `article:{id}` — the stable per-article identity.

### Architecture boundaries affected

DIP preserved: the domain declares the descriptor; Zendesk HTTP lives only in `zendesk-client.ts`. Model-B isolation + Rule-8 secret handling (apiToken encrypted, never echoed; rag:write; 503 fail-closed). Api-key axis → NON_OAUTH_PROVIDERS.

## Prior Art & Related Work

- **api-key config-axis template:** `packages/api/src/server/connectors/github-connector.ts` (v4 M2) — config-JSON parse/serialize + NON_OAUTH + full-sweep.
- **id-then-fetch content shape:** `packages/api/src/server/connectors/salesforce-connector.ts` (v4 M3) — discover returns ids, fetch composes one record's text.
- **Raw-fetch client template:** `packages/api/src/server/connectors/dropbox-client.ts` (M0) — injectable fetch + typed error.
- **Descriptor prior art:** `.claude/knowledge-base/references/nango/packages/providers/providers.yaml` (Zendesk REST base + auth).

## ADRs

### ADR-1 — Zendesk is the api-key axis (static API token via Basic auth), NOT OAuth

**Decision:** `zendesk` uses `authMode:'api-key'`; the credential is an encrypted JSON `{subdomain, email, apiToken}`; Zendesk joins `NON_OAUTH_PROVIDERS`.
**Rejected alternative — Zendesk OAuth2:** rejected — the API-token + Basic-auth path is the simplest, most common ingestion credential; it is a static credential that fits the S3/GitHub api-key axis exactly (no refresh). OAuth is a later slice if needed.

### ADR-2 — Raw `fetch` client + full-sweep sha-dedup (NOT `node-zendesk`, NOT a delta cursor)

**Decision:** `zendesk-client.ts` calls the Zendesk REST API via stdlib `fetch` (injectable); `discover` walks all article pages each run, relying on the M11 sha-dedup for idempotence.
**Rejected alternatives:** (a) `node-zendesk` SDK — heavy for ~2 REST calls (parsimony rung 2/4; injectable fetch gives hermetic tests — Dropbox precedent, zero new dep); (b) an incremental-export cursor — the sha-dedup covers unchanged articles cheaply (S3 ADR-2). Deletions are a documented follow-up (like S3).

## Dependencies

**No new runtime or dev dependencies** (ADR-2).

| Package | Version | Change | Rule-9 justification |
|---|---|---|---|
| (none) | — | no dependency added | Zendesk REST via stdlib fetch; `node-zendesk` is the rejected heavyweight alternative (ADR-2). |

## Dependency Graph

```
Phase 1 (adapter, TDD unit)     →  Phase 2 (wiring + contract)         →  Phase 3 (isolation + integration)
  T1.1 zendeskDescriptor ─┐
  T1.2 connector+client+config ┴─ hermetic  →  T2.1 worker dispatch  →  T3.1 PG isolation
                                                T2.2 connect route      T3.2 full-gate + CHANGELOG
                                                T2.3 sync-lifecycle
```

## Phase 1 — Zendesk adapter (descriptor + connector + client + config)

### T1.1 — `zendeskDescriptor` (api-key axis)

#### Why this step
The declarative api-key-axis descriptor (no OAuth endpoints), mirroring `githubDescriptor`. Rationale: ADR-1.

#### Files to edit
- `packages/core/src/domain/connectors/connector.ts` — add `zendeskDescriptor`.
- `packages/core/src/domain/connectors/connector.test.ts` — RED assertion.

#### TDD
- RED `test_zendesk_descriptor_declares_api_key_axis`: asserts `zendeskDescriptor.authMode === 'api-key'`, `authorizationUrl === ''`, `providerId === 'zendesk'`.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_zendesk_descriptor_declares_api_key_axis` asserts the three field values via `expect`.

#### DoD
- `pnpm --filter @usetheo/rag test connector` exits 0; typecheck + lint clean.

### T1.2 — `ZendeskClient` port + `createZendeskConnector` + `createZendeskClient` + config parse/serialize

#### Why this step
The adapter implements the `Connector` port over a `ZendeskClient` port (hermetic-testable); the client hides Basic auth + article walk behind raw fetch (injectable). `discover` lists article ids (paginated walk); `fetch` gets one article and composes title + HTML-body text. Config parse/serialize keep the credential-blob contract in one module. Rationale: mirror GitHub (config) + Salesforce (id-then-fetch) + Dropbox (raw fetch).

#### Files to edit
- `packages/api/src/server/connectors/zendesk-connector.ts` (NEW) — `ZendeskClient` port (`listArticleIds()`/`getArticleText(id)`), `createZendeskConnector(client)`, `parseZendeskConfig`/`serializeZendeskConfig`, `ZendeskApiError`.
- `packages/api/src/server/connectors/zendesk-client.ts` (NEW) — `createZendeskClient({subdomain, email, apiToken, fetchImpl?})` (Basic auth + paginated walk + article get).
- `packages/api/src/server/connectors/zendesk-connector.test.ts` (NEW) — RED cases (fake client).
- `packages/api/src/server/connectors/zendesk-client.test.ts` (NEW) — RED cases (injected fetch).

#### TDD
- RED `test_discover_lists_article_ids`: fake `listArticleIds`→['1','2']; `discover()` yields SourceRef `externalId==='article:1'`, `mimeType==='text/html'`, `nextCursor===''`.
- RED `test_fetch_returns_article_title_and_body`: `fetch(ref)` returns the client's `getArticleText` output (title + body).
- RED `test_parse_zendesk_config_validates_fields`: `parseZendeskConfig` accepts `{subdomain, email, apiToken}`, rejects missing subdomain / empty apiToken with a typed error.
- RED `test_client_uses_basic_auth_and_paginates` (injected fetch): `createZendeskClient` sends `Authorization: Basic <base64>` and follows `meta.has_more` / `links.next`; a 429 maps to a typed `ZendeskApiError` (status 429).

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_discover_lists_article_ids` asserts the externalId/mimeType/cursor.
- `test_parse_zendesk_config_validates_fields` asserts accept + typed reject.
- `test_client_uses_basic_auth_and_paginates` asserts the Basic auth header, page-following, and a 429 throws `ZendeskApiError`.

#### DoD
- `pnpm --filter @usetheo/rag-api test zendesk` exits 0; typecheck + lint clean.

## Phase 2 — Wiring (worker dispatch + connect route + sync lifecycle)

### T2.1 — Worker dispatch (builder + factory + NON_OAUTH)

#### Why this step
Register `zendesk` so a connection builds a `ZendeskConnector` from the parsed config; Zendesk joins `NON_OAUTH_PROVIDERS`. Rationale: mirror the GitHub dispatch.

#### Files to edit
- `packages/api/src/worker.ts` — add `zendesk` to `ConnectorBuilderSet` + factory branch + `NON_OAUTH_PROVIDERS` + `bootWorker` builder (parse config → client → connector).
- `packages/api/src/worker-boot.test.ts` — RED cases.

#### TDD
- RED `test_factory_builds_zendesk_connector`: `buildConnectorFactory(builders)('zendesk', '{"subdomain":"acme","email":"a@b.c","apiToken":"t"}').providerId === 'zendesk'`.
- RED `test_zendesk_is_non_oauth`: `buildTokenServiceFor({google})('zendesk')` is `undefined`.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_factory_builds_zendesk_connector` asserts `providerId === 'zendesk'`.
- `test_zendesk_is_non_oauth` asserts `undefined`.

#### DoD
- `pnpm --filter @usetheo/rag-api test worker` exits 0; typecheck + lint clean.

### T2.2 — `POST /v1/connectors/zendesk/connect`

#### Why this step
Create a Zendesk connection: validate `subdomain`, `email`, `api_token`; encrypt the config JSON; persist scoped to the workspace; return no token. Rationale: mirror the GitHub config connect route.

#### Files to edit
- `packages/api/src/server/handlers/connectors.ts` — add the Zendesk connect route + `subdomain`/`email`/`api_token` on `ConnectBody`.
- `packages/api/tests/contract/connectors.contract.test.ts` — RED cases.

#### TDD
- RED `test_zendesk_connect_requires_write_scope`: read-only key → 403.
- RED `test_zendesk_connect_missing_api_token_is_422`: empty api_token → 422.
- RED `test_zendesk_connect_persists_encrypted_and_returns_no_token`: 201, no token in body, ciphertext excludes plaintext api_token.
- RED `test_zendesk_connect_fails_closed_without_vault_503`: no vault → 503.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
- Vault unconfigured → 503 `connector_vault_unconfigured`.

#### Acceptance criteria
- The four RED cases assert 403 / 422 / (201 + no-token + ciphertext-excludes-plaintext) / 503.

#### DoD
- `pnpm --filter @usetheo/rag-api test connectors.contract` exits 0; typecheck + lint clean.

### T2.3 — Zendesk sync lifecycle (fake client + real vault)

#### Why this step
Prove the end-to-end sync (decrypt config → build connector → discover → fetch → idempotent ingest → status active), incl. version bump on change. Rationale: mirror the GitHub/Salesforce sync cases.

#### Files to edit
- `packages/api/src/server/connectors/connector-sync.test.ts` — add a Zendesk branch + cases.

#### TDD
- RED `test_zendesk_sync_ingests_each_article_with_external_id`: 2 articles → `ingested===2`, each external_id present, status `active`.
- RED `test_zendesk_resync_unchanged_is_noop_changed_bumps_version`: re-sweep same article unchanged → no bump; changed → `bumped===1`.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
- An article that fails to fetch (`SourceUnavailableError`) → per-source skip, sync continues.

#### Acceptance criteria
- The two RED cases assert `ingested===2`; `bumped===1` + version 2.

#### DoD
- `pnpm --filter @usetheo/rag-api test connector-sync` exits 0; typecheck + lint clean.

## Phase 3 — Isolation + Integration Validation

### T3.1 — Zendesk PG isolation + encryption-at-rest

#### Why this step
Prove Model-B tenancy against real Postgres: a `zendesk` connection is workspace-scoped, the api token encrypted at rest. Rationale: mirror the GitHub isolation test; gated on `THEORAG_PG_URI`.

#### Files to edit
- `packages/api/tests/integration/zendesk-connector-isolation-pg.integration.test.ts` (NEW).

#### TDD
- RED `test_zendesk_connection_is_workspace_scoped`: a `zendesk` connection for `default` readable by `default`, undefined for `ws_b`; the stored credentials column excludes the plaintext api token. Skips without `THEORAG_PG_URI`.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
(none — the test reads a stable DB state; no external provider I/O)

#### Acceptance criteria
- `test_zendesk_connection_is_workspace_scoped` asserts owner-read defined, cross-tenant-read undefined, plaintext token absent; skips cleanly without `THEORAG_PG_URI`.

#### DoD
- `pnpm --filter @usetheo/rag-api test:integration zendesk` passes with `THEORAG_PG_URI`, skips without.

### T3.2 — Integration Validation (full gate chain)

#### Why this step
The connector is not done until the full chain is green + CHANGELOG records it.

#### Files to edit
- `CHANGELOG.md` — `### Added` entry (ROADMAP-v4 M5 Zendesk).

#### TDD
- No new unit; aggregate gate.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `pnpm --filter @usetheo/rag test` + `pnpm --filter @usetheo/rag-api test` each exit 0.
- typecheck + lint (both packages) exit 0; `pnpm --filter @usetheo/rag-api test:integration` Zendesk isolation passes with `THEORAG_PG_URI` (or skips).
- `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}.

#### DoD
- All gates green; CHANGELOG updated; `/review` = READY_TO_MERGE.

## Coverage Matrix

| Goal claim / element | Task(s) |
|---|---|
| Zendesk descriptor (api-key axis) | T1.1 |
| Discover article ids (paginated walk) | T1.2, T2.3 |
| Fetch article title + body → text | T1.2 |
| Config JSON parse/serialize | T1.2 |
| Raw-fetch client + Basic auth, zero new dep | T1.2, ADR-2, Dependencies |
| NON_OAUTH dispatch | T2.1, ADR-1 |
| Connect route (scope, no-token, encrypted, 503) | T2.2 |
| Idempotent sweep (no-op / version bump) | T2.3 |
| Model-B isolation + encryption at rest | T3.1 |
| 100% functional WITHOUT live creds | all tests hermetic; T3.2 |
| Full-chain green | T3.2 |

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Article DELETIONS not propagated (full-sweep, no set-diff) | MEDIUM | Documented follow-up like S3; sha-dedup keeps unchanged articles cheap. | plan |
| Zendesk rate limits (429 with Retry-After) | MEDIUM | Typed `ZendeskApiError`; the full sweep restarts next run (no cursor to corrupt); a client test asserts 429 mapping. | plan |
| HTML body extraction fidelity (Zendesk articles are HTML) | MEDIUM | The article body is routed through the existing `fileToText` text/html loader; a fetch test asserts title + stripped body present. | plan |
| Basic-auth header base64 formatting (`email/token:apiToken`) | MEDIUM | The exact `{email}/token:{apiToken}` form is built in one place; a client test asserts the Basic header. | plan |

## Unresolved Questions

(none — every decision is resolved at plan time)

## Failure scenarios

External I/O = the Zendesk REST API (via injected `fetch`) + Postgres (integration only). Scenarios:
- **Invalid api token (401)** → typed `ZendeskApiError`; the sync surfaces `error` status (re-connect fixes it) — T1.2.
- **Zendesk 429/5xx** → typed `ZendeskApiError`; full sweep restarts next run — T1.2.
- **An article vanished between list and fetch** → `SourceUnavailableError` per-source skip — T2.3.
- **Vault unconfigured** → connect route 503 — T2.2.

## Global Definition of Done

- All Phase 1–3 task DoD met.
- `pnpm --filter @usetheo/rag test` + `pnpm --filter @usetheo/rag-api test` exit 0; typecheck + lint (both) exit 0.
- `pnpm --filter @usetheo/rag-api test:integration` Zendesk isolation passes with `THEORAG_PG_URI` (skips without) — zero live Zendesk env.
- File-size budget: each new file < 250 LoC.
- CHANGELOG `### Added` entry (ROADMAP-v4 M5).
- `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; `/review` = READY_TO_MERGE.
- No new dependency (ADR-2).
