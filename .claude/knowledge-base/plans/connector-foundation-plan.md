---
slug: connector-foundation
milestone_id: M12
created_at: 2026-07-03
goal: Add a pluggable Connector foundation with a Google Drive OAuth adapter that syncs Drive files into a collection via M11 external_id re-ingest, measured by a hermetic unit + real-Postgres suite passing green.
---

# Plan: Connector Foundation + Google Drive (OAuth)

> **Version 1.0** — Opens the platform direction. A domain `Connector` port (DIP) + an OAuth credential vault (workspace-scoped, AES-256-GCM) + a `GoogleDriveConnector` adapter (`googleapis`/`google-auth-library`) + a pg-boss connector-sync worker that maps each Drive file to a stable `external_id` and ingests via the **M11 re-ingest** primitive (unchanged = no-op, changed = version bump). Grounded in the connector-foundation blueprint (Nango/Composio/Superglue). theo-rag keeps its answer-quality + isolation edge; connectors ADD an ingestion surface.

## Goal

> "Add a pluggable `Connector` foundation with a Google Drive OAuth adapter that syncs Drive files into a collection via the M11 `external_id` re-ingest primitive (unchanged = no-op, changed = version bump), measured by a hermetic unit + real-Postgres suite — incl. a credential-vault round-trip test, an OAuth-refresh-before-expiry test, a Drive-sync-to-reingest test, and a cross-tenant connection-isolation test against real Postgres — passing green."

## Context

M12 opens the platform direction ([[project-connectors-platform-pivot]]). The connector-foundation blueprint (SHIPPABLE 98.8, `knowledge-base/discoveries/blueprints/connector-foundation-blueprint.md`) locked four decisions from Nango (mature OSS runtime), Composio (OSS SDK), and Superglue (AI-native): D1 the `Connector` port is a domain interface (DIP) + declarative descriptor + code adapter; D2 the boundary — the per-tenant credential vault + sync execution + cursor live in theo-rag (data plane, workspace-scoped), the OAuth app secret comes from env config; D3 incremental sync = cursor + pg-boss + M11 re-ingest (Rule 9: reuse `googleapis`/`google-auth-library`/`node:crypto`/`pg-boss`). This milestone builds directly on M11 (`knowledge-base/plans/ingest-robustness-plan.md`): a Drive file maps to a stable `external_id` (its `fileId`), so a re-sync that finds it unchanged is an idempotent no-op and a changed file bumps the document version.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Why it exists today | Invariants to preserve |
|---|---|---|---|
| `packages/core/src/infrastructure/db/schema.ts` | 512 | Drizzle schema; tables end at `admin_bootstrap` (:505) | ADD `connections` table additively; every row carries `workspace_id` |
| `packages/core/src/infrastructure/db/migrations/0016_connections.sql` (NEW) | 0 | (connections table migration) | Journaled additive migration; workspace_id FK cascade |
| `packages/api/src/server/queue/queue.ts` | ~50 | `JOB_NAMES` + `resolveQueue` | ADD `CONNECTOR_SYNC` job name; existing names unchanged |
| `packages/api/src/worker.ts` | ~360 | pg-boss `work()` handlers; INGEST_DOCUMENT at :342 | ADD a CONNECTOR_SYNC handler; existing handlers unchanged |
| `packages/api/src/server/handlers/documents.ts` | ~880 | ingest handlers; M11 re-ingest in `createOrReturnCached` (:370, not exported) | EXTRACT the re-ingest orchestration into an exported service both the handler + the sync call (DRY) |
| `packages/core/src/domain/connectors/connector.ts` (NEW) | 0 | domain `Connector` port + provider descriptor | DIP — no provider SDK in the domain layer |
| `packages/api/src/server/connectors/credential-vault.ts` (NEW) | 0 | AES-256-GCM encrypt/decrypt + never-log | key from env; tokens never logged/returned |
| `packages/api/src/server/connectors/oauth-token-service.ts` (NEW) | 0 | OAuth refresh-before-expiry (google-auth-library) | refresh 5-min-before-expiry; typed errors |
| `packages/api/src/server/connectors/google-drive-connector.ts` (NEW) | 0 | Drive adapter (googleapis: files.list/export/changes) | infra layer; holds googleapis |
| `packages/api/src/server/connectors/connector-sync.ts` (NEW) | 0 | sync service: discover→fetch→external_id→re-ingest→cursor | workspace-scoped; reuses M11 re-ingest |
| `packages/api/src/server/store/connections-store*.ts` (NEW) | 0 | connections repository (interface + pg + in-memory) | workspace-scoped CRUD + cursor + status |
| `packages/api/src/server/handlers/connectors.ts` (NEW) | 0 | API routes: create connection, trigger sync | scope-gated `rag:write`; app secret from env |

### Current callers / dependents

- **Symbol:** `createOrReturnCached` (`documents.ts:370`) — currently called only by the 3 ingest routes. The extracted `resolveIngest` service will be called by those routes AND the connector sync.
- **Symbol:** `JOB_NAMES` (`queue.ts:26`) — consumed by `worker.ts` + the ingest enqueuer. Adding `CONNECTOR_SYNC` is additive.
- **Symbol:** the `connections` table — new; read by the connections store + the sync worker.

