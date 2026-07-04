---
slug: microsoft365-connector
milestone_id: M14
created_at: 2026-07-04
goal: Add a Microsoft 365 (SharePoint + OneDrive via MS Graph) connector that reuses the M12 Connector foundation, proven by a real-PG sync test ingesting a Graph driveItem by external_id + a cross-tenant isolation test.
---

# Plan: Microsoft 365 connector (SharePoint + OneDrive via MS Graph) — M14

## Goal

Add a `microsoft-365` connector — a `Microsoft365Connector` adapter + `microsoft365Descriptor` + Entra `TokenRefresher` — that ingests OneDrive + SharePoint files by Graph `driveItem.id` via the M11 re-ingest primitive and syncs incrementally via the Graph `/delta` cursor, reusing the M12 foundation, **proven** by a real-Postgres connector-sync integration test (delta → `resolveIngest` by `external_id`, cursor advance) + a real-PG cross-tenant isolation test — both green.

## Context

M14 is the next roadmap milestone: the #1 enterprise-demanded source. It is a **drop-in third provider** after M12 (Google Drive) + M13 (Notion). The design + MS Graph mechanics are grounded in the discovery blueprint (`.claude/knowledge-base/discoveries/blueprints/microsoft365-connector-blueprint.md`), which cites authoritative MS docs (delta, drive discovery, Entra token refresh) + the in-repo framework map. Google Drive is the closest template (OAuth2-refresh axis, delta cursor); Notion proved raw-`fetch` (no SDK).

## Baseline Context

### Files that will be touched

| File | LoC | git sha (last touch) | Why it exists |
|---|---|---|---|
| `packages/core/src/domain/connectors/connector.ts` | 115 | M13 | Domain `Connector` port + `ProviderDescriptor` + the `google`/`notion` descriptors. M14 adds `microsoft365Descriptor`. |
| `packages/api/src/server/connectors/microsoft365-connector.ts` | 0 (NEW) | — | The `Connector` adapter — discover (multi-drive delta) + fetch (download→fileToText). |
| `packages/api/src/server/connectors/microsoft365-client.ts` | 0 (NEW) | — | Raw-`fetch` MS Graph port: `listDrives`, `delta`, `downloadContent`; typed `Microsoft365ApiError`. |
| `packages/api/src/server/connectors/microsoft365-token-refresher.ts` | 0 (NEW) | — | Raw-`fetch` Entra refresh_token exchange → `TokenRefresher`. |
| `packages/api/src/server/connectors/oauth-token-service.ts` | 96 | M12 | UNCHANGED (the service). M14 wires it per-provider via a factory in the sync deps. |
| `packages/api/src/server/connectors/connector-sync.ts` | 166 | M13 | `tokenService` dep becomes a `tokenServiceFor(providerId)` factory (mirrors `connectorFactory`); loop UNCHANGED. |
| `packages/api/src/server/handlers/connectors.ts` | 149 | M13 | add `POST /v1/connectors/microsoft-365/connect` (Google-shaped, refresh_token axis). |
| `packages/api/src/worker.ts` | ~681 | #74 | add the `microsoft-365` connectorFactory branch + wire the MS token refresher (env-gated) + the per-provider tokenService factory. |
| `packages/api/src/server/ingest/file-to-text.ts` | ~77 | M8 | UNCHANGED — `fetch` calls `fileToText(buf, mime, name)` for docx/pptx/xlsx/pdf. |

### Current callers / dependents

(blast-radius of the sync `tokenService`→factory change — the only framework touch)

- `syncConnection` (`connector-sync.ts:95`) calls `deps.tokenService.resolveAccessToken(cred)` — the ONE call site of the tokenService. Changes to `deps.tokenService(conn.provider_id).resolveAccessToken(cred)`.
- `worker.ts:644-676` constructs the tokenService + wires it into `syncConnection` deps — the ONE composition-root wiring. Changes to construct a per-provider map.
- `connector-sync.test.ts` (unit) injects a fake `tokenService` — updated to the factory shape.
- `resolveAccessToken(cred)` signature + `OAuthTokenService` internals: UNCHANGED (only wired N times).
- `Connector` port, `SourceRef`/`SourceContent`/`DiscoverResult`, `CredentialVault`, `connections` table, `ConnectionsRepository`, `resolveIngest`: UNCHANGED (M14 consumes them).

### Domain glossary

- **driveItem** — a Graph file/folder; its `id` is the stable `external_id`. M14 uses a **composite externalId** `"{driveId}:{itemId}"` so `fetch` can address the item across N drives.
- **delta / deltaLink** — Graph incremental cursor (`@odata.deltaLink`) ≈ Google's `newStartPageToken`. Per-drive; M14 encodes a `{driveId: deltaLink}` JSON map in the single connection cursor.
- **drive** — a OneDrive (one per user) or a SharePoint document library (N per site). M14 enumerates connected drives.
- **tokenServiceFor** — a per-provider token-service factory (new), mirroring the existing `connectorFactory`.

