---
slug: notion-connector
milestone_id: M13
created_at: 2026-07-03
goal: Add a Notion OAuth connector reusing the M12 framework unchanged (vault/sync/resolveIngest/OAuth service), proven by a hermetic Notion-sync suite + a real-Postgres isolation test passing green.
---

# Plan: Second OAuth Connector (Notion)

> **Version 1.0** — A framework-generalization milestone. The ONLY new code is a `NotionClient` (raw REST) + a `NotionConnector` adapter + a Notion descriptor + a Notion connect path; the sync's Drive-specific factory generalizes to a provider-dispatched `connectorFactory`. The M12 credential vault, `connections` table, `resolveIngest`, `OAuthTokenService`, and cursor semantics are REUSED UNCHANGED (a diff review proves it). Notion tokens are long-lived (no refresh); content is `search → blocks/children → rich_text` flatten; incremental is a `last_edited_time` watermark. Zero new runtime dependencies (raw `fetch`).

## Goal

> "Add a Notion OAuth connector that syncs Notion pages into a collection via the M11 `external_id` re-ingest primitive (page id = external_id; unchanged = no-op, changed = version bump), reusing the M12 connector framework UNCHANGED (vault/sync/resolveIngest/OAuthTokenService), measured by a hermetic unit suite — incl. a Notion block→text extraction test, a no-refresh-token reuse test, a watermark-incremental test, and a cross-tenant Notion-connection isolation test against real Postgres — passing green."

## Context

M13 (`ROADMAP.md`) adds Notion as the second OAuth connector to PROVE the M12 `Connector` DIP port generalizes. The blueprint (`knowledge-base/discoveries/blueprints/notion-connector-blueprint.md`, SHIPPABLE 98.8) locked the reuse-vs-new-code map: Notion has NO OAuth refresh (long-lived token) so the M12 `OAuthTokenService` reuses unchanged via a far-future `expiresAt` (D1); the content is `POST /v1/search` → `GET /v1/blocks/{id}/children` recursive → flatten `rich_text[].text.content` with a `notion-version: 2022-06-28` header via raw `fetch` (D2); incremental is a `last_edited_time` watermark cursor (Notion has no `changes` API) that fits `Connector.discover(cursor)→{sources,nextCursor}` unchanged (D3). The ONE core edit is the sync's `driveClientFactory` → a provider-dispatched `connectorFactory` (D3). This builds on M12 (`knowledge-base/plans/connector-foundation-plan.md`).

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Why it exists today | Invariants to preserve |
|---|---|---|---|
| `packages/api/src/server/connectors/notion-client.ts` (NEW) | 0 | (Notion raw-REST client) | notion-version header; typed NotionApiError; DriveClient-analogue port |
| `packages/api/src/server/connectors/notion-connector.ts` (NEW) | 0 | (Notion Connector adapter) | implements the domain Connector port; text-only extraction |
| `packages/core/src/domain/connectors/connector.ts` | 92 | the `Connector` port + Google Drive descriptor | ADD a `notionDescriptor`; the port stays UNCHANGED |
| `packages/api/src/server/connectors/connector-sync.ts` | 162 | the sync (driveClientFactory at :49, :110) | GENERALIZE `driveClientFactory`→`connectorFactory(providerId,accessToken)→Connector`; the rest UNCHANGED |
| `packages/api/src/server/handlers/connectors.ts` | 108 | connect + sync routes (google-drive/connect at :56) | ADD a Notion connect path (long-lived token, far-future expiry); the sync route + scope-gating UNCHANGED |
| `packages/api/src/worker.ts` | ~625 | CONNECTOR_SYNC wiring (driveClientFactory: createGoogleDriveClient at :594) | wire `connectorFactory` dispatch (google-drive + notion); the rest UNCHANGED |

### Reused UNCHANGED (the framework-generalization proof — a diff MUST show zero edits)

