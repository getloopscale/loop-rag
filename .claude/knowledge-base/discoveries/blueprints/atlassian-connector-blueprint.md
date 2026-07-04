# Blueprint — M18 Atlassian connector (Confluence + Jira)

**Cycle:** DISCOVER (2026-07-04) · 3 parallel deep-research agents (llama-index Confluence reader, nango Atlassian OAuth + Jira, own-codebase reuse seam).
**Goal it feeds:** add a **Confluence** connector + a **Jira** connector under ONE Atlassian OAuth 2.0 (3LO) app, reusing the M12 foundation on the **Google/Microsoft refresh axis** (rotating refresh_token), touching only: descriptor + 2 clients + 2 connectors + 1 token refresher + 2 connect routes + worker wiring. **Zero new runtime deps.**

---

## § 1 — Executive summary

Atlassian Cloud exposes both Confluence (wiki pages) and Jira (issues) behind one OAuth app. The token axis is **rotating refresh_token** — identical discipline to Microsoft 365 (`microsoft365-token-refresher.ts` rotates `data.refresh_token`), so M18 clones that refresher, NOT the Slack/Notion no-refresh path. After the token exchange, Cloud REST is addressed via a per-site **cloudId** (`https://api.atlassian.com/ex/{jira|confluence}/{cloudId}/...`) resolved from `GET /oauth/token/accessible-resources`. Confluence page bodies are requested as server-rendered HTML (`body.export_view`) and flattened with the **existing `fileToText('text/html')`** util (M8/M16 — zero new deps). Jira issue `description`/`comment` bodies are **ADF** (Atlassian Document Format JSON) with no off-the-shelf flattener in any reference — a ~15-line in-house recursive extractor closes that gap.

**Design axis (ADR-1):** two provider_ids `confluence` + `jira` (Option B) — `connections.provider_id` is free text (`packages/api/src/server/store/schema.ts:530`, no enum), so this is a **zero-migration** add that matches the existing dispatch-by-provider_id grain at every seam.

---

## § 2 — Coverage Corner 1 — Integration Tests

How the field tests these connectors, and what our tests must assert.