### Architecture boundaries affected

The domain `Connector`/`ProviderDescriptor` ports (packages/core) stay pure. The infra adapters (packages/api/server/connectors) implement them holding the concrete Graph REST calls (DIP — `rules/architecture.md §2`). Raw `fetch` (no SDK) keeps the dependency surface flat. The composition root (worker.ts) wires provider→adapter + provider→tokenService.

## Prior Art & Related Work

- **Discovery blueprint** `.claude/knowledge-base/discoveries/blueprints/microsoft365-connector-blueprint.md` (this milestone) — MS Graph mechanics + framework map + ADRs, authoritative-sourced.
- **M12 Google Drive** (`google-drive-connector.ts`, `google-token-refresher.ts`) — the OAuth2-refresh + delta-cursor template.
- **M13 Notion** (`notion-connector.ts`, `notion-client.ts`) — raw-`fetch` (no SDK) + minimal-surface proof.
- **M11 `resolveIngest`** — external_id re-ingest (unchanged=no-op, changed=version bump) the sync calls.
- **M8 `fileToText`** — the text extractor `fetch` reuses.

## ADRs

### ADR-1 — Raw `fetch`, NO Microsoft SDK (Rule 9 / YAGNI)
**Decision:** the MS Graph client + Entra token refresher use Node's built-in `fetch`; NO `@microsoft/microsoft-graph-client` or `@azure/msal-node`.
**Rationale:** M14 calls ~4 Graph endpoints + one OAuth form-POST — all plain REST; the Notion connector already proves raw-`fetch` in this framework (`architecture.md`, parsimony ladder rung 2: stdlib does it).
**Alternatives rejected:** the Graph SDK (large Kiota-generated API + deep transitive tree for 4 calls); MSAL (we do only the refresh_token grant, ~15 lines). `/deps-audit` confirms zero new runtime deps.

### ADR-2 — Multi-drive delta encoded in the single connection cursor
**Decision:** the cursor is a JSON `{ [driveId]: deltaLink }`; `discover` enumerates connected drives, runs delta per drive, emits `SourceRef` with a **composite `externalId = "{driveId}:{itemId}"`**; `fetch` parses it.
**Rationale:** MS spans N drives per connection but the `Connector` port has ONE `nextCursor` — the JSON map keeps the connections-table + port UNCHANGED (blueprint ADR-2).
**Alternatives rejected:** one-connection-per-drive (explodes connection count + reconnect UX); a new per-drive cursor table (breaks "reuse the table unchanged").

### ADR-3 — Per-provider token-service factory (the one framework touch)
**Decision:** the sync's `tokenService` dep becomes `tokenServiceFor: (providerId) => OAuthTokenService`, mirroring the existing `connectorFactory`. `OAuthTokenService` internals + `resolveAccessToken(cred)` are UNCHANGED.
**Rationale:** Microsoft is the FIRST second refresh-based provider (Notion never refreshes → far-future expiry). Google's refresher hits Google's endpoint; Microsoft's hits Entra's — a single shared refresher cannot serve both. The credential carries no provider, so dispatch must happen where the provider is known (the sync, from `conn.provider_id`). The factory is the minimal, consistent extension (exactly parallel to `connectorFactory`).
**Alternatives rejected:** extend `resolveAccessToken(providerId, cred)` + a refreshers-map inside the service (touches the service signature + all callers); sniff the provider from the refresh_token format (fragile workaround — Rule 3). The DoD's "OAuthTokenService unchanged" holds (the service is unchanged; it is wired per-provider) — the DoD under-specified multi-refresh-provider because it assumed no-refresh Notion as the 2nd provider.

### ADR-4 — Entra refresh mirrors Google's shape (raw-fetch)
**Decision:** `createMicrosoft365TokenRefresher({clientId, clientSecret})` POSTs `grant_type=refresh_token` to `https://login.microsoftonline.com/common/oauth2/v2.0/token`; returns `{accessToken, expiresAt: Date.now()+expires_in*1000, refreshToken}` (MS rotates → always persist); `invalid_grant`→`OAuthRevokedError('revoked')`, other→`'error'`. Same shape as `google-token-refresher.ts`.
**Rationale:** authoritative Entra doc (blueprint §2): `offline_access` scope issues a (rotating) refresh_token; the response fields are `access_token`/`expires_in`/`refresh_token`.
**Alternatives rejected:** MSAL confidential-client (ADR-1).

