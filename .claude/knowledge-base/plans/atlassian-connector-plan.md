---
slug: atlassian-connector
milestone_id: M18
created_at: 2026-07-04
goal: Ship Confluence + Jira connectors under one Atlassian OAuth app so that `pnpm -r test` passes with new confluence/jira unit + contract + real-PG isolation suites all green and zero new runtime deps.
---

# Plan: M18 — Atlassian connector (Confluence + Jira)

## Goal

Add a **Confluence** connector and a **Jira** connector (two `provider_id`s sharing one Atlassian OAuth 2.0 app, on the rotating-refresh axis) reusing the M12 foundation, so that the new `confluence-*`, `jira-*`, `adf-to-text`, and `atlassian-token-refresher` unit suites + 2 connect-route contract tests + 2 real-PG cross-tenant isolation tests are all green under `pnpm -r test` with **zero new runtime dependencies**.

## Context

Grounded in the DISCOVER blueprint `.claude/knowledge-base/discoveries/blueprints/atlassian-connector-blueprint.md` (3 parallel research agents: llama-index Confluence/Jira readers, nango Atlassian OAuth, own-codebase reuse seam). M18 is the 6th connector in the catalogue (after M13 Notion, M14 Microsoft 365, M15 S3, M16 Web-crawler, M17 Slack). It is the FIRST connector to cover **two content types under one OAuth app** and reuses the **Microsoft-365 rotating-refresh axis** (not the M17 Slack no-refresh path).

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last sha | Role | M18 change |
|---|---|---|---|---|
| `packages/core/src/domain/connectors/connector.ts` | 198 | `2df067a` | ProviderDescriptor type + 6 descriptors | +`atlassianDescriptor` (DELTA, documentary) |
| `packages/core/src/domain/connectors/connector.test.ts` | ~ | `2df067a` | descriptor tests | +atlassian descriptor test |
| `packages/api/src/server/connectors/adf-to-text.ts` | 0 (NEW) | — | Jira ADF→text | NEW (~20 LoC pure fn) |
| `packages/api/src/server/connectors/atlassian-cloudid.ts` | 0 (NEW) | — | shared cloudId resolver | NEW (~15 LoC) |
| `packages/api/src/server/connectors/atlassian-token-refresher.ts` | 0 (NEW) | — | rotating-refresh `TokenRefresher` | NEW (clone of `microsoft365-token-refresher.ts`) |
| `packages/api/src/server/connectors/confluence-client.ts` | 0 (NEW) | — | Confluence REST adapter | NEW |
| `packages/api/src/server/connectors/confluence-connector.ts` | 0 (NEW) | — | ConfluenceConnector (Connector port) | NEW |
| `packages/api/src/server/connectors/jira-client.ts` | 0 (NEW) | — | Jira REST adapter | NEW |
| `packages/api/src/server/connectors/jira-connector.ts` | 0 (NEW) | — | JiraConnector (Connector port) | NEW |
| `packages/api/src/server/handlers/connectors.ts` | ~360 | `741f4c9` | connect routes + ConnectBody | +2 routes (confluence, jira); ConnectBody reuses `refresh_token` (no new field) |
| `packages/api/src/worker.ts` | ~830 | `11fe373` | ConnectorBuilderSet + factory + token seam | +2 builder keys, +2 factory branches, +atlassian token-service branch, dynamic imports |
| `packages/api/src/worker-boot.test.ts` | ~ | `11fe373` | boot wiring tests | +confluence/jira factory + atlassian token-service assertions |
| `packages/api/tests/contract/connectors.contract.test.ts` | ~ | `741f4c9` | connect-route contract | +confluence/jira route tests |
| `packages/api/src/server/connectors/connector-sync.test.ts` | ~715 | `e79efb7` | in-memory sync | +confluence/jira sync cases |
| `CHANGELOG.md` | ~ | `8c3c507` | changelog | +M18 `[Unreleased] § Added` |

### Current callers / dependents

- `buildConnectorFactory` — `packages/api/src/worker.ts:554-577` — nested-ternary dispatch on `providerId`; unknown throws (`:573`). Called at `worker.ts:798`.
- `buildTokenServiceFor` — `packages/api/src/worker.ts:597-617` — fallback is `services.google ?? services.microsoft` (`:601`); `NON_OAUTH_PROVIDERS = new Set(['s3','web'])` (`:585`). Called at `worker.ts:819`.
- `syncConnection` — `packages/api/src/server/connectors/connector-sync.ts:103-242` — provider-agnostic; OAuth branch resolves token + persists rotation (`:143-159`); calls `connectorFactory(provider_id, material)`.
- `OAuthTokenService.resolveAccessToken` — `packages/api/src/server/connectors/oauth-token-service.ts:76-96` — 5-min-margin refresh; persists `updated` on rotation.
- `fileToText(buf,'text/html',name)` — `packages/api/src/server/ingest/file-to-text.ts:36,57` — rehype/unified HTML→text; called by web-crawler `web-crawler-connector.ts:189`.
- `createMicrosoft365TokenRefresher` — `packages/api/src/server/connectors/microsoft365-token-refresher.ts:34-93` — the exact clone template (raw form-POST, `invalid_grant→OAuthRevokedError`, rotates refresh_token `:86-90`).
- MS-365 connect route — `packages/api/src/server/handlers/connectors.ts:168-201` — the connect-route template (reads `body.refresh_token`, stores `{accessToken:'', refreshToken, expiresAt:0}`, 503/422/404).
- `connections.provider_id` — `packages/api/src/server/store/schema.ts:530` — `text().notNull()`, no enum → free string (zero-migration for new providers).

