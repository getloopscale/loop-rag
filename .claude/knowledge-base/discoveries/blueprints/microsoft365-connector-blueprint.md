---
slug: microsoft365-connector
milestone: M14
created_at: 2026-07-04
---

# Blueprint: Microsoft 365 connector (SharePoint + OneDrive via MS Graph) — M14

Terminal artifact of the DISCOVER cycle for M14. Grounds the plan. Two evidence sources: (1) the in-repo connector framework (Explore map, file:line), (2) authoritative MS Graph / Entra docs (learn.microsoft.com, fetched 2026-07-04).

## § 1 — What M14 reuses UNCHANGED (the M12/M13-proven framework)

M14 is a **drop-in third provider** (after M12 Google Drive, M13 Notion). Reused verbatim:

| Piece | File | Reuse |
|---|---|---|
| Domain `Connector` port (`discover`/`fetch`) | `packages/core/src/domain/connectors/connector.ts:46` | implement |
| `SourceRef` (externalId/name/mimeType/modifiedTime/removed), `SourceContent`, `DiscoverResult{sources:AsyncIterable, nextCursor}` | same, :17-39 | consume |
| `ProviderDescriptor` (authorizationUrl/tokenUrl/authorizeParams/defaultScopes/apiBaseUrl) | same, :62 | add a descriptor |
| `TokenRefresher` port | `connectors/oauth-token-service.ts:39` | implement (refresh_token axis, like Google) |
| `OAuthTokenService` (5-min-margin refresh, rotate persist, fail-closed) | same, :67 | unchanged |
| `CredentialVault` (AES-256-GCM, workspace-scoped, fail-closed 503) | `connectors/credential-vault.ts` | unchanged |
| `connections` table (workspace_id, collection_id, provider_id, status, encrypted creds, **cursor**) | `migrations/0016_connections.sql` | unchanged (cursor holds our delta state) |
| `ConnectionsRepository` (claimForSync CAS, updateCursor, updateCredential, updateStatus) | `store/connections-store.ts` | unchanged |
| `syncConnection` (claim→resolve token→discover→per-source fetch+resolveIngest→advance cursor on success only) | `connectors/connector-sync.ts:68` | unchanged |
| connect + sync routes | `handlers/connectors.ts:61` | add a `/microsoft-365/connect` route (Google-shaped) |
| `connectorFactory` branch | `worker.ts:667` | add one branch |
| M8 text extraction `fileToText(buf, mime, filename)` (docx/pptx/xlsx/pdf/csv/txt/md/html/png/jpeg) | `ingest/file-to-text.ts:57` | call from `fetch` |
| `resolveIngest` (external_id re-ingest: unchanged=no-op, changed=version bump) | M11 | unchanged |
| cross-tenant isolation test pattern | `tests/integration/connector-isolation-pg.integration.test.ts` | copy |

**Google Drive is the closest template** (OAuth2-refresh axis, delta cursor). **Notion proved** raw-`fetch` (no SDK) + minimal per-connector surface.

## § 2 — MS Graph mechanics (authoritative, evidence-backed)