### ADR-5 — Drive discovery scope: `/me/drive` + connected SharePoint site drives
**Decision:** `discover` enumerates `GET /me/drive` (OneDrive) + the document-library drives of sites from `GET /sites?search=*` (`GET /sites/{id}/drives`), documented.
**Rationale:** the DoD allows "scope to explicitly connected sites/drives, documented"; delegated `Files.Read.All`+`Sites.Read.All` is the M14 axis.
**Alternatives rejected:** app-permissions tenant-wide crawl (needs admin consent + `Sites.FullControl.All` — out of the M14 delegated axis).

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| The `tokenService`→factory change touches the shared sync + composition root (ADR-3). | MEDIUM | Minimal + consistent with `connectorFactory`; the sync loop is unchanged; `connector-sync.test.ts` updated; a diff review shows only the factory selection changed. | impl |
| MS Graph delta + drive discovery are external — a wrong URL/field fails only against the live API, not unit tests. | MEDIUM | Hermetic fake `Microsoft365Client` unit-tests the connector logic (cursor map, composite id, removed→removed, throttling); the URLs/fields are pinned from authoritative docs (blueprint §2); the connect-route + isolation are real-PG tested. Live Graph e2e is out of scope (no test tenant) — documented, like the M12/M13 connectors (which also fake the client). | impl |
| Graph 429/503 throttling is stricter than Google's. | LOW | ADR-4/blueprint §4: honor `Retry-After`, bounded in-connector retry, else typed error → status `error`, cursor intact (sync already does this). Unit-tested via the fake client returning 429. | impl |
| Per-drive delta accumulates a full page-set in memory before the connector streams it (EC-7). | LOW | Same array-return shape as the M12 Google `listChanges`; the SYNC still ingests sources one-at-a-time (the bound that matters). Streaming the delta as an AsyncIterable is a future optimization, not an M14 blocker. Documented. | impl |
| `tokenServiceFor(unknownProvider)` defaults to the never-refresh path (EC-8). | LOW | An unwired provider fails-closed (`revoked`/`error`), not a corruption; only wired providers create connections. Documented. | impl |

## Unresolved Questions

(none — every decision is resolved at plan time): raw-fetch (ADR-1), JSON cursor map + composite externalId (ADR-2), per-provider tokenService factory (ADR-3), Entra refresh shape (ADR-4), drive scope (ADR-5). Live-Graph e2e is explicitly out of scope — the connector logic is proven hermetically + the framework wiring is real-PG tested, matching the M12/M13 precedent.

## Failure scenarios

External I/O: MS Graph (HTTP) + Entra token (HTTP) + Postgres (store, via the sync). Scenarios that MUST be proven:

- **Entra — refresh_token revoked:** the token endpoint returns `invalid_grant` → the refresher throws `OAuthRevokedError('revoked')` → the sync flips the connection to `revoked`, does not advance the cursor, does not retry. Reproduced by a fake refresher returning invalid_grant.
- **MS Graph — 429/503 throttling:** the client surfaces `Microsoft365ApiError{status, retryAfter}`; the connector honors `Retry-After` with a bounded retry, then propagates → the sync leaves the cursor intact + status `error`. Reproduced by the fake client returning 429 with a `Retry-After`.
- **MS Graph — removed item (`deleted` facet):** the connector emits `SourceRef{removed:true}` → the sync deletes the document (`checkExternalId` + delete). Reproduced by the fake client returning a delta with a `deleted` item.
- **MS Graph — 410 Gone delta token:** the client signals resync → the connector drops that drive's deltaLink → next `discover` re-enumerates that drive from scratch. Reproduced by the fake client returning 410 for a stale token.
- **MS Graph — drive permission lost (403 on one drive):** the connector skips that drive (typed error), continues the others (does not fail the whole sync). Reproduced by the fake client 403-ing one drive.
- **File — oversized / non-extractable MIME:** `fetch`/`discover` skips gracefully (no throw) for MIME ∉ `SUPPORTED_MIMES` or `size` over the cap. Reproduced by the fake returning an unsupported MIME.
- **Postgres — cross-tenant:** a Microsoft connection is workspace-scoped; tenant B cannot resolve tenant A's connection. Real-PG isolation test.

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| (Node built-in `fetch`) | node 22 | — | MS Graph + Entra HTTP (ADR-1) |
| `pg` / `drizzle-orm` | installed | npm | connections store (unchanged) |
| `@paralleldrive/cuid2` | installed | npm | connection ids (unchanged) |

### New — to be introduced

(none — ADR-1. Zero new runtime deps; `/deps-audit` gate.)

### Removed

(none)

## Phase 1: descriptor + Entra token refresher + per-provider tokenService factory

### T1.1 — `microsoft365Descriptor` + raw-fetch Entra `TokenRefresher`

#### Objective
The provider descriptor + a token refresher that exchanges a refresh_token against Entra, typed-fail-closed on revoke.