### Domain glossary

- **cloudId** — Atlassian per-site tenant UUID; Cloud REST is addressed at `https://api.atlassian.com/ex/{jira|confluence}/{cloudId}/…`. Resolved from `GET /oauth/token/accessible-resources` → `[0].id`.
- **body.export_view** — Confluence server-rendered HTML with macros expanded (vs `body.storage` raw XHTML macros).
- **ADF (Atlassian Document Format)** — Jira Cloud v3 `description`/`comment.body` JSON doc tree `{type:'doc',content:[…]}` with leaf `{type:'text',text}`.
- **rotating refresh_token** — each Atlassian refresh returns a NEW refresh_token; the old is invalidated (spent → `invalid_grant`).
- **watermark** — Confluence: `version.when` (CQL `lastModified >= …`); Jira: `fields.updated` (JQL `updated >= …`).

### Architecture boundaries affected

DIP (`rules/architecture.md § 2`): each client is an adapter behind a `ConfluenceClient`/`JiraClient` port (injected `fetch`, hermetic); each connector depends on the port, implements the domain `Connector` interface. No provider SDK enters the domain. Composition-root wiring (worker.ts) only — `rules/architecture.md § 1`.

## Prior Art & Related Work

- **Blueprint (this cycle):** `.claude/knowledge-base/discoveries/blueprints/atlassian-connector-blueprint.md` — 4 coverage corners, 6 ADRs, verified citations.
- **Own prior connectors:** M14 Microsoft 365 (`microsoft365-connector.ts`, `microsoft365-token-refresher.ts`) = the refresh-axis template; M17 Slack (`slack-client.ts`) = the raw-fetch typed-error-taxonomy template; M14 cursor-map JSON (`microsoft365-connector.ts:40-53,146`).
- **External references (read during discovery):** llama-index `llama-index-readers-confluence` + `llama-index-readers-jira`; nango `providers.yaml`/`providers.scopes.yaml`/`jira/post-connection.ts`.

## Objective

Two `provider_id`s (`confluence`, `jira`) sharing one `atlassianDescriptor` + one `createAtlassianTokenRefresher` + one shared `resolveCloudId`, each with its own client + connector, wired at the composition root, proven by unit + contract + real-PG isolation tests. The M12 foundation (sync, cursor, resolveIngest, OAuthTokenService, vault, store, schema) is UNCHANGED.

## ADRs

### ADR-1 — Two provider_ids (`confluence` + `jira`), not one `atlassian` + `content_kind` column
**Decision:** two provider_ids sharing one OAuth app/descriptor/refresher (blueprint ADR-1).
**Rationale:** `connections.provider_id` is free text (`schema.ts:530`, no enum) → zero migration; every seam dispatches by provider_id (`worker.ts:554-577,602-609`). Matches the existing grain.
**Rejected — Option A (`content_kind` column):** schema migration + wider blast radius across `Connection`/`_mapRow`/both stores + a new routing axis no seam understands. The MS-365 "many drives one provider_id" precedent does not apply (one content type/API there; two here). Reference: `rules/architecture.md § 3` (module cohesion).

### ADR-2 — Rotating-refresh axis: clone `microsoft365-token-refresher`, add explicit `atlassian` token-service branch
**Decision:** connect routes store `{accessToken:'', refreshToken: body.refresh_token, expiresAt:0}`; `createAtlassianTokenRefresher` (clone of MS, atlassian token URL, JSON body, rotation-persist); `buildTokenServiceFor` gains an `atlassian?` param + a `providerId==='confluence'||'jira' → services.atlassian ?? fallback` branch; atlassian stays OUT of `NON_OAUTH_PROVIDERS`.
**Rationale:** Atlassian rotates refresh_tokens; the MS refresher already rotates + maps `invalid_grant→OAuthRevokedError` (`microsoft365-token-refresher.ts:64-68,86-90`). **Load-bearing:** the current fallback (`worker.ts:601`) would silently hand atlassian Google's refresher (wrong endpoint) — the explicit branch prevents it (Unbreakable Rule 8).
**Rejected — no-refresh (Slack/Notion path):** Atlassian access tokens are ~1h; a static store breaks within the hour.