| M12 module | Path | Why unchanged |
|---|---|---|
| Credential vault | `packages/api/src/server/connectors/credential-vault.ts` | encrypts the Notion token identically |
| Connections table + migration | `packages/core/src/infrastructure/db/schema.ts` (connections) | `provider_id` already distinguishes providers |
| OAuth token service | `packages/api/src/server/connectors/oauth-token-service.ts` | Notion far-future expiry → never refreshes (D1) |
| resolveIngest (M11 precedence) | `packages/api/src/server/ingest/resolve-ingest.ts` | external_id = Notion page id → no-op/bump |
| Cursor semantics | `connections.cursor` column + sync cursor flow | opaque cursor (Drive page token OR Notion watermark) |

### Current callers / dependents

- **Symbol:** `driveClientFactory` (`connector-sync.ts:49`) — caller: the CONNECTOR_SYNC worker (`worker.ts:594`) + the sync tests. Generalizing to `connectorFactory` updates those call sites; the sync body (discover→ingest→cursor) is unchanged.
- **Symbol:** `createGoogleDriveConnector` (`connector-sync.ts:110`) — replaced by `deps.connectorFactory(conn.provider_id, accessToken)`.
- **Symbol:** the connect route — a new Notion path added; the Google path + scope-gating unchanged.

### Domain glossary

- **NotionConnector** — the `Connector` adapter for Notion (search→blocks→text + watermark).
- **NotionClient** — a raw-REST port over the 3 Notion endpoints (search, blocks/children, oauth/token) with the `notion-version` header (the `DriveClient` analogue).
- **last_edited_time watermark** — the Notion incremental cursor: pages newer than the watermark are re-ingested; nextCursor = newest last_edited_time (with a small overlap).
- **connectorFactory** — the generalized `(providerId, accessToken) → Connector` dispatch replacing the Drive-specific factory.

### Architecture boundaries affected

Per `rules/architecture.md`: the domain `Connector` port + descriptor stay in core (add `notionDescriptor`); the NotionClient + NotionConnector live in the api layer (raw `fetch`, no SDK). The sync's `connectorFactory` is a DIP port injected at the composition root (worker). Per `theo-data/CLAUDE.md`: the Notion connection + token are workspace-scoped exactly like the Google Drive one (invariant `workspace_id == tenant_id`).

## Prior Art & Related Work

- **Internal blueprint:** `knowledge-base/discoveries/blueprints/notion-connector-blueprint.md` — D1 (no-refresh reuse), D2 (raw REST), D3 (watermark + factory generalization). SHIPPABLE 98.8.
- **Reference projects:** `knowledge-base/references/nango/packages/providers/providers.yaml:13872` (notion provider: header auth, notion-version, cursor, NO refresh_params); `knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-notion/llama_index/readers/notion/base.py:12,14,57-101,76-80` (search→blocks→rich_text flatten); `knowledge-base/references/composio/ts/packages/cli/test/__fixtures__/notion-append-text-blocks.json` (block schema).
- **theo-rag M12 framework (REUSED):** `packages/api/src/server/connectors/*` (vault, oauth-token-service, connector-sync), `packages/core/src/domain/connectors/connector.ts`, `packages/api/src/server/ingest/resolve-ingest.ts`.
- **Rules:** `rules/architecture.md` (DIP), `rules/parsimony-ladder.md` (reuse framework + raw fetch, no SDK), `rules/error-handling.md` (typed NotionApiError), `rules/testing.md` (hermetic Notion test, § 4.1).

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| (platform `fetch`) | — | node | raw Notion REST (3 endpoints); Rule 9 rung 3 |
| M12 connector framework | — | internal | vault / sync / resolveIngest / OAuth service reused |

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale (libs evaluated) | Why this one |
|---|---|---|---|---|
| (none) | — | — | Blueprint D2: `@notionhq/client` (full SDK) rejected for a 3-endpoint read surface — a `fetch` wrapper is KISS + zero transitive deps; the wire format (`notion-version: 2022-06-28`) is stable | — |