#### Why this step (action + reasoning)
1. **What:** add `microsoft365Descriptor` to `connector.ts` (authorize/token URLs, scopes `offline_access Files.Read.All Sites.Read.All`, `authorizeParams {responseType:'code', accessType:'offline'}`). Add `microsoft365-token-refresher.ts` — raw `POST` to the Entra token endpoint (`grant_type=refresh_token` + client_id + client_secret + scope + refresh_token), parse `{access_token, expires_in, refresh_token}` → `{accessToken, expiresAt: now+expires_in*1000, refreshToken}`; `invalid_grant`→`OAuthRevokedError('revoked')`.
2. **Why now:** the descriptor + refresher are the foundation the connect route + token service consume.

#### Files to edit
```
packages/core/src/domain/connectors/connector.ts — add microsoft365Descriptor
packages/api/src/server/connectors/microsoft365-token-refresher.ts (NEW)
packages/api/src/server/connectors/microsoft365-token-refresher.test.ts (NEW)
```

#### Deep file dependency analysis
The refresher implements the UNCHANGED `TokenRefresher` port (`oauth-token-service.ts:39`) + throws the UNCHANGED `OAuthRevokedError`. `fetch` is global (node 22). The descriptor sits beside `googleDriveDescriptor`/`notionDescriptor`.

#### TDD
RED: `test_ms_refresher_exchanges_refresh_token_for_access_token` — fake `fetch` returns `{access_token:'at', expires_in:3599, refresh_token:'rt2'}`; `refresh('rt1')` → `{accessToken:'at', expiresAt≈now+3599000, refreshToken:'rt2'}` (rotation surfaced).
RED: `test_ms_refresher_maps_invalid_grant_to_revoked` — fake `fetch` returns 400 `{error:'invalid_grant'}` → throws `OAuthRevokedError` with `nextStatus==='revoked'`.
RED: `test_ms_refresher_maps_other_error_to_error_status` — 500 → `OAuthRevokedError` `nextStatus==='error'`.
RED (EC-6): `test_ms_refresher_missing_access_token_throws` — a 200 body `{expires_in:3599}` with NO `access_token` → `OAuthRevokedError(...,'error')` (parity with google-token-refresher.ts:32), not a silent `accessToken: undefined`.
GREEN: implement the raw-fetch refresher + descriptor.
VERIFY: `pnpm --filter @usetheo/rag-api test microsoft365-token-refresher`

#### Concurrency tests
(none — single-threaded). The refresher is a pure request/response; no shared mutable state; the concurrency proof (single-flight sync) lives at the sync layer (T5.1), unchanged.

#### Acceptance Criteria
- [ ] `refresh(refreshToken)` returns `{accessToken, expiresAt, refreshToken}` with `expiresAt === now + expires_in*1000` and the rotated `refreshToken` — asserted with a fake `fetch`.
- [ ] `invalid_grant` → `OAuthRevokedError` with `nextStatus === 'revoked'`; any other failure → `nextStatus === 'error'` — asserted (typed-error negative cases).
- [ ] `microsoft365Descriptor` has the Entra authorize/token URLs + `offline_access Files.Read.All Sites.Read.All` scopes — asserted.
- [ ] `pnpm -r typecheck` exits 0 with 0 errors; `pnpm -r lint` exits 0 with 0 errors.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test microsoft365-token-refresher` reports 0 failing tests.

### T1.2 — per-provider `tokenServiceFor` factory (ADR-3 framework touch)

#### Objective
The sync selects the token service by provider, so Google and Microsoft each refresh against their own endpoint.

#### Why this step (action + reasoning)
1. **What:** change `ConnectorSyncDeps.tokenService: OAuthTokenService` → `tokenService: (providerId: string) => OAuthTokenService`; the ONE call site becomes `deps.tokenService(conn.provider_id).resolveAccessToken(cred)`. `OAuthTokenService` + `resolveAccessToken` UNCHANGED.
2. **Why now:** without per-provider selection, a Microsoft connection would refresh against Google's endpoint (invalid_grant). This is the minimal framework extension (mirrors `connectorFactory`).

#### Files to edit
```
packages/api/src/server/connectors/connector-sync.ts — tokenService dep → factory; one call site
packages/api/src/server/connectors/connector-sync.test.ts — fake tokenService → factory shape
```

#### Deep file dependency analysis
The only tokenService call site is `connector-sync.ts:95`. `worker.ts:673` passes the dep — updated in T4.2. The connector-sync unit tests inject a fake tokenService — updated to `() => fake`.

#### TDD
RED: `test_sync_selects_token_service_by_provider` — a factory returns a spy per provider; `syncConnection` on a `microsoft-365` connection calls the microsoft token service, not the google one.
GREEN: change the dep to a factory + the call site.
REFACTOR: keep the loop identical (only the token-service selection changed).
VERIFY: `pnpm --filter @usetheo/rag-api test connector-sync`

#### Concurrency tests
The existing single-flight `claimForSync` CAS test stays (regression guard) — a **concurrent test** of two sync jobs on one connection: exactly one claims, the other skips. Unchanged by the factory change; re-run to prove no regression.

#### Acceptance Criteria
- [ ] `syncConnection` resolves the access token via `tokenService(conn.provider_id)` — asserted with per-provider spies.
- [ ] The existing connector-sync tests (single-flight, revoked-skip, cursor-advance, resolveIngest) stay green — asserted (the loop is unchanged).
- [ ] `OAuthTokenService.resolveAccessToken` signature is unchanged (grep proof) — asserted.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test connector-sync` reports 0 failing tests.