### Domain glossary

- **Connector** — a domain port (`discover`/`fetch`/`providerId`) enumerating + pulling sources from an external provider.
- **Connection** — a per-tenant, workspace-scoped instance of a connector with encrypted OAuth credentials + a sync cursor + a status.
- **Provider descriptor** — declarative config for a provider (auth mode, URLs, scopes, base URL) — Nango `providers.yaml` analogue.
- **Cursor** — the incremental-sync token (Google Drive `startPageToken`); persisted per connection.
- **Credential vault** — AES-256-GCM encrypt-at-rest of OAuth tokens (`node:crypto`, key from env), never logged/returned.
- **Sync run** — discover sources → fetch content → map each to a stable `external_id` (Drive `fileId`) → M11 re-ingest → advance cursor.

### Architecture boundaries affected

Per `rules/architecture.md`: the domain declares the `Connector` port (DIP); the `GoogleDriveConnector` adapter (infrastructure) implements it holding `googleapis`. The credential vault + OAuth token service + connections store + sync worker live in the api layer. The OAuth app secret is injected from env (a platform secret, one per deployment — NOT per-tenant). Per `theo-data/CLAUDE.md`: every `connections` row carries `workspace_id`; the vault + sync are workspace-scoped (invariant `workspace_id == tenant_id`). Per blueprint D2: the browser OAuth redirect may later be fronted by the edge; for v1 theo-rag exposes the authorize-URL + callback routes with the app secret from env (documented in ADR D2 below).

## Prior Art & Related Work

- **Internal blueprint:** `knowledge-base/discoveries/blueprints/connector-foundation-blueprint.md` — D1 (`Connector` port DIP), D2 (boundary: vault in theo-rag, app secret env), D3 (cursor + pg-boss + M11 re-ingest). SHIPPABLE 98.8.
- **Reference projects:** `knowledge-base/references/nango/packages/shared/lib/clients/oauth2.client.ts:84` (refresh-before-use), `.../types/lib/connection/db.ts:19` (encrypted_credentials+iv+tag), `.../providers/providers.yaml:8860` (google OAuth `access_type=offline`+`prompt=consent`), `.../shared/lib/services/sync/sync.service.ts:125` (cursor); `knowledge-base/references/composio/ts/packages/core/src/models/AuthScheme.ts:17` (status model); `knowledge-base/references/superglue/packages/core/utils/oauth-token-refresh.ts:19` (5-min refresh margin, no-KMS vault).
- **theo-rag shipped infra (REUSED):** M11 `external_id` re-ingest (`documents.ts` `createOrReturnCached`), pg-boss queue (`queue.ts`/`worker.ts`), drizzle schema + migrations, webhook HMAC-signing discipline (secret handling precedent).
- **Rules:** `rules/architecture.md` (DIP), `rules/parsimony-ladder.md` (reuse googleapis/google-auth-library/node:crypto/pg-boss), `rules/error-handling.md` (typed OAuth errors at the boundary), `rules/testing.md` (hermetic OAuth test, § 4.1 edge vs negative), `theo-data/CLAUDE.md` (workspace_id isolation).

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `drizzle-orm` | (as declared) | npm | connections table + migration + queries |
| `pg-boss` | (as declared) | npm | the connector-sync scheduled job (Rule 9 — no new scheduler) |
| `zod` | (as declared) | npm | connection + provider-descriptor schemas |

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale (libs evaluated) | Why this one |
|---|---|---|---|---|
| `googleapis` | `^173` (latest stable, CVE-clean) | npm | Evaluated: hand-rolled Drive REST (rejected — reimplements files.list/export/changes + pagination + retries); `@googleapis/drive` scoped pkg (viable but `googleapis` is the canonical umbrella) | Official Google Drive client — `files.list`/export/`changes` + typed responses |
| `google-auth-library` | `^10` (latest stable, CVE-clean) | npm | Evaluated: `simple-oauth2` (generic, Nango's choice — rejected, doesn't know Google refresh semantics); hand-rolled token refresh (rejected — Rule 9) | Official Google OAuth2 client — authorize URL + token exchange + refresh, native Drive scopes |

### Removed

| Package | Last version | Why removed |
|---|---|---|
| (none) | | |

## Objective