### ADR-3 — Confluence `body.export_view` → reuse `fileToText('text/html')`
**Decision:** request `expand=body.export_view.value,version`; flatten with existing `fileToText` (`ingest/file-to-text.ts:36,57`).
**Rationale:** server-rendered HTML with macros expanded (llama-index precedent); zero new deps (rehype/unified already installed, used by web-crawler `web-crawler-connector.ts:189`).
**Rejected — `body.storage` + custom macro parser:** inherits `<ac:…>` stripping burden; more code, worse fidelity.

### ADR-4 — In-house recursive ADF→text extractor
**Decision:** pure `adfToText(node)` (~20 LoC); guard `typeof==='string'` (legacy); applied to `description` + each comment body.
**Rationale:** no reference/dep flattens ADF (llama-index stringifies raw — its bug); ADF is a JSON tree → recursive walk is the minimum that works (`rules/parsimony-ladder.md` rung 6), deterministic + unit-testable.
**Rejected — ship raw ADF JSON / an ADF npm lib:** garbage in the index / Rule 9 net-negative for 20 lines.

### ADR-5 — Lazy cloudId resolution in a shared `resolveCloudId`, cached per client instance
**Decision:** a shared `atlassian-cloudid.ts` `resolveCloudId(doFetch, accessToken)` calling `GET /oauth/token/accessible-resources` → `{cloudId:[0].id, baseUrl:[0].url}`; each client caches the result for its instance lifetime.
**Rationale:** connect stores only refresh_token (no access token at connect) → cloudId must resolve at sync using the resolved access token; caching avoids a per-page/issue repeat. Shared helper = DRY-of-knowledge (used by both clients; `rules/architecture.md § 3`). Zero schema change.
**Rejected — cloudId column / require `cloud_id` in body:** needs an access token at connect / pushes an opaque UUID on the user; accessible-resources is the documented self-service path.

### ADR-6 — Raw fetch, zero new runtime deps (Unbreakable Rule 9)
**Decision:** raw `fetch` behind injected ports; reuse `fileToText`/`OAuthTokenService`/foundation. New code only.
**Rationale:** consistent with M13–M17; `/deps-audit` confirms no `@atlassian/*`/`jira-client`/`confluence.js`/`axios`.
**Rejected — an Atlassian SDK:** Rule 9 net-negative (a second HTTP stack for a few endpoints).

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| R1 | Two content models under one app could drift into a god-adapter | MEDIUM | ADR-1: two provider_ids, one adapter each behind the shared `Connector` port; no shared mutable adapter | impl |
| R2 | cloudId resolution adds a token-flow step (extra call, possible multi-site) | MEDIUM | ADR-5: lazy + cached; take `[0]`, document multi-site; unit test with a mocked accessible-resources response | impl |
| R3 | Confluence macro / ADF fidelity loss | LOW | ADR-3 (export_view server-expanded) + ADR-4 (recursive ADF, exotic nodes degrade to text children, never crash); documented + unit-tested | impl |
| R4 | Rotating refresh_token not persisted → next sync `invalid_grant` | HIGH | ADR-2: sync rotation-persist path re-encrypts `resolved.updated` (`connector-sync.ts:143-159`); test asserts a rotated refresh_token is written back | impl |
| R5 | atlassian silently gets Google's refresher via fallback | HIGH | ADR-2: explicit `atlassian` branch in `buildTokenServiceFor`; worker-boot test asserts `tokenServiceFor('confluence')===tokenServiceFor('jira')===atlassian` | impl |

## Unresolved Questions

- **Multi-site accounts (>1 accessible resource):** M18 resolves the cloudId as `[0]` from `accessible-resources`. Open question: do any target tenants have >1 Atlassian site under one OAuth grant? Resolution: ship `[0]` + document; add a `subdomain` selector (nango `post-connection.ts:31-44` pattern) only if a user reports a multi-site need. Deferred, not blocking.
- Every other design decision is resolved by an ADR (ADR-1..ADR-6); no other open questions at plan time.

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why (Rule 9) |
|---|---|---|---|
| (Node built-in `fetch`) | node 22 | — | Atlassian Cloud REST + OAuth token endpoint HTTP (ADR-6) |
| `rehype-parse` / `unified` (via `fileToText`) | installed | npm | Confluence `export_view` HTML → text (ADR-3) — reused UNCHANGED |
| `pg` / `drizzle-orm` / `@paralleldrive/cuid2` | installed | npm | connections store + ids (unchanged) |
| `OAuthTokenService` + `TokenRefresher` port (in-tree, M12/M14) | — | — | rotating-refresh token resolution — reused UNCHANGED (ADR-2) |

### New — to be introduced

(none — ADR-6. Zero new runtime deps; the `/deps-audit` gate confirms an empty new-dep set. No `@atlassian/*`, `jira-client`, `confluence.js`, or `axios`.)

### Removed

(none)

## Dependency Graph