## Phase 2: the MS Graph client (raw-fetch)

### T2.1 — `Microsoft365Client` — listDrives / delta / downloadContent + typed errors

#### Objective
A thin raw-fetch port over MS Graph with typed errors + throttling.

#### Why this step (action + reasoning)
1. **What:** add `microsoft365-client.ts` — `createMicrosoft365Client(accessToken)` returning `{ listDrives(): Promise<DriveDescriptor[]>, delta(driveId, deltaLink?): Promise<{items: GraphDriveItem[], deltaLink?: string, resync?: boolean}>, downloadContent(driveId, itemId): Promise<Buffer> }`. `listDrives` = `GET /me/drive` + `GET /sites?search=*` → `GET /sites/{id}/drives`. `delta` follows `@odata.nextLink` internally, returns the final `@odata.deltaLink`; a `410` sets `resync:true`. Typed `Microsoft365ApiError{status, retryAfter}` for 429/503/401/403.
2. **Why now:** the connector (T3.1) sits on this port; hermetic-testable with a fake.

#### Files to edit
```
packages/api/src/server/connectors/microsoft365-client.ts (NEW)
packages/api/src/server/connectors/microsoft365-client.test.ts (NEW)
```

#### Deep file dependency analysis
Uses global `fetch`. Emits typed errors the connector maps. No store/DB access (pure HTTP port). Mirrors `google-drive-client.ts` (guarded wrapper) + `notion-client.ts` (raw fetch + typed error).

#### TDD
RED: `test_client_delta_follows_nextlink_and_returns_deltalink` — fake fetch: page1 `{value:[...], @odata.nextLink}` → page2 `{value:[...], @odata.deltaLink}`; `delta(driveId)` returns the concatenated items + the final deltaLink.
RED: `test_client_delta_410_signals_resync` — fake fetch 410 → `{resync:true}`.
RED: `test_client_maps_429_to_typed_error_with_retry_after` — fake fetch 429 `Retry-After: 3` → throws `Microsoft365ApiError` with `status===429, retryAfter===3`.
RED (EC-4): `test_retry_after_httpdate_falls_back_to_default` — 429 `Retry-After: Wed, 21 Oct 2026 07:28:00 GMT` (HTTP-date, not seconds) → `retryAfter` is a numeric default (not `NaN`).
RED: `test_client_listDrives_enumerates_me_drive_plus_site_drives` — fake fetch `/me/drive` + `/sites` + `/sites/{id}/drives` → the union of drive ids.
GREEN: implement the raw-fetch client.
VERIFY: `pnpm --filter @usetheo/rag-api test microsoft365-client`

#### Concurrency tests
(none — single-threaded). Stateless HTTP port; each method is an independent request sequence.

