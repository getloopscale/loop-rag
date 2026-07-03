# Blueprint: Second OAuth Connector (Notion) — prove the M12 Connector framework generalizes

**Discover-confidence verdict:** SHIPPABLE (weighted_avg 98.8, no hard caps — 2026-07-03)
**Source plan:** `.claude/knowledge-base/discoveries/plans/notion-connector-plan.md`
**Edge-case review:** `.claude/knowledge-base/reviews/notion-connector-edge-cases-2026-07-03.md`

## Context

M13 adds **Notion** as the second OAuth connector to prove the M12 `Connector` DIP port generalizes. The reference repos cover Notion (no new clones). This blueprint locks the Notion specifics that differ from Google Drive — no token refresh, a `last_edited_time` watermark instead of a `changes` API, a search→blocks→text content shape — and the explicit reuse-vs-new-code map that IS the framework-generalization proof.

## Objective

Lock: (1) Notion has no OAuth refresh → the M12 `OAuthTokenService` reuses unchanged (far-future `expiresAt`); (2) the Notion content shape (search → blocks/children → rich_text flatten, `notion-version` header); (3) the incremental watermark cursor fits the `Connector` port unchanged; (4) the ONE core generalization (provider-dispatched factory) + the reuse map. Each cited.

## Coverage Corner 1 — Integration Tests

### How to test the Notion block→text reader deterministically (Q1)