```
Phase 1 (descriptor + adfToText + resolveCloudId — pure, no wiring)
   ↓
Phase 2 (atlassian-token-refresher — depends on nothing but oauth-token-service port)   [parallel with P1]
   ↓
Phase 3 (Confluence client + connector — uses resolveCloudId + fileToText)
Phase 4 (Jira client + connector — uses resolveCloudId + adfToText)                      [P3, P4 parallel after P1]
   ↓
Phase 5 (wiring: connect routes + worker builder/factory/token-seam — needs P2,P3,P4)
   ↓
Phase 6 (integration: in-memory sync + real-PG isolation — needs P5)
```

## Phase 1: Descriptor + pure helpers (ADF, cloudId)

### T1.1 — atlassianDescriptor
#### Objective
Add `atlassianDescriptor` (oauth2, refresh axis) to core.
#### Why this step
The descriptor is the declarative identity for the Atlassian OAuth app (ADR-2). It documents authorize/token URLs + scopes (offline_access → refresh_token) the connect flow keys against, mirroring `microsoft365Descriptor` (`connector.ts:129-143`). Reasoning: core-first keeps the DIP boundary clean (domain declares, infra implements).
#### Files to edit
- `packages/core/src/domain/connectors/connector.ts` (+`atlassianDescriptor`)
- `packages/core/src/domain/connectors/connector.test.ts` (+test)
- `packages/core/src/domain/connectors/index.ts` (re-export, if descriptors are re-exported there)
#### Deep file dependency analysis
`ProviderDescriptor` type at `connector.ts:67-76`; template `microsoft365Descriptor:129-143`. No production consumer (descriptors are documentary — verified in blueprint § 2); tested in `connector.test.ts`.
#### TDD
RED `test_atlassian_descriptor_declares_oauth2_refresh_axis`: assert `authMode==='oauth2'`, `authorizationUrl==='https://auth.atlassian.com/authorize'`, `tokenUrl==='https://auth.atlassian.com/oauth/token'`, `apiBaseUrl==='https://api.atlassian.com'`, `authorizeParams.accessType==='offline'`, `defaultScopes` includes `offline_access` + `read:confluence-content.all` + `read:jira-work`.
#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- `test_atlassian_descriptor_declares_oauth2_refresh_axis` asserts `atlassianDescriptor.tokenUrl === 'https://auth.atlassian.com/oauth/token'` and `defaultScopes` contains `'offline_access'` — the test passes.
#### DoD
- `pnpm --filter @usetheo/rag test connector.test` green; typecheck clean.

### T1.2 — adfToText (Jira ADF→text)
#### Objective
Pure recursive `adfToText(node): string` in a new module.
#### Why this step
Jira `description`/comments are ADF JSON trees with no off-the-shelf flattener (ADR-4); this is the one novel algorithm in M18. Isolating it as a pure function makes it exhaustively unit-testable independent of HTTP. Reasoning: parsimony rung 6 — the minimum that works, no dep.
#### Files to edit
- `packages/api/src/server/connectors/adf-to-text.ts` (NEW)
- `packages/api/src/server/connectors/adf-to-text.test.ts` (NEW)
#### Deep file dependency analysis
Pure; no imports. Consumed by `jira-connector.ts` (Phase 4).
#### TDD
RED cases (edge + negative): `text` leaf → its text; `hardBreak` → `\n`; `mention`/`emoji` → `attrs.text`; a `doc` with paragraphs + heading + bulletList → newline-joined text; nested marks preserved as text; an **exotic/unknown node** → concats its `content` children (never throws); `typeof node==='string'` (legacy) → passthrough; `null`/`undefined`/empty `content` → `''`.
#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- `adf-to-text.test.ts` asserts `adfToText({type:'doc',content:[{type:'text',text:'hi'}]}) === 'hi'` and each node-kind case returns its documented string — the tests pass.
- `adf-to-text.test.ts` asserts `adfToText({type:'unknownX',content:[...]})` returns the concatenated child text and does NOT throw — the test passes.
#### DoD
- `pnpm --filter @usetheo/rag-api test adf-to-text` green.

### T1.3 — resolveCloudId (shared Atlassian cloudId resolver)
#### Objective
Shared `resolveCloudId(doFetch, accessToken): Promise<{cloudId, baseUrl}>`.
#### Why this step
Both clients need the same `accessible-resources` call (ADR-5); one shared helper avoids duplicating the contract knowledge (DRY). Reasoning: `rules/architecture.md § 3` — cross-cutting knowledge in one module.
#### Files to edit
- `packages/api/src/server/connectors/atlassian-cloudid.ts` (NEW)
- `packages/api/src/server/connectors/atlassian-cloudid.test.ts` (NEW)
#### Deep file dependency analysis
Injected fetch (hermetic). Consumed by both clients (Phases 3-4).
#### TDD
RED: a mocked `GET /oauth/token/accessible-resources` returning `[{id:'cid',url:'https://x.atlassian.net',...}]` → `{cloudId:'cid', baseUrl:'https://x.atlassian.net'}`; **negative:** an empty array → typed error (no accessible resource); a non-2xx → typed error.
#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- `atlassian-cloudid.test.ts` asserts `resolveCloudId(fetchOk, 'tok')` returns `{cloudId:'cid',baseUrl:'https://x.atlassian.net'}`, and asserts `resolveCloudId(fetchEmpty, 'tok')` rejects with the typed no-resource error — both tests pass.
#### DoD
- `pnpm --filter @usetheo/rag-api test atlassian-cloudid` green.