### Removed

| Package | Last version | Why removed |
|---|---|---|
| (none) | | |

## Objective

- [ ] Sub-goal 1 — a `NotionClient` (raw REST: `POST /v1/search`, `GET /v1/blocks/{id}/children`, `POST /v1/oauth/token`; `notion-version` header; typed `NotionApiError` on 429/5xx).
- [ ] Sub-goal 2 — a `NotionConnector` implementing the `Connector` port: `discover` (search sorted by last_edited_time, watermark cursor, overlap) + `fetch` (recursive blocks → rich_text flatten, text-only).
- [ ] Sub-goal 3 — a `notionDescriptor` + a Notion connect path storing the long-lived token with a far-future `expiresAt` (reuse the vault + OAuth service unchanged).
- [ ] Sub-goal 4 — the sync's `driveClientFactory` generalizes to `connectorFactory(providerId, accessToken) → Connector`; the worker dispatches google-drive + notion.
- [ ] Sub-goal 5 — framework reuse proven: the vault, connections table, resolveIngest, OAuth service, cursor semantics are UNCHANGED (a diff-scoped assertion) — the DIP port generalizes.
- [ ] Sub-goal 6 — isolation + failure scenarios: a Notion connection is workspace-scoped; token-invalid / Notion 429 / removed page handled with typed errors; real-PG isolation.

## ADRs

### D1 — Notion token stored with far-future expiry → OAuthTokenService reused unchanged

**Decision:** the Notion connect stores `{accessToken: <notion token>, refreshToken: '', expiresAt: <far future>}`; `resolveAccessToken` always returns it cached (never refreshes).
**Rationale:** Notion has no refresh (blueprint Q3/Q4, `nango providers.yaml:13872` no refresh_params); the M12 refresh-before-expiry gate tolerates a no-refresh provider by construction.
**Alternatives considered:** a `NoOpTokenRefresher` for Notion (rejected — unnecessary; far-future expiry avoids the refresher); a `supportsRefresh` flag (rejected — YAGNI).

### D2 — Notion adapter uses raw REST (fetch), no SDK

**Decision:** a `NotionClient` (raw `fetch`, `notion-version: 2022-06-28`, Bearer auth) behind a port; NotionConnector implements search→blocks→text over it.
**Rationale:** 3-endpoint read surface (blueprint Q2); `@notionhq/client` is heavier (KISS, rung 3). Zero new deps.
**Alternatives considered:** `@notionhq/client` (rejected — full SDK for 3 calls + transitive deps).

### D3 — Incremental watermark + the sync factory generalizes (the one core edit)

**Decision:** the cursor is a `last_edited_time` watermark (search sorted desc, emit pages newer than the watermark with a small overlap, nextCursor = newest last_edited_time). The sync's `driveClientFactory` becomes `connectorFactory(providerId, accessToken) → Connector`; the worker dispatches google-drive + notion.
**Rationale:** Notion has no `changes` API (blueprint Q6); the watermark fits `Connector.discover(cursor)` unchanged; the provider-dispatched factory is the correct generalization (the vault/resolveIngest/cursor semantics stay unchanged).
**Alternatives considered:** full re-scan ignoring the cursor (rejected — wasteful, though correct via M11 no-op); a separate NotionSync service (rejected — defeats the reuse proof).

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Framework leak — Notion forces a vault/sync/resolveIngest edit | High | any edit to those files is a design-review trigger; the reuse map is asserted in T3.1 | impl |
| Watermark misses a mid-run edit | Medium | overlap the window (`watermark - epsilon`); M11 re-ingest makes a re-scan a no-op (EC-1) | impl |
| Text-only extraction drops media blocks | Low | v1 skips image/file blocks with a logged reason (EC-2); media is a follow-up | impl |
| Notion token semantics differ (no refresh) | Low | far-future expiry (D1); a test asserts the refresher is never called | impl |

## Unresolved Questions