- [ ] Sub-goal 1 — `connections` table (workspace-scoped) with `provider_id`, `status` (active/expired/revoked/error), AES-256-GCM `encrypted_credentials`+`iv`+`tag`, `cursor`, `collection_id`, journaled migration.
- [ ] Sub-goal 2 — credential vault: `node:crypto` AES-256-GCM encrypt/decrypt round-trips; tokens never logged/returned; key from env.
- [ ] Sub-goal 3 — domain `Connector` port (DIP) + a Google Drive provider descriptor; no provider SDK in the domain.
- [ ] Sub-goal 4 — OAuth token service: refresh-before-expiry (5-min margin), typed errors (expired/revoked); `GoogleDriveConnector` adapter (`googleapis`: `files.list`/export/`changes` cursor).
- [ ] Sub-goal 5 — connector-sync service: discover→fetch→map to `external_id`→ M11 re-ingest→advance cursor; runs as a pg-boss `CONNECTOR_SYNC` job; API routes to create a connection + trigger a sync (scope-gated `rag:write`).
- [ ] Sub-goal 6 — cross-tenant isolation: connection + credentials + synced documents scoped by `workspace_id`; failure scenarios (token expired/revoked, Drive 429/5xx, deleted file) handled with typed errors.

## ADRs

### D1 — `Connector` is a domain port (DIP); providers are declarative + a code adapter

**Decision:** a domain `Connector` interface (`discover`/`fetch`/`providerId`) + a declarative provider descriptor + a `GoogleDriveConnector` adapter (infra) holding `googleapis`. No provider SDK in the domain.
**Rationale:** all three references separate a declarative descriptor from the API code (blueprint Q5); DIP keeps the domain testable/swappable (`rules/architecture.md`).
**Alternatives considered:** code-only connectors (rejected — no catalog); a Nango-style runtime executing user sync code (rejected — YAGNI + code-execution security surface).

### D2 — v1 vault + OAuth routes live in theo-rag (app secret from env); edge-fronting deferred

**Decision:** the per-tenant `Connection` vault (AES-256-GCM, workspace-scoped) + the OAuth authorize-URL + callback token-exchange routes live in theo-rag; the Google app `client_id`/`client_secret` come from env config (a platform secret, one per deployment). The sync execution + cursor live in theo-rag.
**Rationale:** blueprint D2 — Nango + Composio both put credentials at a control plane separate from the sync runtime, but theo-rag is one data-plane service and theo-cloud is ours (EC-1/EC-2); the per-tenant tokens sit next to the workspace-isolated documents they feed (`theo-data/CLAUDE.md`). Owning the OAuth routes in theo-rag keeps M12 independently shippable + hermetic-testable with NO cross-repo blocker.
**Alternatives considered:** (a) all OAuth + creds at the edge, theo-rag gets a short-lived token per sync (rejected for v1 — needs a new theo-cloud credential service = cross-repo blocker; revisit M13); (b) hard-code the app secret in theo-rag source (rejected — secret in VCS; env injection only).
**Consequences:** a `connections` table + vault + OAuth routes in theo-rag; env `GOOGLE_OAUTH_CLIENT_ID`/`GOOGLE_OAUTH_CLIENT_SECRET`/`CONNECTOR_VAULT_KEY`; a follow-up ADR in M13 may move the vault to the edge.

### D3 — Incremental sync = cursor + pg-boss + M11 re-ingest; extract a shared ingest service

**Decision:** the connector-sync service enumerates Drive files, maps each to `external_id = fileId`, and ingests via an EXTRACTED `resolveIngest` service (the M11 re-ingest orchestration lifted out of `createOrReturnCached` so the handler AND the sync share it — DRY). The Drive `startPageToken` is the persisted cursor; re-syncs scheduled via `pg-boss` (`CONNECTOR_SYNC` job).
**Rationale:** M11 built the idempotent re-sync primitive; pg-boss is already the ingest queue (blueprint D3, Rule 9). Extracting the shared service avoids duplicating the 3-axis precedence.
**Alternatives considered:** the sync self-POSTs to the HTTP ingest route (rejected — an internal HTTP hop + auth ceremony); a Nango-style custom scheduler/orchestrator (rejected — YAGNI, pg-boss covers v1).

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Secret handling (OAuth tokens are credentials) | High | AES-256-GCM at rest, key from env, never log/return tokens (redact), `.env` gitignored; a negative test asserts a token never appears in a serialized connection | impl |
| Cross-repo boundary drift (edge should own OAuth later) | Medium | D2 documents the v1 split + the M13 migration path; app secret is env-injected, not hard-coded | impl |
| Google API failure modes (token expired/revoked, 429/5xx) | Medium | typed errors + refresh-before-expiry + backoff; failure-scenario tests (see § Failure scenarios) | impl |
| Stale-document drift (a Drive file deleted at source) | Medium | the sync marks a removed source (delete/tombstone) — decided in T5.1; a test covers it | impl |
| Scope explosion (OAuth + vault + Drive + sync in one milestone) | Medium | v1 is the FOUNDATION + ONE connector; Notion/Slack/S3 are M13+ | impl |

## Unresolved Questions

- Q1 — deleted-source policy: delete the theo-rag document or tombstone it? Resolved at T5.1 → **delete** the document (the corpus should not answer from a source the user removed); a test asserts it.
- Q2 — (none further — the blueprint ADRs resolve the port, boundary, vault, and sync mechanism).

## Dependency Graph