## Phase 2: Atlassian token refresher

### T2.1 — createAtlassianTokenRefresher
#### Objective
Rotating-refresh `TokenRefresher` for Atlassian (clone MS).
#### Why this step
Atlassian rotates refresh_tokens (ADR-2); the refresher exchanges a refresh_token for an access token + a NEW refresh_token, mapping `invalid_grant→OAuthRevokedError`. Reasoning: clone `microsoft365-token-refresher.ts` (proven pattern), changing only the token URL + body encoding (Atlassian `/oauth/token` accepts JSON).
#### Files to edit
- `packages/api/src/server/connectors/atlassian-token-refresher.ts` (NEW)
- `packages/api/src/server/connectors/atlassian-token-refresher.test.ts` (NEW)
#### Deep file dependency analysis
Implements `TokenRefresher` from `oauth-token-service.ts:13`; template `microsoft365-token-refresher.ts:34-93`.
#### TDD
RED: a successful refresh returns `{accessToken, expiresAt, refreshToken}` with the ROTATED refresh_token surfaced (edge: the response includes a new refresh_token → it is returned to persist); **negative:** `invalid_grant` → `OAuthRevokedError('revoked')`; a non-200 → `OAuthRevokedError('error')`; a 200 with no access_token → typed error. Deterministic clock injected.
#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- `atlassian-token-refresher.test.ts` asserts a success response returns `refreshToken === '<new-rotated>'`; asserts an `invalid_grant` response rejects with `OAuthRevokedError` where `.reason === 'revoked'`; asserts a 200-with-no-access_token rejects with a typed error — the tests pass.
#### DoD
- `pnpm --filter @usetheo/rag-api test atlassian-token-refresher` green.

## Phase 3: Confluence client + connector

### T3.1 — confluence-client.ts
#### Objective
`ConfluenceClient` port + raw-fetch adapter (lazy cloudId, list/search/fetch pages, typed errors).
#### Why this step
The adapter reconstructs the Confluence Cloud REST endpoints (blueprint § 4) the python client hides, behind an injected-fetch port for hermetic testing. Reasoning: mirrors `slack-client.ts` (single `call` choke point + typed error taxonomy); DIP boundary.
#### Files to edit
- `packages/api/src/server/connectors/confluence-client.ts` (NEW)
- `packages/api/src/server/connectors/confluence-client.test.ts` (NEW)
#### Deep file dependency analysis
Uses `resolveCloudId` (T1.3). Emits typed `AtlassianApiError` (fatal/skippable/retryable — token_revoked/403 fatal, page-deleted/404 skippable, 429/5xx retryable). Addresses `https://api.atlassian.com/ex/confluence/{cloudId}/wiki/rest/api/content…`.
#### TDD
RED: `listPages(space, {cql, cursor})` paginates via `_links.next` cursor; `getPage(id)` returns `body.export_view.value` HTML + `version.when`; lazy cloudId resolved once then cached (assert accessible-resources called once across 2 calls); **negative:** 401/`invalid_auth`→fatal, 404→skippable, 429→retryable with Retry-After.
#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- `confluence-client.test.ts` asserts `listPages` follows the `_links.next` cursor across 2 pages; asserts `resolveCloudId`'s `accessible-resources` fetch is called exactly once across 2 client calls (cached); asserts a 404 response throws `AtlassianApiError` with `.skippable === true` and a 401 with `.fatal === true` — the tests pass.
#### DoD
- `pnpm --filter @usetheo/rag-api test confluence-client` green.

### T3.2 — confluence-connector.ts
#### Objective
`ConfluenceConnector` implementing the `Connector` port (discover CQL watermark, fetch export_view→fileToText).
#### Why this step
Maps Confluence pages to `SourceRef`/`SourceContent` on the shared port: `discover` walks pages via CQL `lastModified >= watermark`, emits one ref per page (`external_id`=page id), advances the watermark to the max `version.when`; `fetch` runs `body.export_view` HTML through `fileToText('text/html')`. Reasoning: reuse `fileToText` (ADR-3) + M14 cursor-map defensive parse.
#### Files to edit
- `packages/api/src/server/connectors/confluence-connector.ts` (NEW)
- `packages/api/src/server/connectors/confluence-connector.test.ts` (NEW)
#### Deep file dependency analysis
Depends on `ConfluenceClient` port + `fileToText` (`ingest/file-to-text.ts:57`). Cursor = `{lastModified watermark}` JSON (M14 shape).
#### TDD
RED: first discover lists pages, emits refs by `{id}`, advances watermark to max `version.when`; incremental discover passes `lastModified >= watermark` in CQL; fetch renders `export_view` HTML → text via fileToText; **negative:** a bounded 429 retry then a persistent throttle propagates typed error; a page-deleted (404 skippable) → `SourceUnavailableError` (per-source skip); a fatal token error → throws (fails closed).
#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- `confluence-connector.test.ts` asserts `discover()` emits one `SourceRef` per page with `externalId === '<pageId>'` and `nextCursor` equals the max `version.when`; asserts an incremental `discover(cursor)` sends `lastModified >= <watermark>` in the CQL; asserts `fetch` returns the `fileToText`-rendered `export_view` text; asserts a 404 page yields a per-source skip and a fatal token error rejects — the tests pass.
#### DoD
- `pnpm --filter @usetheo/rag-api test confluence-connector` green.