- Q1 — should databases (not just pages) be synced? No — pages first (blueprint out-of-scope); databases a follow-up. Resolved.
- Q2 — (none further — the blueprint ADRs resolve the token, client, incremental, and factory).

## Dependency Graph

```
Phase 1 (NotionClient + NotionConnector) ──▶ Phase 2 (descriptor + connect path + connectorFactory generalization) ──▶ Phase 3 (worker wiring + isolation + reuse proof)
```

---

## Phase 1: Notion client + connector

### T1.1 — `NotionClient` (raw REST) + typed errors

#### Objective
A `NotionClient` port + a `fetch`-backed impl calling search / blocks-children / oauth-token with the `notion-version` header.

#### Why this step (action + reasoning)
1. **What:** a `NotionClient` interface (`search(cursor?)`, `listBlockChildren(blockId, cursor?)`, `exchangeCode`/or the connect stores the token) + a `fetch` impl (`notion-version: 2022-06-28`, Bearer); a 429/5xx → typed `NotionApiError`.
2. **Why now:** the NotionConnector (T1.2) is built over it; DIP keeps it hermetic-testable.

#### Evidence
`nango providers.yaml:13872` (endpoints + header); `llama-index notion base.py:12,14` (URLs); blueprint D2.

#### Files to edit
```
packages/api/src/server/connectors/notion-client.ts — NEW (port + fetch impl)
packages/api/src/server/connectors/notion-client.test.ts — NEW
```

#### Deep Dives
- Raw fetch: `notion-version` header on every call; Bearer auth; cursor via `start_cursor`/`next_cursor`.
- Failure: 429/5xx → typed `NotionApiError` (carries status) — mirrors M12 `DriveApiError`.

#### TDD

RED: test_notion_client_sets_notion_version_header_and_bearer() — a search call includes the version header + Bearer token
RED: test_notion_client_429_raises_typed_NotionApiError()
GREEN: implement the client
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test notion-client`

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] A Notion call includes `notion-version` + `Authorization: Bearer` — asserted by `pnpm --filter @usetheo/rag-api test`
- [ ] A 429 raises a typed `NotionApiError` — asserted
- [ ] Pass: `pnpm -r lint` zero warnings; file ≤ 500 lines; `pnpm -r typecheck` exits 0

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test notion-client` + `pnpm -r typecheck` + `pnpm -r lint` all green

### T1.2 — `NotionConnector` (search→blocks→text + watermark)

#### Objective
A `NotionConnector` implementing the `Connector` port over a `NotionClient` (hermetic-testable).

#### Why this step (action + reasoning)
1. **What:** `discover(cursor?)` → search sorted by last_edited_time desc → emit page refs newer than the watermark, nextCursor = newest last_edited_time (with overlap); `fetch(ref)` → recursively read block children → flatten `rich_text[].text.content` (text-only).
2. **Why now:** the sync (Phase 2/3) consumes it via the generalized factory.

#### Evidence
`llama-index notion base.py:57-101,76-80,132` (recursive rich_text flatten); blueprint D3/Q5/Q6.

#### Files to edit
```
packages/api/src/server/connectors/notion-connector.ts — NEW (implements Connector)
packages/api/src/server/connectors/notion-connector.test.ts — NEW (fake NotionClient)
```

#### Deep Dives
- Incremental: emit only pages with `last_edited_time > watermark`; overlap `watermark - epsilon` (EC-1).
- Text-only: skip image/file blocks with a logged reason (EC-2).
- Recursion: a block with `has_children` recurses into its children (cursor-paginated).

#### TDD