#### Acceptance Criteria
- [ ] `delta` follows `@odata.nextLink` to completion and returns the final `@odata.deltaLink` as the cursor — asserted with a paged fake.
- [ ] `delta` on a `410` returns `resync:true` (drop the stale token) — asserted (negative case).
- [ ] `429`/`503` → `Microsoft365ApiError` carrying `status` + `retryAfter` (from `Retry-After`) — asserted (typed-error negative case).
- [ ] `listDrives` returns `/me/drive` + each connected site's `/drives` — asserted.
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0 with 0 errors.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test microsoft365-client` reports 0 failing tests.

## Phase 3: the connector adapter

### T3.1 — `Microsoft365Connector` — multi-drive discover + fetch→fileToText

#### Objective
Implement the `Connector` port over the client: incremental multi-drive delta + content extraction.

#### Why this step (action + reasoning)
1. **What:** add `microsoft365-connector.ts` — `discover(cursor?)`: parse the `{driveId: deltaLink}` JSON cursor (empty OR **unparseable** → first-sync full re-enumeration, EC-3), for each drive from `listDrives()` run `client.delta(driveId, savedDeltaLink)` (honor `Retry-After` bounded retry; on `resync` drop the drive's deltaLink), emit a `SourceRef{ externalId:"{driveId}:{itemId}", name, mimeType, modifiedTime, removed }` **ONLY for items with a `file` facet AND a `file.mimeType` ∈ SUPPORTED_MIMES** — folders (no `file` facet) and unsupported types are skipped (EC-2); a `deleted`-facet item → `removed:true` regardless. Return `nextCursor` = the updated JSON map (empty delta / zero drives still returns a valid cursor, EC-5). `fetch(ref)`: split the composite id on the **FIRST** colon (`indexOf(':')` — the itemId may contain colons, EC-1), `client.downloadContent` → `fileToText(buf, ref.mimeType, ref.name)` → `{text, mimeType}`. A 403 on one drive is skipped (logged), others continue.
2. **Why now:** this is the M14 core; hermetic-testable with the fake client.

#### Files to edit
```
packages/api/src/server/connectors/microsoft365-connector.ts (NEW)
packages/api/src/server/connectors/microsoft365-connector.test.ts (NEW)
```

#### Deep file dependency analysis
Implements `Connector` (`@usetheo/rag/connectors`). Imports `fileToText` (`../ingest/file-to-text.js`) — same layer, importable. Consumes the `Microsoft365Client` port (T2.1). The composite externalId is the contract with `fetch` + `resolveIngest`'s `external_id`.

#### TDD
RED: `test_first_sync_enumerates_all_drives_full_delta` — empty cursor; fake client returns 2 drives, each a delta with items; discover emits composite-id SourceRefs from both + a JSON cursor `{d1:link1, d2:link2}`.
RED: `test_incremental_sync_uses_saved_deltalink_per_drive` — cursor `{d1:link1}`; discover calls `delta(d1, link1)` (not full); returns only deltas.
RED: `test_deleted_facet_maps_to_removed_sourceref` — a delta item with `deleted` → `SourceRef{removed:true}` (name/mime empty).
RED: `test_resync_drops_drive_deltalink` — client returns `resync:true` for d1 → next cursor omits d1's stale link (re-enumerate next run).
RED: `test_fetch_splits_composite_id_downloads_and_extracts_text` — `fetch({externalId:'d1:i1', mimeType: docx})` → `downloadContent(d1,i1)` → `fileToText` → text.
RED: `test_unsupported_mime_is_skipped_in_discover` — a `.zip` item (MIME ∉ SUPPORTED_MIMES) is not emitted.
RED (EC-2): `test_folder_item_is_skipped_in_discover` — an item with a `folder` facet and no `file.mimeType` is NOT emitted (no spurious source, no undefined-mime fetch).
RED (EC-1): `test_fetch_splits_composite_id_on_first_colon` — `externalId:'d1:item:with:colons'` → `downloadContent('d1', 'item:with:colons')` (first-colon split, itemId keeps its colons).
RED (EC-3): `test_discover_treats_unparseable_cursor_as_first_sync` — cursor `"not-json"` → no throw; full re-enumeration; returns a fresh JSON cursor.
RED (EC-5): `test_discover_empty_drives_and_empty_delta` — `listDrives()` returns `[]` → zero sources + cursor `{}`; a drive with empty `value` → its deltaLink still recorded, no crash.
RED: `test_throttle_retry_then_typed_error` — client 429 twice then success → discover completes (bounded retry honoring Retry-After); persistent 429 → propagates `Microsoft365ApiError`.
GREEN: implement the connector.
REFACTOR: extract the cursor-map codec (parse/serialize) if used in >1 place.
VERIFY: `pnpm --filter @usetheo/rag-api test microsoft365-connector`

#### Concurrency tests
(none — single-threaded). The connector is a pure transform over the client; the multi-drive loop is sequential (bounds memory + throttle budget). The concurrent-sync single-flight proof is at the sync layer (T5.1).

#### Acceptance Criteria
- [ ] First sync (empty cursor) enumerates all drives with a full delta and returns a `{driveId: deltaLink}` JSON cursor; incremental sync uses the saved per-drive deltaLink — asserted.
- [ ] A `deleted` facet → `SourceRef{removed:true}`; a `410` resync drops that drive's deltaLink — asserted (negative cases).
- [ ] `fetch` splits the composite id on the FIRST colon (itemId may contain colons, EC-1), downloads, and extracts text via `fileToText` — asserted; a folder (no `file` facet, EC-2) and an unsupported MIME are skipped in discover — asserted; an unparseable cursor re-enumerates (EC-3), zero-drives/empty-delta returns a valid cursor (EC-5) — asserted.
- [ ] A bounded retry honors `Retry-After` then a persistent throttle propagates a typed `Microsoft365ApiError` — asserted.
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0 with 0 errors.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test microsoft365-connector` reports 0 failing tests.

