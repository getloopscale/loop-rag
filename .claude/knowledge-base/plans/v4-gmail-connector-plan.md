---
slug: v4-gmail-connector
created_at: 2026-07-10
goal: Add a Gmail connector reusing the M12 framework and the existing Google OAuth app so a workspace can sync Gmail messages into a collection with a historyId incremental cursor, proven end-to-end without live Gmail credentials.
roadmap: ROADMAP-v4.md
milestone: M1
---

# Plan — Gmail connector (ROADMAP-v4 M1 — complete the table-stakes 7)

## Context

ROADMAP-v4 M1 completes the table-stakes 7 (`.claude/knowledge-base/competitive/rag-connectors-demand-2026-07-03.md` — Gmail 5/5). It reuses the M12 `Connector` framework (`packages/core/src/domain/connectors/connector.ts`) AND the Google OAuth app already wired for Google Drive (M12) — the ONLY new auth work is adding the Gmail scope. The novelty is the **message/thread content shape** and the **`historyId` incremental cursor** (message-based, not file-based). The proven M0 (Dropbox, `packages/api/src/server/connectors/dropbox-connector.ts`) is the structural template.

## Goal

Ship a `gmail` `Connector` (descriptor + adapter + client + worker dispatch + connect route) that discovers Gmail messages (full `messages.list` first sync + `history.list(historyId)` incremental cursor), fetches message text (headers + body via `fileToText`), and syncs via the existing idempotent path — such that the full connector test lane (unit + sync + contract + PG isolation) is green WITHOUT live Gmail credentials.

**Single observable metric:** `pnpm --filter @usetheo/rag-api test` exits 0 with new Gmail unit + sync + contract tests passing (hermetic: fake client / injected googleapis), AND the Gmail PG isolation test passes with `THEORAG_PG_URI` (skips otherwise) — zero live Gmail env.

## Baseline Context

### Files that will be touched

| File | LoC today | Last touch | Role |
|---|---|---|---|
| `packages/core/src/domain/connectors/connector.ts` | ~245 | v4 M0 | ADD `gmailDescriptor` (Google OAuth + gmail.readonly scope). |
| `packages/api/src/server/connectors/gmail-connector.ts` | (NEW) | — | `createGmailConnector(client)` — discover (messages.list / history.list) + fetch (message → text). |
| `packages/api/src/server/connectors/gmail-client.ts` | (NEW) | — | `createGmailClient(accessToken)` over the installed `googleapis` gmail() (rung-4 reuse). |
| `packages/api/src/worker.ts` | (dispatch) | v4 M0 | ADD `gmail` builder + factory branch + token-service (reuses the Google refresher). |
| `packages/api/src/server/handlers/connectors.ts` | (routes) | v4 M0 | ADD `POST /v1/connectors/gmail/connect`. |
| `packages/api/src/server/connectors/connector-sync.test.ts` | (sync) | v4 M0 | ADD a Gmail branch (sync lifecycle). |
| `packages/api/tests/contract/connectors.contract.test.ts` | (contract) | v4 M0 | ADD Gmail connect cases. |
| `packages/api/tests/integration/gmail-connector-isolation-pg.integration.test.ts` | (NEW) | — | PG isolation + encryption-at-rest. |
| `CHANGELOG.md` | — | — | `### Added` entry (ROADMAP-v4 M1). |

### Current callers / dependents

- The `Connector` port + `syncConnection` + `resolveIngest` + vault + `OAuthTokenService` — all reused UNCHANGED (M0 proved the reuse).
- The **Google `TokenRefresher`** (`google-token-refresher.ts`) — reused for Gmail (same Google OAuth app); the worker's `buildTokenServiceFor` `google` branch already routes any Google provider; a `gmail` branch routes to the google service.
- `googleapis` — already an installed dependency (Google Drive M12 uses `google.drive`); Gmail uses `google.gmail` from the same package (no new dep).

### Domain glossary

- **historyId** — Gmail's mailbox-wide monotonic delta token; the incremental cursor persisted on `connections.cursor`.
- **message id** — the stable Gmail message id → the document `external_id`.
- **GmailClient port** — the DIP boundary over `googleapis` gmail(); hermetic-testable with a fake.

### Architecture boundaries affected

DIP preserved: the domain declares the `Connector`/descriptor; `googleapis` lives only in `gmail-client.ts`. Model-B isolation + Rule-8 secret handling identical to M0 (refresh_token encrypted, never echoed; rag:write; 503 fail-closed).

## Prior Art & Related Work