RED: test_notion_discover_emits_pages_newer_than_watermark_with_overlap()
RED: test_notion_fetch_flattens_rich_text_recursively_to_plain_text()
RED: test_notion_fetch_skips_non_text_blocks() — image/file blocks skipped, no crash
GREEN: implement the connector
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test notion-connector`

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] `discover` emits only pages newer than the watermark + a nextCursor — asserted by `pnpm --filter @usetheo/rag-api test`
- [ ] `fetch` flattens nested rich_text to plain text (recursive) — asserted
- [ ] A non-text block is skipped without a crash — asserted
- [ ] Pass: `pnpm -r lint` zero warnings; file ≤ 500 lines; coverage ≥ 90% on changed lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test notion-connector` + `pnpm -r typecheck` + `pnpm -r lint` all green

---

## Phase 2: descriptor + connect path + factory generalization

### T2.1 — Notion descriptor + provider-dispatched `connectorFactory` (the one core edit)

#### Objective
`connector-sync.ts` generalizes `driveClientFactory` → `connectorFactory(providerId, accessToken) → Connector`; a `notionDescriptor` is added to the domain.

#### Why this step (action + reasoning)
1. **What:** add `notionDescriptor` (authorize/token URLs, header auth, no refresh) to `connector.ts`; change `ConnectorSyncDeps.driveClientFactory` → `connectorFactory: (providerId, accessToken) => Connector` and `connector-sync.ts:110` to `deps.connectorFactory(conn.provider_id, accessToken)`. The sync body is otherwise UNCHANGED.
2. **Why now:** the worker (T3.1) dispatches Google + Notion through it; this is the framework-generalization edit.

#### Evidence
`connector-sync.ts:49,110` (the factory); `connector.ts` (descriptor home); blueprint D3.

#### Files to edit
```
packages/core/src/domain/connectors/connector.ts — add notionDescriptor
packages/api/src/server/connectors/connector-sync.ts — driveClientFactory → connectorFactory
packages/api/src/server/connectors/connector-sync.test.ts — update the factory shape; existing M12 sync tests stay green
```

#### Deep Dives
- Behavior preservation: the M12 connector-sync tests (Drive) MUST stay green with the generalized factory (Drive dispatches through `connectorFactory('google-drive', at)`).
- The sync body (claimForSync, discover→ingest→cursor, failure handling) is UNCHANGED.

#### TDD

RED: test_connector_factory_dispatches_by_provider_id() — 'notion' → a NotionConnector, 'google-drive' → a DriveConnector
GREEN: generalize the factory; keep the sync body
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test connector-sync`

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] The M12 Drive connector-sync tests stay green after the generalization — asserted by `pnpm --filter @usetheo/rag-api test`
- [ ] `connectorFactory` dispatches 'notion' → NotionConnector — asserted
- [ ] Pass: `pnpm -r lint` zero warnings; file ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test connector-sync` + `pnpm -r typecheck` + `pnpm -r lint` all green

### T2.2 — Notion connect route (long-lived token, far-future expiry)

#### Objective
A `POST /v1/connectors/notion/connect` route stores the Notion long-lived token encrypted with a far-future expiry (reuse vault + OAuth service unchanged).

#### Why this step (action + reasoning)
1. **What:** add the Notion connect handler (scope-gated `rag:write`): accepts `{collection_id, token}` (the long-lived Notion access token), validates ownership, encrypts `{accessToken: token, refreshToken:'', expiresAt: FAR_FUTURE}` via the vault, creates the connection with `provider_id: 'notion'`. The Google path + the sync route are UNCHANGED.
2. **Why now:** the sync (T3.1) reads the Notion connection.

#### Evidence
`connectors.ts:56,83` (the Google connect pattern); blueprint D1; `theo-data/CLAUDE.md` (workspace-scoped, fail-closed vault).

#### Files to edit
```
packages/api/src/server/handlers/connectors.ts — add the Notion connect path
packages/api/tests/contract/connectors.contract.test.ts — Notion connect test
```

#### Deep Dives
- Fail-closed vault reused (503 when no key — M12 behavior); ownership validated (404 foreign collection); token never returned (presentConnection).
- Far-future expiry (`Number.MAX_SAFE_INTEGER`) so resolveAccessToken never refreshes (D1).

#### TDD