## Phase 4: Jira client + connector

### T4.1 — jira-client.ts
#### Objective
`JiraClient` port + raw-fetch adapter (lazy cloudId, JQL search pagination, typed errors).
#### Why this step
Reconstructs Jira Cloud `GET /rest/api/3/search/jql` incremental search (blueprint § 4) behind an injected-fetch port. Reasoning: mirrors `slack-client.ts` + reuses `resolveCloudId`.
#### Files to edit
- `packages/api/src/server/connectors/jira-client.ts` (NEW)
- `packages/api/src/server/connectors/jira-client.test.ts` (NEW)
#### Deep file dependency analysis
Uses `resolveCloudId` (T1.3). Addresses `https://api.atlassian.com/ex/jira/{cloudId}/rest/api/3/…`. Same `AtlassianApiError` taxonomy (share the error type with confluence-client via a small `atlassian-error.ts` if warranted, else duplicate the tiny enum — decide in REFACTOR).
#### TDD
RED: `searchIssues({jql, nextPageToken})` paginates via `nextPageToken` returning issues with `key`,`id`,`fields.updated`,`fields.summary`,`fields.description`(ADF),`fields.comment`; lazy cloudId cached; **negative:** 401 fatal, 404 skippable, 429 retryable.
#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- `jira-client.test.ts` asserts `searchIssues` paginates via `nextPageToken` across 2 pages returning issues with `key`/`id`/`fields.updated`; asserts the cloudId `accessible-resources` fetch is called once (cached); asserts a 404 throws `AtlassianApiError.skippable === true` and a 429 throws `.retryable === true` — the tests pass.
#### DoD
- `pnpm --filter @usetheo/rag-api test jira-client` green.

### T4.2 — jira-connector.ts
#### Objective
`JiraConnector` (discover JQL watermark, fetch summary+ADF description+comments→text).
#### Why this step
Maps Jira issues to the shared port: `discover` searches `updated >= watermark ORDER BY updated ASC`, emits one ref per issue (`external_id`=issue id, name=issue key), advances watermark to max `fields.updated`; `fetch` assembles `summary` + `adfToText(description)` + each `adfToText(comment.body)`. Reasoning: reuse `adfToText` (T1.2) + cursor-map.
#### Files to edit
- `packages/api/src/server/connectors/jira-connector.ts` (NEW)
- `packages/api/src/server/connectors/jira-connector.test.ts` (NEW)
#### Deep file dependency analysis
Depends on `JiraClient` port + `adfToText` (T1.2). Cursor = `{updated watermark}` JSON.
#### TDD
RED: first discover searches + emits refs by issue id, watermark = max `fields.updated`; incremental discover passes `updated >= watermark` JQL; fetch assembles summary + ADF description + ADF comments to text; **negative:** bounded 429 retry then propagate; issue-deleted (404) → `SourceUnavailableError`; fatal token → throws.
#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- `jira-connector.test.ts` asserts `discover()` emits one `SourceRef` per issue with `externalId === '<issueId>'` and `nextCursor` equals the max `fields.updated`; asserts incremental `discover(cursor)` sends `updated >= <watermark>` JQL; asserts `fetch` returns `summary + adfToText(description) + adfToText(comment)` joined text; asserts a 404 issue → per-source skip and a fatal token → reject — the tests pass.
#### DoD
- `pnpm --filter @usetheo/rag-api test jira-connector` green.

## Phase 5: Wiring (routes + worker + token seam)