- **llama-index Confluence reader mocks at the CLIENT boundary, never HTTP** — `@pytest.fixture(autouse=True)` swaps `atlassian.Confluence` for a `MockConfluence` (`.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-confluence/tests/test_readers_confluence.py:15-22`). The canonical page-body fixture is a plain dict `{"id","title","status","body":{"export_view":{"value":"<p>…</p>"}},"_links":{"webui":"/pages/123"}}` (`tests/test_readers_confluence.py:311-317`) — our `ConfluenceClient` port fake mirrors this shape.
- **HTML→text is tested with 30+ parametrized cases** (`tests/test_html_parser.py:10-256`): headings, bold/italic, links, code blocks, tables, nested lists, entities, empty body → `""`. Gap in the reference: **no macro-heavy (`<ac:…>`) fixture** — but we sidestep macros by requesting `export_view` (already flattened server-side), so our test fixtures use ordinary HTML like the reference.
- **Child-page paging tested with side_effect keyed on (page_id,type,start,limit)** (`tests/test_new_features.py:380-483`) — proves offset paging + truncation. Our incremental tests assert the CQL `lastModified >= watermark` cursor advance.
- **Own-codebase precedent:** every connector ships a real-PG cross-tenant isolation test (`packages/api/tests/integration/microsoft365-connector-isolation-pg.integration.test.ts:33-56` — tenant B cannot resolve tenant A's connection; refresh_token encrypted at rest; connect fail-closed 503). M18 mirrors it for at least one Atlassian connection (both provider_ids share the store, so one isolation test per provider_id or a shared one covers the invariant).
- **Our tests must assert (per DoD):** (a) Confluence discover paginates + watermark, fetch `export_view`→text; (b) Jira discover JQL `updated>=watermark` pagination, fetch ADF→text incl. comments; (c) both: token-revoked fails closed, 429 typed+retryable, page/issue-deleted skips one source, permission-lost typed; (d) real-PG isolation; (e) rotating refresh_token persisted (not the no-refresh assertion — the OPPOSITE: `resolved.updated` re-encrypts).

## § 3 — Coverage Corner 2 — Dependencies

**Zero new runtime deps (Rule 9 / ADR-6).** Every capability maps to something already installed or a trivial in-house function:

| Need | Resolution | Evidence |
|---|---|---|
| HTTP to Atlassian Cloud | raw `fetch` (injected `Fetch` port, hermetic) — same as slack/s3/web clients | `packages/api/src/server/connectors/slack-client.ts` (raw-fetch adapter precedent) |
| Confluence HTML → text | **reuse `fileToText(buf,'text/html',name)`** (rehype/unified, already installed) | `packages/api/src/server/ingest/file-to-text.ts:36,57`; web-crawler call `web-crawler-connector.ts:189` |
| Jira ADF → text | **~15-line in-house recursive extractor** (no dep/reference has one) | ADF structure per `nango` research; llama-index naively stringifies (`.../readers/jira/base.py:160`) |
| Rotating refresh_token exchange | **clone `microsoft365-token-refresher.ts`** (93 LoC; already rotates `data.refresh_token`) | `packages/api/src/server/connectors/microsoft365-token-refresher.ts:34,41-47,64-68,86-90` |
| OAuth token service (5-min-margin refresh + rotation persist) | reuse `OAuthTokenService` UNCHANGED | `packages/api/src/server/connectors/oauth-token-service.ts:76-96`; sync rotation-persist `connector-sync.ts:143-159` |

`/deps-audit` on the plan MUST confirm **no** `@atlassian/*`, `jira-client`, `confluence.js`, or `axios` addition.

## § 4 — Coverage Corner 3 — Tools

- **Confluence Cloud REST** (raw-fetch reconstruction of what `atlassian-python-api` hides):
  - List pages: `GET /wiki/rest/api/content?spaceKey={space}&type=page&status=current&expand=body.export_view.value,version&start={n}&limit={n}` — offset paging via `start`/`limit` (`.../confluence/base.py:327-334,474-494`). **Add `expand=version`** to capture `version.when` (the reference discards it — `base.py:607-612`).
  - Incremental (preferred): `GET /wiki/rest/api/content/search?cql={cql}&cursor={c}&limit={n}&expand=body.export_view.value,version` where `cql=lastModified >= "{watermark}" order by lastModified asc` — cursor paging via `_links.next` `cursor=` token (`base.py:496-537`). Page `id` = unique key; `version.when` = watermark.
  - Fetch single: `GET /wiki/rest/api/content/{id}?expand=body.export_view.value`; body at `body.export_view.value` (`base.py:377-380,569`).
- **Jira Cloud REST:**
  - Incremental search: `GET /rest/api/3/search/jql?jql={jql}&fields=summary,description,comment,updated,status,issuetype,project&maxResults={n}&nextPageToken={t}` where `jql=updated >= "{watermark}" ORDER BY updated ASC` — cursor via `nextPageToken` (modern; the legacy `startAt`/`total` is deprecated). Immutable `issue.id` = key, `issue.key` (PROJ-123) for URLs, `fields.updated` = watermark (`.../readers/jira/base.py:97-102,145,160`).
  - Fetch: fields are already in the search response (summary + ADF description + ADF comments) — or `GET /rest/api/3/issue/{key}?fields=…` for a single issue.
- **Atlassian gateway + cloudId:** all Cloud REST goes through `https://api.atlassian.com/ex/{jira|confluence}/{cloudId}/…`. cloudId from `GET https://api.atlassian.com/oauth/token/accessible-resources` → `[0].id` (cloudId), `[0].url` (site base) (`.../nango/packages/server/lib/hooks/connection/providers/jira/post-connection.ts:18-22,49,68-72`; `types.ts:1-7`). **ADR-5: resolve cloudId LAZILY in the client on first call, cache for the connector-instance lifetime** — the connect route stores only `refresh_token` (no access token yet), so cloudId cannot be resolved at connect; the sync's resolved access token drives one accessible-resources call, cached thereafter.

## § 5 — Coverage Corner 4 — Techniques

- **Atlassian OAuth descriptor values** (`.../nango/packages/providers/providers.yaml:1798-1817`, `providers.scopes.yaml`): `authorizationUrl=https://auth.atlassian.com/authorize`, `tokenUrl=https://auth.atlassian.com/oauth/token`, `apiBaseUrl=https://api.atlassian.com`, authorize extras `audience=api.atlassian.com` + `prompt=consent` (load-bearing — without them: unusable token / no refresh_token; `providers.yaml:1807-1810`), scopes `offline_access` + `read:confluence-content.all` + `read:confluence-space.summary` + `read:jira-work` + `read:jira-user` (`providers.scopes.yaml:2404,2415,2420,4924,5000`).
- **Rotating refresh token:** each `grant_type=refresh_token` POST returns a NEW `refresh_token`; the old is invalidated → reusing a spent one = `invalid_grant`. The MS refresher already surfaces `data.refresh_token` for persist (`microsoft365-token-refresher.ts:86-90`) and maps `invalid_grant → OAuthRevokedError` (`:64-68`); the sync's rotation-persist path re-encrypts `resolved.updated` (`connector-sync.ts:143-159`). ADR-2: clone this refresher (endpoint + client_id/secret differ; rotation logic identical).
- **ADF (Atlassian Document Format) → text** (Jira `description` + `comment.body`): a JSON doc tree `{type:'doc',content:[…]}`; leaf `{type:'text',text:'…'}`. Minimal recursive flattener: `text`→`node.text`; `hardBreak`→`\n`; `mention`/`emoji`→`attrs.text`; block nodes (`paragraph|heading|listItem|blockquote|codeBlock`) → children + `\n`; else concat children. **Guard legacy:** if `typeof body==='string'` pass through. No reference has this (llama-index stringifies raw — `.../readers/jira/base.py:160`) — it is the one genuinely new algorithm in M18.
- **Confluence storage-format avoidance:** request `body.export_view` (server-rendered, macros expanded) not `body.storage` (raw XHTML macros) → feed straight to `fileToText('text/html')`. This inherits Confluence's server-side macro expansion instead of parsing `<ac:structured-macro>` ourselves (llama-index deliberately does the same — `base.py:332`).
- **Cursor-map JSON precedent (M14):** each connector owns its own opaque cursor string; parse defensively (empty/unparseable/non-object → first sync) exactly like `microsoft365-connector.ts:40-53,146`. Confluence stores a `{lastModified watermark}` (or CQL cursor); Jira stores a `{updated watermark}`. No schema/store change (`schema.ts:535` nullable text).

---

## § 6 — ADRs

### ADR-1 — Two provider_ids (`confluence` + `jira`), NOT one `atlassian` with a `content_kind` column (Option B)
**Decision:** ship two provider_ids sharing one Atlassian OAuth app + one descriptor + one token refresher.
**Rationale:** `connections.provider_id` is `text().notNull()` with no enum/CHECK (`schema.ts:530`) → two new string values are a **zero-migration** add. Every existing seam dispatches by `provider_id` (`buildConnectorFactory` `worker.ts:554-577`; `ConnectorBuilderSet` `worker.ts:536-546`; per-route hard-coded provider_id `handlers/connectors.ts:195`; `buildTokenServiceFor` `worker.ts:602-609`). Option B slots in as two more branches on the existing axis.
**Rejected — Option A (one `atlassian` + `content_kind` column):** requires a schema migration + edits to `Connection`/`CreateConnectionInput`/`_mapRow`/both stores + a new intra-branch routing dimension no seam understands. The MS-365 "many drives, one provider_id" precedent does NOT apply — that is ONE content type behind ONE API; Confluence pages vs Jira issues are different content types, APIs, adapters, and cursors. Revisit A only if a future requirement needs both in one connection/cursor/sync run.

### ADR-2 — Real-refresh axis (clone `microsoft365-token-refresher`), NOT the Slack/Notion no-refresh path
**Decision:** connect route stores `{accessToken:'', refreshToken: body.refresh_token, expiresAt: 0}` (first sync refreshes); a new `createAtlassianTokenRefresher` (clone of the MS one) is wired via an explicit `atlassian` branch in `buildTokenServiceFor`.
**Rationale:** Atlassian rotates refresh_tokens (research: `providers.yaml:1813-1814`) — the MS refresher already rotates + maps `invalid_grant→OAuthRevokedError` (`microsoft365-token-refresher.ts:64-68,86-90`). **Load-bearing:** `buildTokenServiceFor`'s fallback is `services.google ?? services.microsoft` (`worker.ts:601`); an atlassian provider with no explicit branch would silently get **Google's** refresher (wrong token endpoint → every refresh fails). M18 MUST add the branch AND keep atlassian OUT of `NON_OAUTH_PROVIDERS` (`worker.ts:585`).
**Rejected — no-refresh (Slack/Notion):** Atlassian access tokens are short-lived (~1h); a static store would break within the hour.

### ADR-3 — Confluence body via `body.export_view` → reuse `fileToText('text/html')`
**Decision:** request `expand=body.export_view.value` and flatten with the existing `fileToText` (M8).
**Rationale:** `export_view` is server-rendered HTML with macros already expanded (llama-index precedent `base.py:332`); `fileToText('text/html')` (rehype/unified, installed, used by web-crawler `web-crawler-connector.ts:189`) turns it into text with zero new deps.
**Rejected — `body.storage` + custom macro parser:** inherits the `<ac:structured-macro>` stripping burden the reference deliberately avoids; more code, worse fidelity.

### ADR-4 — In-house recursive ADF→text extractor (~15 lines)
**Decision:** write a small pure function `adfToText(node)`; guard `typeof==='string'` for legacy bodies; apply to `description` + each `comment.body`.
**Rationale:** no reference or installed dep flattens ADF (nango/llama-index/composio all lack it; llama-index stringifies raw ADF `base.py:160`). ADF is a simple JSON tree — a recursive walk is the minimum that works (parsimony rung 6), fully unit-testable, deterministic.
**Rejected — ship raw ADF JSON as text:** produces `[object Object]`-grade garbage in the index (the llama-index bug). **Rejected — an ADF npm lib:** Rule 9 net-negative for a 15-line need.

### ADR-5 — Lazy cloudId resolution in the client, cached per connector instance
**Decision:** the client resolves cloudId on its first API call via `GET /oauth/token/accessible-resources` (`[0].id`), caches it for the instance lifetime.
**Rationale:** the connect route has only `refresh_token` (no access token yet), so cloudId cannot be resolved at connect. The sync's resolved access token drives one accessible-resources call; caching avoids repeating it per page/issue. Zero schema change (no cloudId column). Multi-site (>1 accessible resource) → take `[0]` and document (a future `subdomain` selector mirrors nango `post-connection.ts:31-44` if needed).
**Rejected — resolve at connect + store cloudId column:** needs an access token at connect (we only have refresh_token) + a schema field. **Rejected — require `cloud_id` in the connect body:** pushes an opaque UUID onto the user; accessible-resources is the documented self-service path.

### ADR-6 — Raw fetch, zero new runtime deps (Rule 9)
**Decision:** raw `fetch` behind an injected `Fetch` port (hermetic), reusing `fileToText` + `OAuthTokenService` + the connector foundation; the only new code is 2 clients, 2 connectors, 1 refresher, the ADF extractor, 2 routes, wiring.
**Rationale:** consistent with every connector M13–M17; `/deps-audit` gate confirms no Atlassian SDK / axis stack added.

---

## § 7 — UNCHANGED vs DELTA (the reuse proof)

**UNCHANGED (reuse):** `Connector` port (`connector.ts:46-50`) · `syncConnection` incl. claim/OAuth-resolve/rotation-persist/discover-fetch/resolveIngest/cursor-advance (`connector-sync.ts:103-242`) · `OAuthTokenService` 5-min-margin refresh (`oauth-token-service.ts:76-96`) · `SourceUnavailableError` per-source skip (`connector-sync.ts:47-55`) · connections schema + stores (free-text provider_id, `schema.ts:530`) · sync route (`handlers/connectors.ts:343-355`) · `fileToText` (`ingest/file-to-text.ts`).

**DELTA:** `atlassianDescriptor` (core) · `confluence-client.ts` + `ConfluenceConnector` · `jira-client.ts` + `JiraConnector` · `atlassian-token-refresher.ts` (clone MS) · `adf-to-text.ts` (~15 lines) · 2 connect routes (copy MS `/microsoft-365/connect`) · `ConnectBody` reuses `refresh_token` · `ConnectorBuilderSet` 2 keys + dynamic imports + factory branches (`worker.ts`) · `buildTokenServiceFor` `atlassian?` param + explicit branch + `aTokenService` from `ATLASSIAN_OAUTH_CLIENT_ID/SECRET` env · atlassian NOT in `NON_OAUTH_PROVIDERS`.

## § 8 — Risks (from the milestone + research)

1. **Two content models under one app** — kept distinct behind the shared `Connector` port (ADR-1: two provider_ids, one adapter each; no god-adapter).
2. **cloudId resolution adds a token-flow step** — lazy-resolved + cached (ADR-5); tested with a mocked accessible-resources response.
3. **Confluence macro/format fidelity** — text-first via `export_view` + `fileToText` (ADR-3); macros expanded server-side, no custom parser.
4. **ADF fidelity** — in-house extractor (ADR-4) covers paragraph/heading/list/mention/hardBreak; exotic nodes degrade to their text children (never crash). Documented, unit-tested.
5. **Rotating refresh_token** — MUST persist the new refresh_token each refresh (ADR-2); the sync rotation-persist path already does this; a test asserts `resolved.updated` re-encrypts.

## § 9 — Citations (all verified `Path.exists` / read during discovery)

- llama-index Confluence: `.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-confluence/llama_index/readers/confluence/base.py` (:327-334,377-380,474-494,496-537,569,607-612), `.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-confluence/llama_index/readers/confluence/html_parser.py` (:11-21), `.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-confluence/tests/test_html_parser.py` (:10-256), `.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-confluence/tests/test_readers_confluence.py` (:15-22,311-317), `.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-confluence/tests/test_new_features.py` (:373-483).
- llama-index Jira: `.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-jira/llama_index/readers/jira/base.py` (:78-81,97-102,140-161).
- nango: `.claude/knowledge-base/references/nango/packages/providers/providers.yaml` (:1798-1817,5208-5213,10621-10661), `packages/providers/providers.scopes.yaml` (:2382-2421,4843-5134), `packages/server/lib/hooks/connection/providers/jira/post-connection.ts` (:18-72), `.../jira/types.ts` (:1-7).
- own codebase: `packages/api/src/server/handlers/connectors.ts` (:38-56,116,152,168-201,331,343-355), `packages/api/src/server/worker.ts` (:536-577,585,597-617,722-772,798-822), `packages/core/src/domain/connectors/connector.ts` (:46-76,84-143,189-198), `packages/api/src/server/connectors/microsoft365-token-refresher.ts` (:34-90), `packages/api/src/server/connectors/oauth-token-service.ts` (:76-96), `packages/api/src/server/connectors/connector-sync.ts` (:47-55,103-242), `packages/api/src/server/store/schema.ts` (:521-538), `packages/api/src/server/ingest/file-to-text.ts` (:36,57), `packages/api/src/server/connectors/web-crawler-connector.ts` (:189).