```
Phase 1 (connections table + vault) ──▶ Phase 2 (Connector port + OAuth token service) ──▶ Phase 3 (GoogleDriveConnector adapter)
Phase 1 ──▶ Phase 4 (extract resolveIngest + sync service + worker + routes)
Phase 3 ──▶ Phase 4
Phase 4 ──▶ Phase 5 (isolation + failure scenarios + integration validation)
```

---

## Phase 1: connections table + credential vault

### T1.1 — `connections` table + migration

#### Objective
A workspace-scoped `connections` table exists with encrypted-credential columns + cursor + status.

#### Why this step (action + reasoning)
1. **What:** add a `connections` pgTable (`id`, `workspace_id` FK cascade, `collection_id` FK, `provider_id`, `status`, `encrypted_credentials`, `credentials_iv`, `credentials_tag`, `cursor`, `created_at`, `updated_at`); journaled migration 0016.
2. **Why now:** every later phase reads/writes a connection; D2 makes it workspace-scoped.

#### Evidence
`schema.ts:505` (admin_bootstrap — where the table goes); blueprint D2 + `nango/.../connection/db.ts:19` (encrypted_credentials+iv+tag).

#### Files to edit
```
packages/core/src/infrastructure/db/schema.ts — connections pgTable
packages/core/src/infrastructure/db/migrations/0016_connections.sql — NEW (drizzle-kit generate)
packages/api/src/server/store/... — a test asserting the row shape
```

#### Deep Dives
- Isolation: `workspace_id` NOT NULL FK cascade (mirrors `documents`); status enum text.
- Edge: `cursor` nullable (null before the first sync).

#### TDD

RED: test_connections_row_carries_workspace_and_encrypted_columns() — a created connection row has workspace_id + encrypted_credentials/iv/tag + null cursor
GREEN: add the table + migration
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag build && pnpm --filter @usetheo/rag-api test connections`

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] Migration generated + journaled; `drizzle-kit migrate` applies exit 0 against real Postgres
- [ ] A connection row carries `workspace_id` + the 3 credential columns — asserted by `pnpm --filter @usetheo/rag-api test`
- [ ] Pass: `pnpm -r lint` zero warnings; file ≤ 500 lines; `pnpm -r typecheck` exits 0

#### DoD
- [ ] `pnpm -r test` + `pnpm -r typecheck` + `pnpm -r lint` all green

### T1.2 — Credential vault (AES-256-GCM, never-log)

#### Objective
`encryptCredentials`/`decryptCredentials` round-trip; tokens never appear in logs/serialized output.

#### Why this step (action + reasoning)
1. **What:** a `credential-vault.ts` using `node:crypto` `createCipheriv('aes-256-gcm', key, iv)` — encrypt returns `{ciphertext, iv, tag}`, decrypt reverses; key from `CONNECTOR_VAULT_KEY` env (32 bytes). A `redactCredentials` helper for logging.
2. **Why now:** the OAuth service (T2.2) + the connections store persist encrypted tokens.

#### Evidence
blueprint Q6 + `nango/.../connection/db.ts:19` (GCM iv+tag); `superglue/.../oauth-token-refresh.ts` (no-KMS AES); Rule 9 (node:crypto stdlib, rung 2).

#### Files to edit
```
packages/api/src/server/connectors/credential-vault.ts — NEW
packages/api/src/server/connectors/credential-vault.test.ts — NEW
```

#### Deep Dives
- Security: key length validated (32 bytes) at construction — fail-fast typed error if misconfigured (`rules/error-handling.md`).
- Negative: decrypt with a wrong tag → typed `CredentialDecryptError`, never a silent empty string.

#### TDD

RED: test_vault_encrypt_then_decrypt_round_trips() — decrypt(encrypt(secret)) === secret
RED: test_vault_decrypt_with_tampered_tag_throws_typed_error() — tampered tag → CredentialDecryptError
RED: test_vault_redacts_tokens_never_logs_plaintext() — redactCredentials output contains no token substring
RED: test_vault_rejects_wrong_key_length_at_construction() — non-32-byte key → typed config error
GREEN: implement the vault
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test credential-vault`

#### Concurrency tests

(none — single-threaded) — pure crypto, no shared state.