- **Proven template (this cycle):** `packages/api/src/server/connectors/dropbox-connector.ts` (M0) — the connector/client/dispatch/route/test structure.
- **Message-content prior art:** `packages/api/src/server/connectors/slack-client.ts` (M17) — the message/thread model + history cursor.
- **Google OAuth reuse:** `packages/api/src/server/connectors/google-token-refresher.ts` + `google-drive-client.ts` (M12) — the same googleapis + Google refresher.
- **Descriptor prior art:** `.claude/knowledge-base/references/nango/packages/providers/providers.yaml` (Google/Gmail OAuth endpoints + scopes).

## ADRs

### ADR-1 — Reuse `googleapis` for the Gmail client (NOT raw fetch)

**Decision:** `gmail-client.ts` uses `google.gmail` from the already-installed `googleapis` package.
**Rejected alternative — raw fetch (as M0 Dropbox did):** rejected because `googleapis` is ALREADY a dependency (Google Drive uses it) — reusing an installed capability is `rules/parsimony-ladder.md` rung 4; the SDK knows Gmail's base64url body decoding + batch semantics (Rule 9). This is the INVERSE of M0's choice (Dropbox SDK was not installed) — same parsimony rule, different installed-state → different correct answer.

### ADR-2 — Reuse the Google OAuth app + refresher (one Google app for Drive + Gmail)

**Decision:** Gmail uses the SAME `GOOGLE_OAUTH_CLIENT_ID/SECRET` + Google `TokenRefresher` as Drive; only the Gmail scope is added to the descriptor.
**Rejected alternative — a separate Gmail OAuth app / refresher:** rejected — Google issues one refresh_token per (app, user, scopes); one app covering Drive + Gmail scopes is standard and avoids duplicate credential plumbing. The worker's `google` token-service branch already routes Google providers; a `gmail` branch reuses it.

## Dependencies

**No new runtime or dev dependencies** (ADR-1 — `googleapis` already installed).

| Package | Version | Change | Rule-9 justification |
|---|---|---|---|
| (none) | — | no dependency added | Gmail uses `google.gmail` from the installed `googleapis`; the SDK is the correct non-reinvented client for Gmail's base64url bodies. |

## Dependency Graph

```
Phase 1 (adapter, TDD unit)      →  Phase 2 (wiring + contract)        →  Phase 3 (isolation + integration)
  T1.1 gmailDescriptor ─┐
  T1.2 connector+client ┴─ hermetic (fake client)  →  T2.1 worker dispatch  →  T3.1 PG isolation
                                                       T2.2 connect route     T3.2 full-gate + CHANGELOG
                                                       T2.3 sync-lifecycle test
```
Phase 1 → Phase 2 → Phase 3.

## Phase 1 — Gmail adapter (descriptor + connector + client)

### T1.1 — `gmailDescriptor`

#### Why this step
Declarative Google-OAuth descriptor with the Gmail read scope (`https://www.googleapis.com/auth/gmail.readonly`). Rationale: mirror `googleDriveDescriptor` (`connector.ts`) with a different scope; reuse ADR-2 Google app.

#### Files to edit
- `packages/core/src/domain/connectors/connector.ts` — add `gmailDescriptor`.
- `packages/core/src/domain/connectors/connector.test.ts` — RED assertion.

#### TDD
- RED `test_gmail_descriptor_is_google_oauth_readonly`: asserts `gmailDescriptor.authMode === 'oauth2'`, `authorizationUrl` contains `accounts.google.com`, `authorizeParams.accessType === 'offline'`, and `defaultScopes` includes `https://www.googleapis.com/auth/gmail.readonly`.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_gmail_descriptor_is_google_oauth_readonly` asserts the four field values via `expect`.

#### DoD
- `pnpm --filter @usetheo/rag test connector` exits 0; typecheck + lint clean.

### T1.2 — `GmailClient` port + `createGmailConnector` + `createGmailClient`

#### Why this step
The adapter implements the `Connector` port over a `GmailClient` port (hermetic-testable with a fake); the concrete client wraps `googleapis` gmail(). `discover` = `messages.list` (first) + `history.list(historyId)` (incremental); `fetch` = `messages.get` → headers + decoded body → `fileToText`. Rationale: mirror the M0 Dropbox connector + Slack message model.

#### Files to edit
- `packages/api/src/server/connectors/gmail-connector.ts` (NEW) — `GmailClient` port, `createGmailConnector`, `GmailApiError`.
- `packages/api/src/server/connectors/gmail-client.ts` (NEW) — `createGmailClient(accessToken)` over googleapis.
- `packages/api/src/server/connectors/gmail-connector.test.ts` (NEW) — RED cases (fake client).

#### TDD
- RED `test_first_sync_lists_messages_and_captures_history_id`: fake `listMessages`→[m1], `getProfileHistoryId`→'H1'; `discover()` yields SourceRef `externalId==='m1'` and `nextCursor==='H1'`.
- RED `test_incremental_sync_uses_history_with_prior_cursor`: `discover('H1')` calls `listHistory('H1')`; a `messagesDeleted` history record maps to `removed:true`.
- RED `test_fetch_returns_message_headers_and_body_text`: `fetch(ref)` returns text containing the Subject header and the decoded body.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_first_sync_lists_messages_and_captures_history_id` asserts `externalId` + `nextCursor`.
- `test_incremental_sync_uses_history_with_prior_cursor` asserts `listHistory` called with `'H1'` and deleted→`removed:true`.
- `test_fetch_returns_message_headers_and_body_text` asserts the Subject + body appear in `SourceContent.text`.