## Phase 4: wiring — connect route + factory branch + composition root

### T4.1 — `POST /v1/connectors/microsoft-365/connect` (refresh_token axis)

#### Objective
A connect route that stores an encrypted Microsoft refresh_token, workspace-scoped, fail-closed.

#### Why this step (action + reasoning)
1. **What:** add the route to `connectors.ts` — near-copy of `/google-drive/connect`: `{collection_id, refresh_token}`, vault-fail-closed 503, collection-ownership check, store `OAuthCredential{accessToken:'', refreshToken, expiresAt:0}` (first sync refreshes), `provider_id:'microsoft-365'`, never echo the token.
2. **Why now:** the API surface to create a Microsoft connection.

#### Files to edit
```
packages/api/src/server/handlers/connectors.ts — add the microsoft-365 connect route
packages/api/tests/contract/connectors.contract.test.ts — microsoft-365 connect stores encrypted + never echoes; rag:write gated; collection-ownership
```

#### Deep file dependency analysis
Reuses `ConnectBody` (`refresh_token`), `presentConnection`, the vault + collection-ownership guards — same as Google. `provider_id:'microsoft-365'` matches the connectorFactory + tokenServiceFor keys.

#### TDD
RED: `test_ms_connect_stores_encrypted_never_echoes_token` — POST with a refresh_token → 201, response has no token; stored credential ciphertext ≠ plaintext.
RED: `test_ms_connect_requires_rag_write` — a read key → 403.
RED: `test_ms_connect_rejects_foreign_collection` — a collection not in the caller's workspace → 404.
RED: `test_ms_connect_fail_closed_without_vault` — no vault → 503.
GREEN: add the route.
VERIFY: `pnpm --filter @usetheo/rag-api test connectors.contract`

#### Concurrency tests
(none — single-threaded). Stateless request handler; no shared mutable state.