#### Acceptance Criteria
- [ ] `decrypt(encrypt(x)) === x` for a sample token — asserted by `pnpm --filter @usetheo/rag-api test`
- [ ] A tampered tag throws `CredentialDecryptError` (typed) — asserted
- [ ] `redactCredentials` output contains no plaintext token substring — asserted
- [ ] Pass: `pnpm -r lint` zero warnings; file ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` + `pnpm -r typecheck` + `pnpm -r lint` all green

---

## Phase 2: Connector port + OAuth token service

### T2.1 — Domain `Connector` port + Google Drive provider descriptor

#### Objective
A domain `Connector` interface + a declarative Google Drive provider descriptor exist (no provider SDK in the domain).

#### Why this step (action + reasoning)
1. **What:** `connector.ts` in the domain: `interface Connector { discover(cursor?): AsyncIterable<SourceRef>; fetch(ref): Promise<SourceContent>; readonly providerId: string }` + a `SourceRef`/`SourceContent` type + a `googleDriveDescriptor` (auth mode, authorize/token URLs, default scopes, base URL).
2. **Why now:** the adapter (T3.1) implements the port; the sync (T4.2) consumes it.

#### Evidence
blueprint Q5 + `nango/.../types/lib/providers/provider.ts:47` (BaseProvider) + `providers.yaml:8860` (google descriptor).

#### Files to edit
```
packages/core/src/domain/connectors/connector.ts — NEW (port + descriptor + types)
packages/core/src/domain/connectors/connector.test.ts — NEW
```

#### Deep Dives
- DIP: the domain declares the port; NO `googleapis` import in the domain file.
- The descriptor encodes Google's `access_type=offline`+`prompt=consent` (EC-4).

#### TDD

RED: test_google_drive_descriptor_requests_offline_access_and_consent() — descriptor authorize params include access_type=offline + prompt=consent (so a refresh_token is issued)
GREEN: define the port + descriptor
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag test connector`

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] The Google Drive descriptor's authorize params include `access_type=offline` + `prompt=consent` — asserted by `pnpm --filter @usetheo/rag test`
- [ ] No `googleapis` import in the domain `connector.ts` — asserted by `grep -c googleapis packages/core/src/domain/connectors/connector.ts` returning `0` in a test
- [ ] Pass: `pnpm -r lint` zero warnings; file ≤ 500 lines; `pnpm -r typecheck` exits 0

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` + `pnpm -r typecheck` + `pnpm -r lint` all green

### T2.2 — OAuth token service (refresh-before-expiry, typed errors)

#### Objective
The OAuth service refreshes an access token before expiry and raises typed errors on expired/revoked.

#### Why this step (action + reasoning)
1. **What:** `oauth-token-service.ts` using `google-auth-library` `OAuth2Client`: `getAccessToken(connection, now)` — if `expires_at - now < 5min`, refresh via the stored `refresh_token`, persist the new encrypted token, return the access token; a revoked refresh_token → typed `OAuthRevokedError`. An injected `now` clock for determinism.
2. **Why now:** the Drive adapter (T3.1) needs a fresh access token per call; the sync (T4.2) drives it.

#### Evidence
blueprint Q6 + `nango/.../oauth2.client.ts:84` (getFreshOAuth2Credentials) + `superglue/.../oauth-token-refresh.ts:19` (5-min margin); `google-auth-library` OAuth2Client.

#### Files to edit
```
packages/api/src/server/connectors/oauth-token-service.ts — NEW
packages/api/src/server/connectors/oauth-token-service.test.ts — NEW (mock the google token endpoint)
```

#### Deep Dives
- Determinism: inject `now: () => Date` + a mockable token endpoint (nock/msw) — no live Google.
- Negative: a revoked/`invalid_grant` refresh → `OAuthRevokedError`; the connection status flips to `revoked`.
- Refresh-before-expiry uses the vault (T1.2) to decrypt the refresh_token + re-encrypt the new token.

#### TDD

RED: test_oauth_refreshes_when_access_token_within_5min_of_expiry() — near-expiry → a refresh call fires, new token persisted (encrypted)
RED: test_oauth_uses_cached_token_when_not_near_expiry() — far-from-expiry → no refresh call
RED: test_oauth_revoked_refresh_token_raises_typed_error_and_flips_status() — invalid_grant → OAuthRevokedError + status revoked
GREEN: implement the service
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test oauth-token-service`

#### Concurrency tests

(none — single-threaded) — a concurrent double-refresh is bounded by the per-connection sync being single-flight, asserted in T4.2.

#### Acceptance Criteria
- [ ] Near-expiry triggers exactly one refresh; the new token is persisted encrypted — asserted by `pnpm --filter @usetheo/rag-api test` with a mocked token endpoint + injected clock
- [ ] A revoked refresh_token raises `OAuthRevokedError` (typed) + flips status to `revoked` — asserted
- [ ] Pass: `pnpm -r lint` zero warnings; file ≤ 500 lines; coverage ≥ 90% on changed lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` + `pnpm -r typecheck` + `pnpm -r lint` all green

---

## Phase 3: Google Drive connector adapter

### T3.1 — `GoogleDriveConnector` (files.list / export / changes cursor)

#### Objective
The adapter enumerates Drive files (`discover`) + pulls content (`fetch`) via `googleapis`, tracking the `changes` cursor.

#### Why this step (action + reasoning)
1. **What:** `google-drive-connector.ts` implementing `Connector`: `discover(cursor?)` → initial `files.list` (or `changes.list(pageToken)` when a cursor exists) yielding `SourceRef{fileId, name, mimeType, modifiedTime}`; `fetch(ref)` → `files.export`/`files.get` to text; expose the new `startPageToken` as the next cursor. Uses the OAuth service (T2.2) for the access token.
2. **Why now:** the sync (T4.2) consumes this to produce ingest inputs.

#### Evidence
blueprint Q4 + `providers.yaml:8860,9027` (google-drive) + Drive `changes`/`startPageToken`; DIP (`rules/architecture.md`).

#### Files to edit
```
packages/api/src/server/connectors/google-drive-connector.ts — NEW
packages/api/src/server/connectors/google-drive-connector.test.ts — NEW (mock googleapis)
```

#### Deep Dives
- Incremental: first sync → `files.list` + `changes.getStartPageToken`; subsequent → `changes.list(pageToken)` returning only deltas + a new token.
- Failure: a 429/5xx from Drive → backoff/typed `DriveApiError` (see § Failure scenarios).
- A file with no exportable text (binary) → skipped with a logged reason (not a crash).

#### TDD

RED: test_discover_first_sync_lists_files_and_returns_start_page_token() — no cursor → files.list + a startPageToken cursor
RED: test_discover_incremental_uses_changes_list_with_prior_cursor() — with cursor → changes.list(pageToken), only deltas
RED: test_fetch_exports_a_doc_to_text() — fetch(ref) returns text content
RED: test_drive_429_raises_typed_DriveApiError() — a 429 response → typed DriveApiError (no crash)
GREEN: implement the adapter (mock googleapis)
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test google-drive-connector`