RED: test_notion_connect_stores_long_lived_token_far_future_expiry() — connection provider_id=notion; response has no token; decrypted cred has a far-future expiresAt
RED: test_notion_connect_requires_rag_write() — a read key → 403
GREEN: implement the Notion connect path
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test connectors.contract`

#### Concurrency tests

(none — single-threaded) — stateless handler.

#### Acceptance Criteria
- [ ] Notion connect stores a `provider_id=notion` connection with the token encrypted (far-future expiry); the response has no token — asserted by `pnpm --filter @usetheo/rag-api test`
- [ ] The Notion connect route is `rag:write` (a read key → 403) — asserted
- [ ] Pass: `pnpm -r lint` zero warnings; file ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test connectors.contract` + `pnpm -r typecheck` + `pnpm -r lint` all green

---

## Phase 3: worker wiring + isolation + reuse proof

### T3.1 — Worker `connectorFactory` dispatch + framework-reuse proof

#### Objective
The CONNECTOR_SYNC worker dispatches google-drive + notion via `connectorFactory`; a diff-scoped assertion proves the reused M12 modules are unchanged.

#### Why this step (action + reasoning)
1. **What:** in `worker.ts` build a `connectorFactory(providerId, accessToken)` that returns `createGoogleDriveConnector(createGoogleDriveClient(at))` for 'google-drive' and `createNotionConnector(createNotionClient(at))` for 'notion'; pass it to `syncConnection`. Then a test/assertion that the vault, connections table, resolveIngest, oauth-token-service files are byte-unchanged in this milestone's diff (the framework-generalization proof).
2. **Why now:** wires Notion end-to-end (the sync runs for a Notion connection).

#### Evidence
`worker.ts:594` (driveClientFactory wiring); blueprint D3 reuse map.

#### Files to edit
```
packages/api/src/worker.ts — connectorFactory dispatch (google-drive + notion)
packages/api/src/server/connectors/connector-sync.test.ts — a Notion end-to-end sync test (fake NotionClient)
```

#### Deep Dives
- The Notion sync: a NotionConnector → resolveIngest with external_id = page id → unchanged no-op / changed bump (the M11 primitive, reused).
- The reuse proof: `git diff` in this slice shows NO edits to credential-vault.ts / oauth-token-service.ts / resolve-ingest.ts / the connections schema (only the sync factory + new files).

#### TDD

RED: test_notion_sync_ingests_pages_via_resolveIngest_external_id_is_page_id() — a Notion sync run maps pages → external_id=pageId → resolveIngest
GREEN: wire the worker connectorFactory
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test connector-sync`

#### Concurrency tests

(none — single-threaded) — single-flight claimForSync reused unchanged from M12.

#### Acceptance Criteria
- [ ] A Notion sync run ingests each page via resolveIngest with external_id = page id — asserted by `pnpm --filter @usetheo/rag-api test`
- [ ] Framework reuse: `git diff --stat` on this slice shows NO change to credential-vault.ts / oauth-token-service.ts / resolve-ingest.ts / connections schema — asserted by a review check
- [ ] Pass: `pnpm -r lint` zero warnings; file ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test connector-sync` + `pnpm -r typecheck` + `pnpm -r lint` all green

### T3.2 — Cross-tenant Notion-connection isolation (real Postgres)

#### Objective
A Notion connection + token is workspace-scoped against real Postgres.

#### Why this step (action + reasoning)
1. **What:** a real-PG test — tenant A creates a Notion connection; tenant B cannot resolve it; the token is encrypted at rest.
2. **Why now:** invariant `workspace_id == tenant_id` (`theo-data/CLAUDE.md`) — any credential-bearing feature proves isolation.

#### Files to edit
```
packages/api/tests/integration/connector-isolation-pg.integration.test.ts — add a Notion connection isolation case
```

#### TDD