#### DoD
- `pnpm --filter @usetheo/rag-api test gmail` exits 0; typecheck + lint clean.

## Phase 2 — Wiring (worker dispatch + connect route + sync lifecycle)

### T2.1 — Worker dispatch (builder + factory + token-service via Google branch)

#### Why this step
Register `gmail` so a connection builds a `GmailConnector` and resolves via the Google token service. Rationale: mirror M0's dispatch; the token-service `gmail` branch routes to `services.google` (ADR-2).

#### Files to edit
- `packages/api/src/worker.ts` — add `gmail` to `ConnectorBuilderSet` + factory branch + `bootWorker` builder; `buildTokenServiceFor` `gmail` branch → `services.google`.
- `packages/api/src/worker-boot.test.ts` — RED cases.

#### TDD
- RED `test_factory_builds_gmail_connector`: `buildConnectorFactory(builders)('gmail', tok).providerId === 'gmail'`.
- RED `test_token_service_resolves_gmail_via_google`: `buildTokenServiceFor({google})('gmail')` returns the google service.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_factory_builds_gmail_connector` asserts `providerId === 'gmail'`.
- `test_token_service_resolves_gmail_via_google` asserts the google service is returned.

#### DoD
- `pnpm --filter @usetheo/rag-api test worker` exits 0; typecheck + lint clean.

### T2.2 — `POST /v1/connectors/gmail/connect`

#### Why this step
Create a Gmail connection (refresh_token, encrypted, no-token-in-body, 503 fail-closed, rag:write). Rationale: mirror the M0 Dropbox route.

#### Files to edit
- `packages/api/src/server/handlers/connectors.ts` — add the Gmail connect route.
- `packages/api/tests/contract/connectors.contract.test.ts` — RED cases.

#### TDD
- RED `test_gmail_connect_requires_write_scope`: read-only key → 403.
- RED `test_gmail_connect_missing_refresh_token_is_422`: empty refresh_token → 422.
- RED `test_gmail_connect_persists_encrypted_and_returns_no_token`: 201, no token in body, ciphertext excludes plaintext.
- RED `test_gmail_connect_fails_closed_without_vault_503`: no vault → 503.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
- Vault unconfigured → 503 `connector_vault_unconfigured`.

#### Acceptance criteria
- The four RED cases assert 403 / 422 / (201 + no-token + ciphertext-excludes-plaintext) / 503 respectively.

#### DoD
- `pnpm --filter @usetheo/rag-api test connectors.contract` exits 0; typecheck + lint clean.

### T2.3 — Gmail sync lifecycle (fake client + real vault)

#### Why this step
Prove the end-to-end sync for Gmail (decrypt → refresh → discover → fetch → idempotent ingest → historyId cursor advance → status). Rationale: mirror the M0 Dropbox sync cases.

#### Files to edit
- `packages/api/src/server/connectors/connector-sync.test.ts` — add a Gmail branch + cases.

#### TDD
- RED `test_gmail_sync_ingests_each_message_with_external_id`: 2 messages → `ingested===2`, each external_id present, historyId cursor advanced.
- RED `test_gmail_resync_unchanged_is_noop_changed_bumps_version`: re-sync same message unchanged → no bump; changed → `bumped===1`.
- RED `test_gmail_deleted_message_deletes_document`: a `messagesDeleted` history record deletes the document.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
- Google token revoked (fake refresher throws `OAuthRevokedError`) → status `revoked`, sync skipped.

#### Acceptance criteria
- The three RED cases assert `ingested===2` + cursor advance; `bumped===1`; document deleted. The failure case asserts status `revoked`.

#### DoD
- `pnpm --filter @usetheo/rag-api test connector-sync` exits 0; typecheck + lint clean.

## Phase 3 — Isolation + Integration Validation

### T3.1 — Gmail PG isolation + encryption-at-rest

#### Why this step
Prove Model-B tenancy against real Postgres: a `gmail` connection is workspace-scoped, refresh_token encrypted at rest. Rationale: mirror the M0 isolation test; gated on `THEORAG_PG_URI`.

#### Files to edit
- `packages/api/tests/integration/gmail-connector-isolation-pg.integration.test.ts` (NEW).

#### TDD
- RED `test_gmail_connection_is_workspace_scoped`: a `gmail` connection for `default` is readable by `default`, undefined for `ws_b`; the stored credentials column excludes the plaintext refresh_token. Skips when `THEORAG_PG_URI` unset.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
(none — the test reads a stable DB state; no external provider I/O)

#### Acceptance criteria
- `test_gmail_connection_is_workspace_scoped` asserts owner-read defined, cross-tenant-read undefined, plaintext token absent; skips cleanly without `THEORAG_PG_URI`.

#### DoD
- `pnpm --filter @usetheo/rag-api test:integration gmail` passes with `THEORAG_PG_URI`, skips without.

### T3.2 — Integration Validation (full gate chain)

#### Why this step
The connector is not done until the full chain is green + CHANGELOG records it.

#### Files to edit
- `CHANGELOG.md` — `### Added` entry (ROADMAP-v4 M1 Gmail).