### T5.1 — connect routes /v1/connectors/{confluence,jira}/connect
#### Objective
Two connect routes (copy MS-365) storing the refresh-axis credential.
#### Why this step
The routes ingest a user-provided Atlassian `refresh_token`, encrypt it fail-closed, and create a workspace-scoped connection with provider_id confluence/jira. Reasoning: copy the MS-365 route (`connectors.ts:168-201`) verbatim except provider_id; ConnectBody already has `refresh_token` (no new field).
#### Files to edit
- `packages/api/src/server/handlers/connectors.ts` (+2 routes)
- `packages/api/tests/contract/connectors.contract.test.ts` (+confluence/jira tests)
#### Deep file dependency analysis
`requireScopeOnPrincipal('rag:write')`; `deps.vault` fail-closed 503; `getPrincipal(c).workspaceId` (never body); collection-ownership 404. `presentConnection` never echoes the credential.
#### TDD
RED (contract): valid POST → 201, provider_id confluence/jira, refresh_token encrypted (ciphertext≠token), never echoed; **negative:** rag:read → 403; foreign collection → 404; missing refresh_token → 422; no vault → 503.
#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- `connectors.contract.test.ts` asserts, for BOTH `/v1/connectors/confluence/connect` and `/jira/connect`: a valid POST returns `201` with `provider_id` set and the stored ciphertext `!== body.refresh_token` (never echoed); a `rag:read` principal returns `403`; a foreign collection returns `404`; a missing `refresh_token` returns `422`; no vault returns `503` — the tests pass.
#### DoD
- `pnpm --filter @usetheo/rag-api test connectors.contract` green.

### T5.2 — worker wiring (builder + factory + token seam)
#### Objective
Wire confluence/jira into ConnectorBuilderSet + buildConnectorFactory + buildTokenServiceFor (atlassian branch) + env-built aTokenService.
#### Why this step
The composition root instantiates the clients/connectors, adds the two factory dispatch branches, and — load-bearing — adds the explicit `atlassian` token-service branch so confluence/jira get the Atlassian refresher (not the Google fallback). Reasoning: mirrors the MS-365 wiring (`worker.ts:767-772,801,819-822`); ADR-2/ADR-5 gotchas.
#### Files to edit
- `packages/api/src/worker.ts` (ConnectorBuilderSet keys, factory branches, buildTokenServiceFor atlassian param+branch, dynamic imports, aTokenService from `ATLASSIAN_OAUTH_CLIENT_ID/SECRET`)
- `packages/api/src/worker-boot.test.ts` (+assertions)
#### Deep file dependency analysis
`ConnectorBuilderSet:536-546`; `buildConnectorFactory:554-577`; `buildTokenServiceFor:597-617` (+`atlassian?` param, `providerId==='confluence'||'jira' → services.atlassian ?? fallback`); `NON_OAUTH_PROVIDERS:585` UNCHANGED (atlassian absent); dynamic imports `:731`; instantiation `:798`; token wiring `:819`.
#### TDD
RED (worker-boot): `factory('confluence', material).providerId==='confluence'` (and jira); unknown provider still throws; `tokenServiceFor('confluence')===tokenServiceFor('jira')===aTokenService` (same atlassian service, NOT the google fallback); other providers' dispatch unchanged.
#### Concurrency tests
(none — single-threaded)
<!-- worker boot may bump timeout to 30s like M16/M17 under parallel dynamic-import load -->
#### Acceptance Criteria
- `worker-boot.test.ts` asserts `factory('confluence', m).providerId === 'confluence'` and `factory('jira', m).providerId === 'jira'`; asserts `tokenServiceFor('confluence') === tokenServiceFor('jira') === aTokenService` (and `!== gTokenService`); asserts an unknown provider still throws and the other providers' dispatch is unchanged — the tests pass.
#### DoD
- `pnpm --filter @usetheo/rag-api test worker-boot` green.

## Phase 6: Integration (sync + isolation)

### T6.1 — in-memory sync + real-PG isolation
#### Objective
Prove the end-to-end sync path + cross-tenant isolation for both providers.
#### Why this step
The in-memory sync proves a confluence page + a jira issue are ingested by external_id, an unchanged re-sync is a no-op, and a ROTATED refresh_token is persisted (re-encrypt) — the opposite of the M17 no-refresh assertion. The real-PG test proves tenant isolation + encrypted-at-rest + fail-closed. Reasoning: mirrors the M17 T5.1 tests.
#### Files to edit
- `packages/api/src/server/connectors/connector-sync.test.ts` (+confluence + jira sync cases)
- `packages/api/tests/integration/atlassian-connector-isolation-pg.integration.test.ts` (NEW)
#### Deep file dependency analysis
`syncConnection` UNCHANGED; fake ConfluenceClient/JiraClient + a token service returning a ROTATED refresh_token (`resolved.updated`) to prove re-encrypt. Real-PG mirrors `microsoft365-connector-isolation-pg.integration.test.ts`.
#### TDD
RED (in-memory): confluence sync ingests a page by `{id}` (created); jira sync ingests an issue by `{id}` (created); unchanged re-sync → `bumped===0`; the token service returns a rotated refresh_token → the stored ciphertext CHANGES (re-encrypt persisted). RED (real-PG): tenant B `get` of tenant A's confluence connection → undefined; refresh_token encrypted at rest (plaintext not in row); connect fail-closed 503 without vault (for at least one atlassian provider_id, ideally both).
#### Failure scenarios
See `## Failure scenarios` — token revoked / 429 / page-or-issue-deleted / permission-lost, each asserted via the connector unit tests (T3.2/T4.2) + the sync path.
#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- `connector-sync.test.ts` asserts a confluence sync sets `ingested === 1` with the page fetchable by `checkExternalId('<pageId>')`, a jira sync likewise by `<issueId>`, an unchanged re-sync sets `bumped === 0`, and a token service returning a rotated `updated` credential causes the stored ciphertext to CHANGE (re-encrypt). The real-PG test asserts tenant B `get` of tenant A's connection is `undefined`, the row ciphertext does not contain the plaintext refresh_token, and connect without a vault returns `503` — the tests pass.
#### DoD
- `pnpm --filter @usetheo/rag-api test connector-sync` + `test:integration atlassian-connector-isolation` green.