#### Concurrency tests

(none — single-threaded) — one sync run at a time.

#### Acceptance Criteria
- [ ] First `discover` calls `files.list` + returns a `startPageToken` cursor; incremental `discover` calls `changes.list` — asserted with mocked `googleapis`
- [ ] `fetch` returns text for an exportable doc — asserted
- [ ] A Drive 429 raises a typed `DriveApiError` — asserted
- [ ] Pass: `pnpm -r lint` zero warnings; file ≤ 500 lines; coverage ≥ 90% on changed lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` + `pnpm -r typecheck` + `pnpm -r lint` all green

---

## Phase 4: sync service + worker + routes

### T4.1 — Extract a shared `resolveIngest` service (M11 re-ingest, DRY)

#### Objective
The M11 re-ingest orchestration is an exported service the ingest handler AND the connector sync both call.

#### Why this step (action + reasoning)
1. **What:** lift the sha256→idempotency_key→external_id precedence + version-bump + chunk-purge from `createOrReturnCached` into an exported `resolveIngest(deps, workspaceId, input)` returning a discriminated result (created / cached / version_bumped / conflict). Re-point the 3 ingest routes at it (behavior unchanged — the M11 tests stay green).
2. **Why now:** the sync (T4.2) reuses M11's idempotent re-ingest without an HTTP hop (D3, DRY).

#### Evidence
`documents.ts:370` (`createOrReturnCached`); M11 plan (the precedence); DRY (`rules/parsimony-ladder.md`).

#### Files to edit
```
packages/api/src/server/handlers/documents.ts — extract resolveIngest; routes call it
packages/api/src/server/ingest/resolve-ingest.ts — NEW (the extracted service) [or co-located]
packages/api/tests/... — existing M11 tests stay green (regression proof)
```

#### Deep Dives
- Behavior preservation: the extraction is a pure refactor — the M11 contract tests (documents-reingest) MUST stay green unchanged.
- The service returns a typed result the sync maps to a per-file sync outcome.

#### TDD

RED: test_resolve_ingest_matches_handler_behavior_for_the_3_axes() — same sha256 no-op / idempotency replay / external_id bump results as the M11 handler
GREEN: extract the service; re-point routes
REFACTOR: the routes become thin callers
VERIFY: `pnpm --filter @usetheo/rag-api test documents-reingest resolve-ingest`

#### Concurrency tests

(none — single-threaded) — the DB-level race recovery is unchanged from M11.

#### Acceptance Criteria
- [ ] All M11 `documents-reingest` tests stay green after the extraction (behavior preserved) — asserted by `pnpm --filter @usetheo/rag-api test`
- [ ] `resolveIngest` returns a typed discriminated result — asserted
- [ ] Pass: `pnpm -r lint` zero warnings; file ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` + `pnpm -r typecheck` + `pnpm -r lint` all green

### T4.2 — Connector sync service + CONNECTOR_SYNC worker

#### Objective
A sync run discovers Drive files, ingests each via `resolveIngest`, advances the cursor, and runs as a pg-boss job.

#### Why this step (action + reasoning)
1. **What:** `connector-sync.ts`: given a connection, build the `GoogleDriveConnector`, `discover` sources, `fetch` each, map to `CreateDocumentInput{external_id: fileId, collection_id, ...}`, call `resolveIngest`, persist the new cursor + status. Register a `CONNECTOR_SYNC` pg-boss job (`queue.ts` + `worker.ts`) that runs it single-flight per connection.
2. **Why now:** this is the payoff — the incremental sync (D3).

#### Evidence
blueprint D3 + `nango/.../sync.service.ts:125` (cursor); `queue.ts:26` (JOB_NAMES); `worker.ts:342` (INGEST_DOCUMENT handler pattern).

#### Files to edit
```
packages/api/src/server/connectors/connector-sync.ts — NEW
packages/api/src/server/queue/queue.ts — add CONNECTOR_SYNC to JOB_NAMES
packages/api/src/worker.ts — register the CONNECTOR_SYNC handler
packages/api/src/server/connectors/connector-sync.test.ts — NEW
```