RED: test_notion_connection_is_workspace_scoped() — B cannot resolve A's Notion connection; token encrypted at rest
GREEN: (isolation from the reused workspace-scoped store) — passes
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test:integration connector-isolation` (real Postgres)

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] B cannot resolve A's Notion connection against real Postgres — asserted by `pnpm --filter @usetheo/rag-api test:integration`
- [ ] The Notion token is encrypted at rest (plaintext absent from the row) — asserted
- [ ] Pass: `pnpm -r lint` zero warnings

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test:integration connector-isolation` (real PG) + `pnpm -r typecheck` + `pnpm -r lint` all green

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | NotionClient (raw REST + typed errors) | T1.1 | notion-version header + NotionApiError |
| 2 | NotionConnector (search→blocks→text) | T1.2 | recursive rich_text flatten, text-only |
| 3 | Watermark incremental cursor | T1.2 | last_edited_time + overlap |
| 4 | Notion descriptor + factory generalization | T2.1 | connectorFactory(providerId,accessToken) |
| 5 | Notion connect (long-lived token) | T2.2 | far-future expiry, vault reused |
| 6 | Worker dispatch + reuse proof | T3.1 | connectorFactory google-drive+notion; diff shows M12 unchanged |
| 7 | Cross-tenant isolation (real PG) | T3.2 | workspace-scoped Notion connection |
| 8 | Negative/failure (token invalid, 429, non-text block) | T1.1, T1.2 | typed errors + skip |

**Coverage: 8/8 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green + `pnpm --filter @usetheo/rag-api test:integration` green (real PG)
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint` on changed files
- [ ] File-size budget respected (≤ 500 lines per changed file)
- [ ] CHANGELOG.md updated under `[Unreleased]`
- [ ] **Framework-generalization proof:** the diff shows NO edits to credential-vault.ts / oauth-token-service.ts / resolve-ingest.ts / the connections schema (only the sync factory + new Notion files) — the DIP port generalizes
- [ ] Backward compat — the M12 Google Drive connector tests stay green after the factory generalization
- [ ] Secrets: no Notion token logged/returned/committed; vault fail-closed reused
- [ ] Plan-specific: block→text extraction; no-refresh reuse; watermark incremental; cross-tenant isolation (real PG) — all green
- [ ] Zero new runtime dependencies (raw fetch)
- [ ] Plan archived after `/review` = READY_TO_MERGE + PR merged

## Failure scenarios (external I/O — Notion API + Postgres)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| Notion API | 429 rate limit / 5xx | mock the NotionClient search/blocks returning 429/503 | typed `NotionApiError`; the sync fails cleanly leaving the prior watermark (retry next run) |
| Notion API | an invalid/revoked token (401) | mock a 401 on a Notion call | typed error; the connection flips to a fail-closed status (reuse the M12 status flip) |
| Notion API | a page with only non-text blocks (image/file) | fixture blocks with no rich_text | the page is skipped/empty with a logged reason, no crash |
| `postgres:connections` (DB) | a Notion connection lookup for the wrong workspace | query with tenant B for tenant A's Notion connection | returns undefined (isolation), never B reading A's token |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** Validate the Notion connector end-to-end against real Postgres + mocked Notion.

### Execution
```
pnpm -r test          # unit + contract
pnpm -r typecheck     # zero type errors
pnpm -r lint          # zero warnings
pnpm --filter @usetheo/rag-api test:integration   # real-PG: Notion connection isolation
```

### Acceptance Criteria
- [ ] All suites green (unit + contract + integration)
- [ ] Coverage ≥ 90% on changed files
- [ ] Zero type errors; zero lint warnings
- [ ] Framework-generalization proof — diff shows M12 vault/oauth/resolveIngest unchanged
- [ ] M12 Drive tests still green (backward compat)
- [ ] Failure scenarios green — the 4 rows exercised
- [ ] Notion connection isolation proven against real Postgres

### If Validation Fails
1. Separate plan-caused vs pre-existing failures
2. Fix all plan-caused failures
3. Re-run the chain
4. Log pre-existing issues in the PR description (do not block)