`references/llama-index/llama-index-integrations/readers/llama-index-readers-notion/tests/test_readers_notion.py` — the reader test mocks the Notion HTTP layer and feeds fixture block JSON, asserting the flattened plain text. The reader itself (`.../notion/base.py:57-101` `_read_block`) is a pure function over the HTTP response, so a test injects a fake HTTP client returning fixture blocks (paragraph/heading rich_text) and asserts the concatenated `text.content`. **theo-rag test seam:** the NotionConnector holds a `NotionClient` port (mirroring M12's `DriveClient`); the hermetic test injects a fake `NotionClient` returning fixture search results + block children and asserts the extracted text + the `external_id` (Notion page id) → resolveIngest mapping. No live Notion.

## Coverage Corner 2 — Dependencies

### `@notionhq/client` vs raw REST — Rule 9 verdict (Q2)

`references/llama-index/.../notion/base.py:12,14` calls the Notion REST endpoints directly (`https://api.notion.com/v1/blocks/{id}/children`, `/v1/search`); `references/composio/ts/packages/cli/test/__fixtures__/notion-append-text-blocks.json` is raw request/response JSON (no SDK). **Rule-9 verdict:** use **raw REST via `fetch`** (the exact M12 pattern — the Drive adapter wraps `googleapis`, but Notion's API is a thin REST surface: `POST /v1/search`, `GET /v1/blocks/{id}/children`, `POST /v1/oauth/token`, all with a `notion-version: 2022-06-28` header + Bearer auth). Adding `@notionhq/client` (a full SDK) for 3 endpoints is heavier than a `fetch` wrapper (KISS + the wire format is stable). **Zero new runtime dependencies** — `fetch` is a platform primitive (rung 3). Contrast M12: googleapis was warranted (Drive's export/changes surface is broad + paginated); Notion's read surface is 3 calls.

## Coverage Corner 3 — Tools

### The Notion provider descriptor + no-refresh confirmation (Q3)

`references/nango/packages/providers/providers.yaml:13872` — the `notion:` block: `auth_mode: OAUTH2`, `authorization_url: https://api.notion.com/v1/oauth/authorize`, `token_url: https://api.notion.com/v1/oauth/token`, `authorization_method: header` (Bearer, not body), `proxy.headers.'notion-version': '2022-06-28'` (required on every request), `proxy.paginate.cursor_path_in_response: next_cursor` + `cursor_name_in_request: start_cursor` + `limit_name_in_request: page_size`. **CRITICAL (Q4 keystone):** the `notion:` provider has **NO `refresh_params`** — Notion access tokens are long-lived (contrast the separate `notion-mcp:` provider which DOES define `refresh_params`). theo-rag's Notion descriptor mirrors this: header auth, `notion-version` header, cursor pagination, no refresh.

## Coverage Corner 4 — Techniques

### (Q4) No-refresh token → the M12 OAuthTokenService reuses UNCHANGED

Notion issues a long-lived access token (no refresh — Q3, `providers.yaml:13872` has no `refresh_params`). The M12 `OAuthTokenService.resolveAccessToken` (`packages/api/src/server/connectors/oauth-token-service.ts`) refreshes ONLY when `expiresAt - now < 5min`; otherwise it returns the cached token. **The reuse:** store the Notion credential with a far-future `expiresAt` (e.g. `Number.MAX_SAFE_INTEGER` or a fixed far date) so `resolveAccessToken` ALWAYS returns it cached and the `TokenRefresher` is NEVER called. **Zero change** to the OAuth service — the M12 abstraction already tolerates a no-refresh provider by construction. This is the strongest single piece of the framework-generalization proof.

### (Q5) Search → blocks → text extraction

`references/llama-index/.../notion/base.py:14` `SEARCH_URL = /v1/search` — `search()` (`:167-191`) POSTs `{query, start_cursor}` returning page ids (cursor-paginated, `:176-190`). `:12` `BLOCK_CHILD_URL_TMPL = /v1/blocks/{id}/children` — `_read_block()` (`:57-101`) GETs a page's block children, iterates `result[result_type]` (`:73`), and for each block with `rich_text` (`:76-77`) extracts `rich_text["text"]["content"]` (`:80`), recursing into `has_children` blocks (`:86-99`) with cursor pagination (`:95-99`). `read_page()` (`:132`) delegates to `_read_block`. **theo-rag NotionConnector:** `discover` → `POST /v1/search` (sorted by `last_edited_time`) → page refs; `fetch(ref)` → recursively read blocks/children → flatten `rich_text[].text.content` to plain text (text-only for v1 — EC-2 skips image/file blocks with a logged reason).

### (Q6 — KEYSTONE) Incremental watermark + the ONE core generalization + reuse map

Notion has **no `changes` API** (unlike Drive's `changes.list`). Search is cursor-paginated only (`base.py:176-190`, `nango:13899-13900`) with an OPTIONAL `sort: {timestamp: last_edited_time, direction}` that ORDERS but does not FILTER. **Incremental design:** the connection cursor is a `last_edited_time` **watermark**; `discover(cursor)` searches sorted by `last_edited_time` descending, emits pages with `last_edited_time > watermark`, and returns `nextCursor = newest last_edited_time seen` (minus a small epsilon overlap so an edit mid-run is caught next time — EC-1; M11 re-ingest makes a re-scanned unchanged page a no-op, so overlap is cheap). This fits the `Connector.discover(cursor?)→{sources, nextCursor}` port **unchanged** — the cursor is opaque to the sync (a page token for Drive, a timestamp for Notion).

**The reuse-vs-new-code map (the framework-generalization proof):**

| M12 module | M13 status |
|---|---|
| `credential-vault.ts` (AES-256-GCM) | REUSED unchanged (encrypts the Notion token) |
| `connections` table + migration | REUSED unchanged (provider_id already distinguishes) |
| `oauth-token-service.ts` (refresh-before-expiry) | REUSED unchanged (far-future expiresAt → never refreshes — Q4) |
| `resolve-ingest.ts` (M11 precedence) | REUSED unchanged (external_id = Notion page id → no-op/bump) |
| `connector-sync.ts` (discover→ingest→cursor) | REUSED, with ONE generalization ↓ |
| `connector.ts` domain port (`Connector`) | REUSED unchanged (NotionConnector implements it) |
| **NEW:** `notion-connector.ts` (search→blocks→text + watermark) | new adapter |
| **NEW:** `notion-client.ts` (raw REST, notion-version header) | new client (DriveClient analogue) |
| **NEW:** Notion descriptor + Notion OAuth token exchange | new |
| **GENERALIZED (the one core edit):** `driveClientFactory: (at)=>DriveClient` → `connectorFactory: (providerId, at)=>Connector` | the sync picks the connector by `conn.provider_id`; Google + Notion both dispatch through it |

The ONLY core edit is the sync's factory becoming provider-dispatched — the correct abstraction refinement, not a leak (the vault / resolveIngest / cursor / OAuth service are untouched). This IS the proof the `Connector` port generalizes.

## Cross-cutting Comparison

| Dimension | Google Drive (M12) | Notion (M13) | Shared port |
|---|---|---|---|
| OAuth token | refresh_token + short-lived access | long-lived access, NO refresh | `OAuthCredential` (Notion: far-future expiresAt) |
| Refresh | google-auth-library | none (never called) | `OAuthTokenService` unchanged |
| Content API | files.list/export | search → blocks/children | `Connector.fetch` |
| Incremental cursor | `changes` startPageToken | `last_edited_time` watermark | `discover(cursor)→{sources,nextCursor}` unchanged |
| Client | googleapis (broad) | raw REST fetch (3 calls) | `DriveClient` / `NotionClient` ports |
| Ingest | external_id=fileId → resolveIngest | external_id=pageId → resolveIngest | `resolveIngest` unchanged |

## ADRs

### D1 — Notion token stored with a far-future expiry → OAuthTokenService reused unchanged

**Decision:** the Notion connect stores `{accessToken: <notion token>, refreshToken: '', expiresAt: <far future>}`; `resolveAccessToken` always returns it cached (never refreshes). No change to the M12 OAuth service.
**Rationale:** Notion has no refresh (Q3/Q4, `providers.yaml:13872` no refresh_params); the M12 service's refresh-before-expiry gate tolerates a no-refresh provider by construction.
**Alternatives considered:** a `NoOpTokenRefresher` injected for Notion (rejected — unnecessary; the far-future expiry already avoids the refresher); adding a `providerSupportsRefresh` flag (rejected — YAGNI, the expiry encodes it).

### D2 — Notion adapter uses raw REST (fetch), no SDK

**Decision:** a `NotionClient` (raw `fetch`, `notion-version: 2022-06-28` header, Bearer auth) behind a port; the NotionConnector implements search→blocks→text over it.
**Rationale:** the Notion read surface is 3 endpoints (Q2); `@notionhq/client` is heavier than a fetch wrapper (KISS, rung 3 — fetch is a platform primitive). Zero new deps.
**Alternatives considered:** `@notionhq/client` (rejected — a full SDK for 3 calls; more transitive deps); reuse googleapis-style (rejected — Notion isn't a Google API).

### D3 — Incremental = last_edited_time watermark cursor with window overlap; the sync factory generalizes

**Decision:** the cursor is a `last_edited_time` watermark; `discover` searches sorted desc, emits pages newer than the watermark (with a small overlap to catch mid-run edits — EC-1), nextCursor = newest last_edited_time. The sync's `driveClientFactory` becomes `connectorFactory(providerId, accessToken) → Connector`, dispatching Google vs Notion.
**Rationale:** Notion has no `changes` API (Q6); the watermark fits the `Connector.discover(cursor)` port unchanged; the provider-dispatched factory is the one correct generalization (D2 keystone), the vault/resolveIngest/cursor semantics stay unchanged.
**Alternatives considered:** full re-scan every sync ignoring the cursor (rejected — wasteful API calls, though correct via M11 no-op); a separate NotionSync service (rejected — defeats the reuse proof; the whole point is one sync worker).

## Recommendations for the project

1. NEW `notion-client.ts` (raw REST: `POST /v1/search`, `GET /v1/blocks/{id}/children`, `POST /v1/oauth/token`; `notion-version` header; typed `NotionApiError` on 429/5xx) — D2.
2. NEW `notion-connector.ts` implementing `Connector` — `discover` (search sorted by last_edited_time, watermark cursor) + `fetch` (recursive blocks → rich_text flatten, text-only) — D3/Q5.
3. NEW Notion descriptor + the Notion OAuth token exchange (authorize/token, header auth) + a Notion connect path (stores the long-lived token with far-future expiry) — D1.
4. GENERALIZE `connector-sync.ts`: `driveClientFactory` → `connectorFactory(providerId, accessToken) → Connector`; the worker dispatches Google vs Notion — the ONE core edit (D3).
5. REUSE unchanged: vault, connections table, resolveIngest, OAuthTokenService, cursor semantics — the framework-generalization proof (a diff review confirms no edits to those).
6. Tests: hermetic NotionConnector (fake NotionClient → fixture blocks → asserted text + external_id=pageId); no-refresh reuse (Notion token never refreshes); watermark incremental (newer pages only); cross-tenant isolation (real PG); a diff-review test/assertion that the vault/resolveIngest are unchanged.

## Blocked questions (if any)

None — all 6 research questions answered with verified citations.

## Halt-loop progress (audit trail)

- Q1 done — `llama-index/.../notion/tests/test_readers_notion.py` + `base.py:57-101`.
- Q2 done — `llama-index/.../notion/base.py:12,14` (raw REST) + composio fixtures (raw JSON).
- Q3 done — `nango/.../providers.yaml:13872` (notion block; header auth; notion-version; cursor; NO refresh_params).
- Q4 done — `nango:13872` (no refresh) mapped to M12 `oauth-token-service.ts` (refresh-before-expiry gate).
- Q5 done — `llama-index/.../notion/base.py:12,14,57-101,76-80,132`.
- Q6 done — `base.py:167-191` (search no timestamp filter) + `nango:13899-13900` (cursor) + M12 `connector-sync.ts` factory; reuse map produced.

## Related

- Plan: `.claude/knowledge-base/plans/notion-connector-plan.md` (to be produced by `/to-plan` for M13)
- M12 framework: `.claude/knowledge-base/plans/connector-foundation-plan.md` + `packages/api/src/server/connectors/*`
- Rules: `.claude/rules/architecture.md` (DIP), `.claude/rules/parsimony-ladder.md` (reuse framework + raw fetch), `.claude/rules/error-handling.md`, `.claude/rules/testing.md`