## Coverage Matrix

| Milestone DoD item | Task(s) |
|---|---|
| Confluence discover (REST + cursor + lastModified watermark) / fetch (export_view→text); external_id=page id | T3.1, T3.2, ADR-3 |
| Jira discover (JQL updated>= + pagination) / fetch (summary+description+comments→text); external_id=issue key/id | T4.1, T4.2, T1.2 |
| `atlassian` descriptor (3LO URLs, scopes, offline_access refresh) | T1.1 |
| Reuse proof: vault/sync/cursor/resolveIngest/isolation/OAuthTokenService UNCHANGED — adapters+descriptor+routes+factory only | Baseline Context, T5.1, T5.2, T6.1 |
| Incremental (unchanged=no-op) + isolation + failure scenarios (token revoked/429/deleted/permission) typed | T3.2, T4.2, T6.1, Failure scenarios |
| real-PG cross-tenant isolation test (≥1 atlassian connection) | T6.1 |
| rotating refresh_token persisted | T2.1, T6.1 (re-encrypt assertion), R4 |
| explicit atlassian token-service branch (not google fallback) | T5.2, R5 |
| pnpm -r test + typecheck + lint green; /code-quality PASS; rag:write + fail-closed vault; secrets never logged/returned; CHANGELOG; /review READY_TO_MERGE | Final Phase, T5.1, T5.2 |
| Zero new runtime deps | ADR-6, /deps-audit |
| cloudId 3LO resolution documented + tested | T1.3, ADR-5, R2 |
| Confluence storage-format→text fidelity documented | ADR-3, R3 |

## Global Definition of Done

- All phase DoDs green.
- `pnpm -r test` + `pnpm -r typecheck` + `pnpm -r lint` green (0 errors).
- Real-PG integration green (`THEORAG_PG_URI` set).
- `/code-quality atlassian-connector` ∈ {PASS, PASS_WITH_CAVEATS}.
- CHANGELOG `[Unreleased] § Added` M18 entry.
- Every new file ≤ ~500 LoC (`rules/architecture.md`).
- Per-verb `rag:write` scope on both routes; fail-closed vault 503; secrets never logged/echoed.
- Zero new runtime deps (`/deps-audit` PASS).

## Failure scenarios (external I/O — Atlassian Cloud REST)

| Dependency | Failure mode | Test reproduces it | Expected behavior |
|---|---|---|---|
| Atlassian OAuth `/oauth/token` | `invalid_grant` (revoked/expired/spent-rotated refresh_token) | refresher test returns `invalid_grant` | `OAuthRevokedError('revoked')` → sync flips status fail-closed |
| Atlassian OAuth `/oauth/token` | non-200 / no access_token | refresher test | typed `OAuthRevokedError('error')` |
| accessible-resources | empty array / non-2xx | cloudid test | typed error (no cloudId → cannot proceed) |
| Confluence/Jira REST | 429 (rate limit) | client test 429 + Retry-After | typed retryable `AtlassianApiError`; connector bounded-retries then propagates |
| Confluence/Jira REST | 404 (page/issue deleted) | client test 404 | skippable → `SourceUnavailableError` → per-source skip, sweep continues |
| Confluence/Jira REST | 401/403 (token revoked / permission lost) | client test 401/403 | fatal → throws → sync fails closed |
| Confluence/Jira REST | 5xx (Atlassian outage) | client test 5xx | retryable throttle (parity with M17) |

## Final Phase: Integration Validation (MANDATORY)

### Execution
1. `pnpm -r test` (all packages) — green.
2. `pnpm -r typecheck` — 0 errors.
3. `pnpm -r lint` — 0 errors.
4. `THEORAG_PG_URI=… pnpm --filter @usetheo/rag-api test:integration` — green (incl. atlassian isolation).
5. `/code-quality atlassian-connector` — PASS.

### Acceptance Criteria
- The full chain (test + typecheck + lint + integration + code-quality) passes; both connectors ingest real content by external_id; rotating refresh_token persisted; cross-tenant isolation proven on real PG.

### If Validation Fails
- Loop back to the failing task's phase (per `rules/cycle-implement.md`); never weaken a test or lower a gate.