#### Deep Dives
- Idempotent re-sync: unchanged file (same sha256) → resolveIngest no-op; changed → version bump. A deleted source → delete the theo-rag document (Q1 resolved).
- Cursor advance ONLY after a successful run (a mid-sync failure leaves the old cursor → the next run retries the delta).
- Single-flight: a connection already syncing does not start a second concurrent run (a lock/status guard).

#### TDD

RED: test_sync_ingests_each_discovered_file_via_resolve_ingest() — 3 files → 3 resolveIngest calls with external_id=fileId
RED: test_sync_unchanged_file_is_a_noop_changed_bumps_version() — re-sync: unchanged → no-op, changed → version bump
RED: test_sync_deleted_source_deletes_the_document() — a removed Drive file → the document is deleted
RED: test_sync_advances_cursor_only_on_success() — a mid-sync failure leaves the prior cursor
GREEN: implement the sync + register the job
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test connector-sync`

#### Concurrency tests

A per-connection sync is single-flight against concurrent CONNECTOR_SYNC jobs (a race on the same connection). Test `test_sync_is_single_flight_per_connection()` starts a sync, fires a second concurrent job for the same connection while the first is in-flight, and asserts the second is a no-op — an atomic-counter invariant (a compare-and-set on `status='syncing'` — the second job observes `syncing` and exits). This is a concurrent test proving a race between two sync jobs cannot double-ingest.

#### Acceptance Criteria
- [ ] A sync ingests each discovered file via `resolveIngest` with `external_id = fileId` — asserted by `pnpm --filter @usetheo/rag-api test`
- [ ] A re-sync of an unchanged file is a no-op; a changed file bumps the version — asserted
- [ ] A deleted Drive source deletes the theo-rag document — asserted
- [ ] The cursor advances only on a successful run — asserted
- [ ] A second concurrent sync for the same connection is skipped (single-flight) — asserted
- [ ] Pass: `pnpm -r lint` zero warnings; file ≤ 500 lines; coverage ≥ 90% on changed lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` + `pnpm -r typecheck` + `pnpm -r lint` all green

### T4.3 — Connector API routes (create connection, trigger sync)

#### Objective
Scope-gated routes create a connection (store the encrypted OAuth credential) and trigger a sync.

#### Why this step (action + reasoning)
1. **What:** `connectors.ts` handlers: `POST /v1/connectors/google-drive/connect` (accepts an OAuth `refresh_token` OR returns the authorize URL; app secret from env), `POST /v1/connectors/:id/sync` (enqueue CONNECTOR_SYNC). Both `requireScopeOnPrincipal('rag:write')`. A connections store (interface + pg + in-memory).
2. **Why now:** the routes are the caller that wires the foundation end-to-end (wiring triad).

#### Evidence
blueprint D2 + `documents.ts:558` (registerDocumentsRoutes pattern); scope-gating (`per-verb-scope` precedent).

#### Files to edit
```
packages/api/src/server/handlers/connectors.ts — NEW
packages/api/src/server/store/connections-store.ts — NEW (interface + in-memory)
packages/api/src/server/store/connections-store-pg.ts — NEW (pg impl)
packages/api/src/server/app.ts — register the connector routes + deps
packages/api/tests/contract/connectors.contract.test.ts — NEW
```

#### Deep Dives
- Isolation: the connection is stamped with the Principal's `workspaceId` (never the body).
- Security: the stored refresh_token is encrypted via the vault; the response NEVER echoes the token.
- Scope: both routes `rag:write` (a read key is 403).

#### TDD

RED: test_connect_stores_encrypted_credential_scoped_to_workspace() — connect stamps workspace_id + encrypts the token; response has no token
RED: test_connect_requires_rag_write_scope() — a read-only key → 403
RED: test_sync_route_enqueues_connector_sync_job() — POST /sync enqueues CONNECTOR_SYNC
GREEN: implement the routes + store
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test connectors`

#### Concurrency tests

(none — single-threaded) — stateless handlers.

#### Acceptance Criteria
- [ ] `connect` stamps `workspace_id` from the Principal + stores the token encrypted; the response body contains no token — asserted by `pnpm --filter @usetheo/rag-api test`
- [ ] Both routes are `rag:write` (a read key → 403) — asserted
- [ ] `POST /sync` enqueues `CONNECTOR_SYNC` — asserted
- [ ] Pass: `pnpm -r lint` zero warnings; file ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` + `pnpm -r typecheck` + `pnpm -r lint` all green

---

## Phase 5: isolation + failure scenarios + integration validation

### T5.1 — Cross-tenant connection isolation (real Postgres)

#### Objective
A connection + its credentials + its synced documents never cross a tenant boundary.

#### Why this step (action + reasoning)
1. **What:** a real-PG test — tenant A and tenant B each create a Google Drive connection; A's sync ingests only into A's collection; `checkExternalId`/connection lookups are workspace-scoped; B cannot read A's connection or credential.
2. **Why now:** invariant `workspace_id == tenant_id` (`theo-data/CLAUDE.md`) — any credential-bearing feature MUST prove isolation.