#### Acceptance Criteria
- [ ] `POST /v1/connectors/microsoft-365/connect` with `{collection_id, refresh_token}` → 201, response never echoes the token, stored ciphertext ≠ plaintext — asserted.
- [ ] `rag:write` gated (read key → 403); foreign collection → 404; no vault → 503 — asserted (negative cases).
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0 with 0 errors.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test connectors.contract` reports 0 failing tests.

### T4.2 — connectorFactory branch + per-provider tokenService + env-gated worker wiring

#### Objective
Wire the Microsoft connector + token service into the worker composition root.

#### Why this step (action + reasoning)
1. **What:** in `worker.ts`: add the `microsoft-365` branch to `connectorFactory`; construct a `tokenServiceFor(providerId)` map `{ 'google-drive': gTokenService, 'microsoft-365': mTokenService, else: gTokenService(never-refresh path for notion) }`; wire the MS token refresher when `MICROSOFT_OAUTH_CLIENT_ID` + `_SECRET` are present (mirror the Google env gate); pass `tokenServiceFor` into `syncConnection` deps.
2. **Why now:** the composition root is where provider→adapter + provider→tokenService are bound.

#### Files to edit
```
packages/api/src/worker.ts — connectorFactory branch + tokenServiceFor map + MS refresher env-gate
packages/api/src/worker-boot.test.ts — wiring assertion (microsoft-365 branch present when env set)
```

#### Deep file dependency analysis
`worker.ts:667` connectorFactory + `:644` tokenService construction + `:673` syncConnection deps. The MS refresher import is added to the dynamic-import batch. Notion (no refresh) uses any token service (never refreshes) — routed to the google one for simplicity.

#### TDD
RED: `test_worker_wires_microsoft_connector_when_env_present` — with `MICROSOFT_OAUTH_CLIENT_ID`/`_SECRET` set, the connectorFactory resolves `microsoft-365` → a Microsoft365Connector (not the Google fallback).
GREEN: add the branch + the tokenServiceFor map + the env gate.
VERIFY: `pnpm --filter @usetheo/rag-api test worker-boot`

#### Concurrency tests
(none — single-threaded). Boot-time wiring; no runtime shared state introduced.

#### Acceptance Criteria
- [ ] `connectorFactory('microsoft-365', token)` returns a `Microsoft365Connector`; `tokenServiceFor('microsoft-365')` returns a service backed by the Entra refresher — asserted.
- [ ] The wiring is env-gated (`MICROSOFT_OAUTH_CLIENT_ID` + `_SECRET`); absent → the branch is not wired (graceful) — asserted.
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0 with 0 errors; `CHANGELOG.md [Unreleased] § Added` contains a `(#M14)` entry — asserted.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test worker-boot` reports 0 failing tests.

## Phase 5: integration validation + evidence (real Postgres)

### T5.1 — real-PG sync (delta → resolveIngest by external_id) + cross-tenant isolation

#### Objective
Prove the whole path against real Postgres: a Microsoft connection syncs a Graph driveItem by external_id (version bump on change), workspace-isolated.

#### Why this step (action + reasoning)
1. **What:** add a real-PG integration test: seed a `microsoft-365` connection; run `syncConnection` with a fake `Microsoft365Client` (returns a delta with one docx item + `downloadContent`) + the real connections/documents repos; assert the document is ingested by `external_id="{driveId}:{itemId}"`, a second unchanged sync is a no-op, a changed sync version-bumps, a `deleted` item deletes the doc, and the cursor advances only on success. Add a cross-tenant isolation test (copy `connector-isolation-pg`): tenant B cannot resolve a Microsoft connection owned by `default`.
2. **Why now:** the mandate requires 100%-functional evidence against real PG — the framework wiring + the M11 re-ingest through the Microsoft path.

#### Files to edit
```
packages/api/src/server/connectors/connector-sync.test.ts — a microsoft-365 sync case (fake MS client, in-memory repos) mirroring the notion parity case
packages/api/tests/integration/microsoft365-connector-isolation-pg.integration.test.ts (NEW) — real-PG cross-tenant isolation
```

#### TDD
RED (pre-wiring): a microsoft-365 connection has no factory branch → sync cannot build the connector.
GREEN: after Phases 1-4, the sync ingests the docx by external_id (created), re-sync unchanged = no-op, changed = version bump, deleted = delete, cursor advances on success; real-PG: tenant B `get` of tenant A's Microsoft connection → undefined.
VERIFY: `pnpm --filter @usetheo/rag-api test connector-sync` + `pnpm --filter @usetheo/rag-api test:integration microsoft365-connector-isolation`

#### Concurrency tests
The single-flight `claimForSync` **concurrent test** (two sync jobs on one Microsoft connection → one claims, one skips) is exercised by the existing connector-sync suite across the new provider — regression guard.

#### Acceptance Criteria
- [ ] Real path: a Microsoft `discover`→`fetch`→`resolveIngest` ingests a driveItem by `external_id="{driveId}:{itemId}"`; unchanged re-sync = no-op; changed = version bump; `deleted` = document delete; cursor advances only on success — asserted (in-memory repos + fake client).
- [ ] Real-PG: a `microsoft-365` connection owned by `default` is not resolvable by tenant B (`get('ws_b', id)` → undefined); stored credentials ciphertext contains no plaintext token — asserted.
- [ ] Full suite green (incl. the existing connector tests) — asserted.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test:integration` reports 0 failing tests against real pgvector.

## Coverage Matrix

| Goal / DoD requirement | Task(s) |
|---|---|
| `Microsoft365Connector` adapter (discover multi-drive delta / fetch download+extract) | T3.1 |
| `microsoft365` descriptor + Entra token exchange reusing `TokenRefresher` | T1.1 |
| Reuse proof (vault/table/sync/cursor/resolveIngest/OAuthTokenService unchanged; only adapter+descriptor+client+refresher+connect-route+factory-branch+tokenServiceFor) | T1.2, T4.1, T4.2, ADR-3 |
| Incremental (delta cursor) + workspace isolation + failure scenarios (revoked/429/removed/410/403/oversized) | T2.1, T3.1, T5.1 |
| Real-PG cross-tenant isolation + sync-by-external_id proof | T5.1 |
| zero new runtime deps | ADR-1, deps-audit |
| per-verb `rag:write` + fail-closed vault + never-log-secrets + CHANGELOG | T4.1, T4.2 |

## Global DoD

- [ ] `pnpm -r test` reports 0 failing tests (unit+contract across core + api).
- [ ] `pnpm --filter @usetheo/rag-api test:integration` reports 0 failing tests against real pgvector (incl. the Microsoft isolation test).
- [ ] `pnpm -r typecheck` exits 0 with 0 errors; `pnpm -r lint` exits 0 with 0 errors.
- [ ] `/code-quality` verdict ∈ {PASS, PASS_WITH_CAVEATS}.
- [ ] `git diff` of `package.json` shows 0 new runtime dependencies (ADR-1) — asserted.
- [ ] `CHANGELOG.md [Unreleased] § Added` references M14.
- [ ] `/review` = READY_TO_MERGE.

## Final Phase: Integration Validation

The plan is complete only when the full chain passes: unit+contract green across both packages, real-PG integration green (Microsoft sync-by-external_id + cross-tenant isolation), typecheck/lint clean, `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}, and a 3-agent `/review` returns READY_TO_MERGE with the real-PG evidence + the reuse-diff (only adapter/descriptor/client/refresher/connect-route/factory-branch/tokenServiceFor changed).