### Drive discovery (M14 risk #1) — `scan-guidance` doc
- **OneDrive personal:** each user has ONE drive → `GET /me/drive`.
- **SharePoint:** `GET /sites` → site collections; each site has N document libraries, each a **drive** → `GET /sites/{siteId}/drives` (or `GET /sites/root/drives`).
- **Consequence for M14:** a single connection spans **multiple drives** (unlike Google's single user drive). The connector enumerates the connected drives and runs delta **per drive**.

### Delta query (incremental) — `driveItem: delta` doc
- `GET /drives/{driveId}/root/delta` (first call, no token) → pages via `@odata.nextLink` until the final page returns `@odata.deltaLink`.
- Next incremental sync: GET the saved `@odata.deltaLink` → only changes; final page returns a NEW `@odata.deltaLink`.
- **Deleted items:** carry a `deleted` facet (`"deleted": {}`) → map to `SourceRef.removed=true`.
- **Track by `id`** (not path — renames don't re-emit descendants; item may appear >1×, use last).
- `HTTP 410 Gone` (`resyncChangesApplyDifferences`) → token too old → re-enumerate from scratch (drop the deltaLink for that drive).
- `?token=latest` → empty page + current deltaLink (skip-to-now; not used for M14 — we want the full first crawl).

### Content download — `driveItem` `/content`
- `GET /drives/{driveId}/items/{itemId}/content` → binary. Feed to `fileToText(buf, driveItem.file.mimeType, driveItem.name)`.
- `driveItem.size` → cap fetch; `driveItem.file.mimeType` → skip non-`SUPPORTED_MIMES` gracefully (no throw).

### Entra OAuth token refresh (refresh_token axis) — `v2-oauth2-auth-code-flow` doc
- **Token endpoint:** `POST https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token` (`tenant=common` multi-tenant). **Authorize:** `.../oauth2/v2.0/authorize`.
- **Refresh body** (`application/x-www-form-urlencoded`): `grant_type=refresh_token`, `client_id`, `client_secret` (web app), `scope` (space-separated, subset), `refresh_token`.
- **Success JSON:** `{ access_token, token_type:"Bearer", expires_in (SECONDS), scope, refresh_token (NEW — Microsoft ROTATES; discard old), id_token }`. `refresh_token` present only when **`offline_access`** scope was requested.
- **Error JSON:** `{ error, error_description, error_codes }` — `invalid_grant` = refresh_token invalid/expired/revoked → fail-closed (`OAuthRevokedError('revoked')`).
- Scopes: **`offline_access`** (issues refresh_token) + **`Files.Read.All`** + **`Sites.Read.All`**.

## § 3 — ADRs (design decisions grounded above)

### ADR-1 — Raw `fetch`, NO Microsoft SDK (parsimony Rule 9 / YAGNI)
MS Graph is plain REST + Entra token is plain OAuth2 form-POST; both are covered by Node's built-in `fetch`. The **Notion connector already proves raw-fetch** in this framework. Adding `@microsoft/microsoft-graph-client` (a large Kiota-generated SDK) or `@azure/msal-node` is a redundant dependency for the ~4 endpoints M14 calls (delta, /content, /me/drive + /sites/*/drives, token). **Rejected:** the Graph SDK (barroque API, deep transitive tree) and MSAL (we only do the refresh_token grant, ~15 lines of fetch). `/deps-audit` confirms zero new runtime deps. (Rung 2: stdlib fetch does it.)

### ADR-2 — Multi-drive delta encoded in the single connection cursor
MS spans N drives per connection; the `Connector` port has ONE `nextCursor` string. **Decision:** the cursor is a JSON object `{ [driveId]: deltaLink }`; `discover` enumerates the connected drives, runs delta per drive from its saved deltaLink (or full if absent), and the SourceRef's `externalId` is the **composite `"{driveId}:{itemId}"`** so `fetch` can address the item. **Rejected:** one-connection-per-drive (explodes the connection count + reconnect UX; the framework models one connection per collection). **Rejected:** a new per-drive-cursor table (violates "reuse the connections table unchanged"). The JSON-in-cursor is opaque to the framework and keeps the reuse invariant.

### ADR-3 — Drive discovery scope: `/me/drive` + connected sites' drives (documented)
For M14 MVP, `discover` enumerates the caller's OneDrive (`/me/drive`) + the document-library drives of SharePoint sites returned by `GET /sites?search=*` (or a configured site set). Over-fetching all tenant sites is out of scope; the DoD explicitly allows "scope to explicitly connected sites/drives, documented". **Rejected for MVP:** app-permissions tenant-wide crawl (needs admin consent + Sites.FullControl.All; delegated Files.Read.All/Sites.Read.All is the M14 axis).

### ADR-4 — Throttling: honor `Retry-After`, never advance the cursor
On `429`/`503`, read `Retry-After` (seconds), surface a typed `Microsoft365ApiError{status, retryAfter}`; the sync leaves the cursor intact + flips status to `error` (already the `connector-sync` semantics) → the next trigger retries the same delta. **In-connector bounded retry** honoring Retry-After (a small number of attempts) before giving up, so a single transient 429 doesn't fail the whole sync. `410 Gone` → drop that drive's deltaLink → next run re-enumerates.

### ADR-5 — TokenRefresher mirrors Google's, raw-fetch to Entra
`createMicrosoft365TokenRefresher({clientId, clientSecret})` POSTs the refresh grant, returns `{accessToken, expiresAt: Date.now()+expires_in*1000, refreshToken}` (MS rotates → always persist the new one), maps `invalid_grant`→`OAuthRevokedError('revoked')`, other errors→`OAuthRevokedError('error')` (transient). Same shape as `google-token-refresher.ts:18`.

## § 4 — Failure scenarios (DoD)
- Token revoked → `invalid_grant` → `OAuthRevokedError` → connection `revoked`, no cursor advance, no retry loop.
- Graph 429/503 → honor `Retry-After`, bounded retry, else status `error`, cursor intact.
- Removed item (`deleted` facet) → `removed=true` → sync deletes the document (checkExternalId + delete).
- Drive permission lost (403 on a drive) → typed error, skip that drive, continue others (don't fail the whole sync).
- Oversized / non-extractable file → skip gracefully (no throw), `fetch` returns empty or the source is filtered in discover.
- `410 Gone` delta token → re-enumerate that drive from scratch.

## § 5 — Coverage corners
- **Integration tests:** hermetic fake `Microsoft365Client` for unit (delta cursor switch, composite externalId, removed→removed, throttling typed error); real-PG cross-tenant isolation (copy `connector-isolation-pg`); sync integration (resolveIngest external_id, version bump, cursor advance-on-success, single-flight) — copy `connector-sync.test.ts`.
- **Dependencies:** zero new runtime deps (ADR-1); `/deps-audit` gate.
- **Tools:** vitest, real pgvector; env `MICROSOFT_OAUTH_CLIENT_ID` + `_SECRET` + `CONNECTOR_VAULT_KEY` gate the worker wiring (like Google).
- **Techniques:** delta cursor (deltaLink ≈ Google newStartPageToken), composite externalId, raw-fetch client, refresh_token rotation.

## § 6 — Sources
- MS Graph `driveItem: delta` — https://learn.microsoft.com/en-us/graph/api/driveitem-delta?view=graph-rest-1.0
- MS scan-guidance (drive discovery + throttling) — https://learn.microsoft.com/en-us/onedrive/developer/rest-api/concepts/scan-guidance
- Entra v2.0 auth-code + refresh — https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow
- In-repo framework: `packages/api/src/server/connectors/{google-drive-connector,google-drive-client,google-token-refresher,notion-connector,notion-client,connector-sync,oauth-token-service,credential-vault}.ts`; `packages/core/src/domain/connectors/connector.ts`; `worker.ts:667`.