#### Files to edit
```
packages/api/tests/integration/connector-isolation-pg.integration.test.ts — NEW
```

#### TDD

RED: test_connection_lookup_is_workspace_scoped() — B cannot resolve A's connection
RED: test_sync_ingests_only_into_the_owning_workspace() — A's sync never writes B's documents
GREEN: (isolation from the workspace-scoped store) — passes
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test:integration connector-isolation` (real Postgres)

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] B cannot resolve A's connection/credential against real Postgres — asserted by `pnpm --filter @usetheo/rag-api test:integration`
- [ ] A's sync ingests only into A's workspace — asserted
- [ ] Pass: `pnpm -r lint` zero warnings

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test:integration` green (real PG) + `pnpm -r typecheck` + `pnpm -r lint` all green

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | connections table + migration | T1.1 | workspace-scoped table + journaled migration |
| 2 | credential vault (encrypt/never-log) | T1.2 | AES-256-GCM + redaction + typed errors |
| 3 | Connector port (DIP) + descriptor | T2.1 | domain interface + Google Drive descriptor |
| 4 | OAuth refresh + typed errors | T2.2 | google-auth-library refresh-before-expiry |
| 5 | Google Drive adapter (list/export/changes) | T3.1 | googleapis + cursor |
| 6 | shared re-ingest service (DRY) | T4.1 | extract resolveIngest (M11 preserved) |
| 7 | sync service + worker + cursor | T4.2 | discover→ingest→cursor + pg-boss job |
| 8 | connector routes + connections store | T4.3 | scope-gated connect + sync routes |
| 9 | cross-tenant isolation | T5.1 | workspace-scoped store + real-PG test |
| 10 | failure scenarios (token/Drive/deleted) | T2.2, T3.1, T4.2 | typed errors + backoff + delete-on-remove |

**Coverage: 10/10 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green + `pnpm --filter @usetheo/rag-api test:integration` green (real PG)
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint` on changed files
- [ ] File-size budget respected (≤ 500 lines per changed file)
- [ ] CHANGELOG.md updated under `[Unreleased]`
- [ ] Backward compatibility preserved — `pnpm --filter @usetheo/rag-api test documents-reingest` stays green after the resolveIngest extraction; existing routes unchanged
- [ ] Secrets: no token ever logged/returned — asserted by `pnpm --filter @usetheo/rag-api test credential-vault` (redaction) + a connect-response test; `.env` gitignored; vault key from env
- [ ] Plan-specific: credential-vault round-trip; OAuth refresh-before-expiry; Drive-sync-to-reingest; cross-tenant isolation (real PG) — all green
- [ ] Runtime-metric proof — a sync run emits a structured `connector.sync.completed` log line and the resulting document `version` bumps, asserted by `pnpm --filter @usetheo/rag-api test connector-sync`
- [ ] Deps: `googleapis` + `google-auth-library` pass `python3 .claude/skills/deps-audit/...` (`/deps-audit connector-foundation`) with no critical/high CVE
- [ ] Plan archived after `/review` = READY_TO_MERGE + PR merged

## Failure scenarios (external I/O — Google OAuth + Drive API + Postgres)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| Google OAuth token endpoint | refresh_token revoked (`invalid_grant`) | mock the token endpoint returning 400 invalid_grant | `OAuthRevokedError` (typed); connection status → `revoked`; no crash |
| Google Drive API | 429 rate limit / 5xx | mock `files.list`/`changes.list` returning 429/503 | typed `DriveApiError`; backoff; the sync fails cleanly leaving the prior cursor (retry next run) |
| Google Drive API | a source file deleted at the origin | a `changes.list` delta marks the file removed | the theo-rag document is deleted (Q1); no orphan |
| `postgres:connections` (DB) | a connection lookup for the wrong workspace | query with tenant B's workspace for tenant A's connection | returns undefined (isolation), never B reading A's credential |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** Validate the connector foundation end-to-end against real Postgres + mocked Google.

### Execution
```
pnpm -r test                                  # unit + contract
pnpm -r typecheck                             # zero type errors
pnpm -r lint                                  # zero warnings
pnpm --filter @usetheo/rag-api test:integration   # real-PG: migration 0016 + connector isolation
```

### Acceptance Criteria
- [ ] All suites green (unit + contract + integration)
- [ ] Coverage ≥ 90% on changed files
- [ ] Zero type errors; zero lint warnings
- [ ] Runtime-metric proof — a sync run observed end-to-end (files → resolveIngest → version bumps)
- [ ] Failure scenarios green — the 4 rows exercised
- [ ] Migration 0016 applied against real Postgres; connection isolation proven
- [ ] `/deps-audit` PASS on googleapis + google-auth-library

### If Validation Fails
1. Separate plan-caused vs pre-existing failures
2. Fix all plan-caused failures
3. Re-run the chain
4. Log pre-existing issues in the PR description (do not block)