#### TDD
- No new unit; aggregate gate.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `pnpm --filter @usetheo/rag test` + `pnpm --filter @usetheo/rag-api test` each exit 0.
- typecheck + lint (both packages) exit 0; `pnpm --filter @usetheo/rag-api test:integration` Gmail isolation passes with `THEORAG_PG_URI` (or skips).
- `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}.

#### DoD
- All gates green; CHANGELOG updated; `/review` = READY_TO_MERGE.

## Coverage Matrix

| Goal claim / element | Task(s) |
|---|---|
| Gmail descriptor (Google OAuth + gmail.readonly) | T1.1 |
| Discover full + historyId incremental | T1.2, T2.3 |
| Fetch message headers + body → text | T1.2 |
| Reuse googleapis (zero new dep) | T1.2, ADR-1, Dependencies |
| Reuse Google OAuth app + refresher | T2.1, ADR-2 |
| Connect route (scope, no-token, encrypted, 503) | T2.2 |
| Idempotent sync (no-op / bump / delete) | T2.3 |
| Model-B isolation + encryption at rest | T3.1 |
| 100% functional WITHOUT live creds | all tests hermetic; T3.2 |
| Full-chain green | T3.2 |

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Gmail body is base64url + multipart (text/plain vs text/html parts) → wrong text extraction | HIGH | The client decodes the preferred part (text/plain, else text/html) and routes via `fileToText`; `test_fetch_returns_message_headers_and_body_text` asserts subject + body present. | plan |
| historyId expires (Gmail returns 404 for a too-old historyId) → full re-sync needed | MEDIUM | On a 404-historyId, fall back to a full `messages.list` (documented); a unit test simulates the expired-history path. | plan |
| Broad `gmail.readonly` scope consent friction | MEDIUM | Minimal read-only scope; documented; the connect flow only stores the refresh_token. | plan |
| Reusing one Google app for Drive+Gmail couples their scope-consent | LOW | Standard Google pattern (incremental auth); the descriptor lists only the Gmail scope for a Gmail connection. | plan |

## Unresolved Questions

(none — every decision is resolved at plan time)

## Failure scenarios

External I/O = the Gmail API (via googleapis) + Postgres (integration only). Scenarios:
- **Token revoked** (`invalid_grant`) → `OAuthRevokedError`, status → `revoked`, skip (fail-closed) — T2.3.
- **historyId expired (404)** → fall back to full `messages.list` (no data loss) — T1.2.
- **Gmail 429 / 5xx** → typed `GmailApiError`; cursor intact so next run retries — T1.2.
- **Vault unconfigured** → connect route 503 — T2.2.

## Global Definition of Done

- All Phase 1–3 task DoD met.
- `pnpm --filter @usetheo/rag test` + `pnpm --filter @usetheo/rag-api test` exit 0; typecheck + lint (both) exit 0.
- `pnpm --filter @usetheo/rag-api test:integration` Gmail isolation passes with `THEORAG_PG_URI` (skips without) — zero live Gmail env.
- File-size budget: each new file < 250 LoC.
- CHANGELOG `### Added` entry (ROADMAP-v4 M1).
- `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; `/review` = READY_TO_MERGE.
- No new dependency (ADR-1).
