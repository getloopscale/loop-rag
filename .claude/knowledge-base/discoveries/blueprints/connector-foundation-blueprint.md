# Blueprint: Connector Foundation + Google Drive (OAuth) — how mature systems structure integrations

**Discover-confidence verdict:** SHIPPABLE (weighted_avg 98.8, no hard caps — 2026-07-03)
**Source plan:** `.claude/knowledge-base/discoveries/plans/connector-foundation-plan.md`
**Edge-case review:** `.claude/knowledge-base/reviews/connector-foundation-edge-cases-2026-07-03.md`

## Context

M12 opens looprag's **platform** direction (native connectors) — [[project-connectors-platform-pivot]]. This blueprint distills how the field's mature OSS integration runtimes (Nango), OSS SDKs (Composio), and AI-native newcomers (Superglue) structure connectors, OAuth, credential vaulting, and incremental sync, and — the keystone — **where the control-plane/data-plane boundary sits**. It locks the `Connector` port, the vault, the incremental-sync mechanism (reusing M11's `external_id` idempotent re-ingest), and the Google Drive adapter surface. looprag keeps its answer-quality + isolation edge; connectors ADD an ingestion surface.

## Objective

Lock four decisions for M12, each grounded in a verified reference citation: (1) the domain `Connector` port shape (declarative descriptor + code adapter, DIP); (2) the control-plane/data-plane boundary — where OAuth flow, the app secret, and per-tenant credential vaulting live (looprag vs loop-console/edge) — as an ADR with a rejected alternative; (3) the incremental-sync mechanism (cursor + pg-boss schedule + M11 re-ingest); (4) the Google Drive adapter surface (OAuth `access_type=offline`+`prompt=consent`, `files.list`/export, `changes` cursor). The blueprint is the input to `/to-plan` for M12.

## Coverage Corner 1 — Integration Tests

### How the mature runtimes test OAuth + sync deterministically (Q1)

Nango's OAuth2 refresh is a pure function over injected credentials: `references/nango/packages/shared/lib/clients/oauth2.client.ts:84` — `getFreshOAuth2Credentials()` takes the stored `OAuth2Credentials` (`:95` reads `credentials as OAuth2Credentials`) and the provider config, so a test injects fixture credentials + a mocked token URL rather than hitting Google. The auth-mode + credential types are typed enums (`references/nango/packages/types/lib/auth/api.ts:3-22`, `OAuth2Credentials` with `expires_at` at `:91-104`) — an injected clock past `expires_at` deterministically triggers the refresh branch. Composio's connection lifecycle (`references/composio/ts/packages/core/src/models/ConnectedAccounts.ts:71-77` — `list/get/delete/refresh/updateStatus`) is likewise a client over a typed status model (`connectedAccounts.types.ts:8-28` — INITIALIZING/ACTIVE/EXPIRED/REVOKED), so a status-transition test needs no live OAuth. **looprag test seam:** inject (a) a fake token endpoint (nock/msw), (b) a clock (looprag already injects `now?` in the M10 vector retriever + M11), (c) fixture encrypted credentials; assert refresh-before-expiry + a sync run that maps sources → `external_id` → M11 re-ingest (unchanged = no-op, changed = version bump) deterministically.

## Coverage Corner 2 — Dependencies

### OAuth / crypto / scheduling / Google-API libraries + Rule-9 verdict (Q2)

`references/nango/packages/server/lib/controllers/oauth.controller.ts:5` imports **`simple-oauth2`** (`AuthorizationCode`) for authorize + token exchange/refresh; `references/nango/packages/kms/lib/envelope.ts:1-28` uses the **AWS Encryption SDK** (`KmsKeyringNode`, `unwrapDek` at `:22`) for envelope encryption; `references/nango/packages/scheduler/lib/models/schedules.ts:1-54` is a **custom Postgres-interval scheduler** (`frequency` as a PG interval, `next_execution_at`). 

**Rule-9 verdict for looprag (TS/pnpm/Postgres/pg-boss/drizzle):**

| Concern | Nango uses | looprag verdict |
|---|---|---|
| OAuth2 authorize + refresh | `simple-oauth2` | **Reuse `google-auth-library`** (official Google OAuth2 client — handles Drive scopes + refresh natively) for the Drive adapter; a generic `simple-oauth2` only if a 2nd provider needs it (M13+). Do NOT hand-roll OAuth. |
| Google Drive API | (proxy over `googleapis.com`) | **Reuse `googleapis`** (official Drive `files.list` / export / `changes`). Do NOT hand-roll the REST calls. |
| Encryption at rest | AWS KMS envelope | **Reuse `node:crypto` AES-256-GCM** (stdlib, rung 2) with a key from env/secret; KMS-envelope deferred (EC-3 — no AWS dep in looprag). |
| Scheduling | custom PG-interval scheduler | **Reuse the already-installed `pg-boss`** (looprag's ingest queue) with a scheduled job; do NOT add a scheduler dep (rung 4). |

### Superglue's lighter credential/refresh model — the minimal-viable v1 (Q3)

`references/superglue/packages/core/utils/oauth-token-refresh.ts:19` (`isTokenExpired`, 5-min margin) + `:30` (`refreshOAuthToken`, client_credentials + authorization_code) refreshes and writes `access_token`/`refresh_token`/`expires_at` back into `System.credentials` (`references/superglue/packages/shared/types.ts:401` — a `credentials: Record<string,any>` on the `System` config, encrypted in the datastore). **No KMS.** This proves a viable minimal vault: encrypt-at-rest with a single key + refresh-before-expiry, without Nango's KMS envelope. looprag v1 adopts this shape (AES-GCM at rest, refresh 5-min-before-expiry), KMS-envelope deferred to when a compliance driver appears.

## Coverage Corner 3 — Tools

### Declarative provider catalog + Google Drive incremental-sync primitives (Q4)

`references/nango/packages/providers/providers.yaml:8860` — the `google:` block: `auth_mode: OAUTH2`, `authorization_url: https://accounts.google.com/o/oauth2/v2/auth`, `token_url: https://oauth2.googleapis.com/token`, and **critically** `authorization_params: { response_type: code, access_type: offline, prompt: consent }` (EC-4 — `access_type=offline` is what yields a `refresh_token`; `prompt=consent` forces re-consent so a refresh_token is re-issued), `proxy.base_url: https://www.googleapis.com`, pagination via `nextPageToken`/`pageToken`. `:9027` — `google-drive:` aliases `google` (`alias: google`), inheriting the OAuth flow, categorised storage/knowledge-base. `references/nango/packages/types/lib/providers/provider.ts:47-80` — `BaseProvider` is the config shape: `display_name`, `auth_mode`, `proxy{base_url,headers,pagination,retry}`, `authorization_url`, `token_url`, `default_scopes`. **looprag Connector config** mirrors this declarative shape (a provider descriptor: auth mode, URLs, scopes, base URL). **Google Drive incremental sync:** the Drive `changes` API + a `startPageToken` cursor — an initial full `files.list` seeds documents, then `changes.list(pageToken)` pulls only deltas; the page token is the persisted cursor (the Drive analogue of Nango's `last_sync_date`).

## Coverage Corner 4 — Techniques

### (Q5) The `Connector`/provider abstraction — the port shape

Nango models an integration as a row keyed by `unique_key` + `provider` + auth config (`references/nango/packages/types/lib/integration/api.ts:9-14` — `ApiPublicIntegration`) driven by the declarative `BaseProvider` catalog (`provider.ts:47`). Composio models an "app" as a `Toolkits` collection fetched from the backend (`references/composio/ts/packages/core/src/models/Toolkits.ts:31-34`) — schema-driven (Zod), not code-gen. Superglue's `System` (`references/superglue/packages/shared/types.ts:401`) is a config object (`url`, `credentials`, `openApiSchema`, `templateName`). **All three separate a DECLARATIVE provider descriptor from the CODE that talks to the API.** looprag adopts the same: a domain `Connector` port (DIP) —

```
interface Connector {
  discover(cursor?): AsyncIterable<SourceRef>   // enumerate sources (Drive files)
  fetch(ref: SourceRef): Promise<SourceContent>  // pull one source's content
  readonly providerId: string                    // maps to a declarative provider descriptor
}
```

— with a `GoogleDriveConnector` adapter in the infrastructure layer (holds `googleapis`), never a provider SDK in the domain (`rules/architecture.md` DIP).

### (Q6) OAuth2 authorize + refresh + credential vaulting

`references/nango/packages/shared/lib/clients/oauth2.client.ts:84` — `getFreshOAuth2Credentials()` refreshes before use. Credentials are encrypted at rest: `references/nango/packages/types/lib/connection/db.ts:19-43` — `credentials.encrypted_credentials` + `credentials_iv` + `credentials_tag` (AES-256-GCM), decrypted only in-memory (`DBConnectionDecrypted`). Secrets never hit logs: `references/nango/packages/server/lib/controllers/oauth.controller.ts:32` imports `redactHeaders`. Composio's typed status model (`AuthScheme.ts:17-46` — OAuth2 factory; `ACTIVE` on token import, `INITIALIZING` on redirect; EXPIRED/REVOKED transitions) frames the connection lifecycle. **looprag pattern:** a `Connection` row (workspace-scoped) with AES-256-GCM `encrypted_credentials` + `iv` + `tag` (node:crypto), a status enum (`active`/`expired`/`revoked`/`error`), refresh-before-expiry (Superglue's 5-min margin), and never-log redaction of tokens (looprag already HMAC-signs webhooks — the secret-redaction discipline exists).

### (Q7 — KEYSTONE) Control-plane vs data-plane boundary → the looprag recommendation

**Nango splits it explicitly.** Control plane = `references/nango/packages/server/lib/server.ts:1-150` (the Express **server**: OAuth flows via `oauth.controller`, integration config, credential storage, and crons incl. `refreshConnectionsCron` at `:99-105`). Data plane = `references/nango/packages/runner/lib/server.ts:20-80` (the **runner**: a tRPC `start` procedure at `:49` that executes sync code) + `references/nango/packages/jobs/lib/processor/processor.ts:1-39` (the **jobs** processor dequeues tasks and invokes the runner). The incremental cursor lives with the sync in shared state: `references/nango/packages/shared/lib/services/sync/sync.service.ts:125` (`setLastSyncDate`). **Composio corroborates from the opposite direction:** its OSS SDK (`references/composio/ts/packages/core/src/models/ConnectedAccounts.ts:71-77`) is a THIN CLIENT — OAuth token exchange, credential storage, and token refresh are **backend-only** (the SDK never holds credentials). Two independent references, one conclusion: **OAuth flow + credential vaulting belong at a control plane, separate from the runtime that executes syncs.**

**EC-1 / EC-2 guards applied:** Nango's boundary is a 4-service split (server + scheduler + orchestrator + runner + jobs); looprag is ONE data-plane service behind the LoopScale edge, so we do NOT copy the multi-service topology. Composio's backend is a 3rd-party SaaS; looprag's "control plane" is OUR loop-console/edge, so "creds at the control plane" means our edge, not outsourcing to a vendor. The mapping is: Nango `server` ≈ loop-console/edge; Nango `runner`+`jobs` ≈ looprag's sync execution.

## Cross-cutting Comparison

| Dimension | Nango (mature runtime) | Composio (OSS SDK) | Superglue (AI-native) | looprag M12 decision |
|---|---|---|---|---|
| Connector abstraction | declarative `providers.yaml` + code | backend `Toolkits` (Zod schema) | `System` config object | domain `Connector` port + declarative descriptor + code adapter (DIP) |
| OAuth lib | `simple-oauth2` | backend-only | custom refresh | `google-auth-library` + `googleapis` (Rule 9) |
| Credential vault | AES-GCM + AWS KMS envelope | backend-only | AES-GCM, no KMS | node:crypto AES-256-GCM, workspace-scoped, KMS deferred |
| Scheduling | custom PG-interval scheduler + orchestrator | backend triggers/Pusher | cron config | reuse installed `pg-boss` scheduled job |
| Incremental cursor | `last_sync_date` | backend | — | Drive `startPageToken` + per-connection cursor row |
| Sync → ingest | runner executes user sync code | backend executes tools | Deno subprocess | map source → stable `external_id` → **M11 re-ingest** (no-op / version bump) |
| Control/data boundary | server (control) vs runner+jobs (data) | SDK (thin) vs backend (creds+exec) | monolith | **see ADR D2** |

## ADRs

### D1 — The `Connector` port is a domain interface (DIP); providers are declarative + a code adapter

**Decision:** a domain `Connector` interface (`discover` / `fetch` / `providerId`) + a declarative provider descriptor (auth mode, URLs, scopes, base URL) + a `GoogleDriveConnector` adapter in infrastructure holding `googleapis`. No provider SDK in the domain layer.
**Rationale:** all three references separate a declarative descriptor from the code that calls the API (Q5); DIP keeps the domain testable + swappable (`rules/architecture.md`).
**Alternatives considered:** code-only connectors (rejected — no catalog, every provider re-implements config); a fully data-driven engine like Nango's runner executing user-supplied sync code (rejected — YAGNI + a code-execution security surface looprag does not want in v1).

### D2 — Boundary: loop-console/edge owns the OAuth REDIRECT + app client secret; looprag owns the Connection vault (encrypt-at-rest, workspace-scoped) + sync execution + cursor (v1 pragmatic split)

**Decision:** the **edge/loop-console** owns the OAuth **redirect** surface (the browser-facing authorize + callback, holding the Google *app* client_id/secret — a platform-level secret, one per deployment, not per-tenant). **looprag (data plane)** owns the per-tenant **`Connection`** (the encrypted `refresh_token`/`access_token`, workspace-scoped, AES-256-GCM), the `Connector` port, the sync execution (fetch → M11 re-ingest), and the incremental cursor + the pg-boss schedule.
**Rationale:** Nango + Composio both put OAuth flow + credential handling at a control plane separate from the sync runtime (Q7, 2 independent sources). BUT looprag is one service behind the edge (EC-1) and loop-console is OURS, not a vendor (EC-2). Splitting the **app secret** (platform-wide → edge) from the **per-tenant tokens** (data-scoped → looprag, alongside the workspace_id-isolated documents they ingest into) keeps the app secret out of the data plane while keeping per-tenant credentials next to the tenant-isolated data they feed — avoiding a hard cross-repo credential-service dependency that would block M12. The per-tenant token vault is a data-plane concern because it is workspace-scoped exactly like every other row (`loopscale-data/CLAUDE.md § workspace_id == tenant_id`).
**Alternatives considered:** (a) **all OAuth + all creds at the edge, looprag receives a short-lived access token per sync** (rejected for v1 — requires a new loop-console credential service + token-minting endpoint = a cross-repo blocker; revisit in M13 when a 2nd connector justifies it); (b) **everything in looprag incl. the browser redirect + app secret** (rejected — the browser-facing OAuth redirect + the platform app secret are edge concerns; the data plane should not serve a human OAuth consent page). The chosen split is the minimal one that ships M12 without a cross-repo blocker while respecting the "app-secret ≠ data-plane" principle.
**Consequences:** looprag gains a `connections` table (workspace-scoped, encrypted credentials) + a connector-sync worker; the edge gains (or reuses) an OAuth redirect route that hands the minted `refresh_token` to looprag over the authenticated edge. A follow-up ADR in M13 may migrate the vault to the edge if a credential service materialises.

### D3 — Incremental sync = cursor + pg-boss schedule + M11 re-ingest; no new scheduler/queue

**Decision:** a connection sync run enumerates sources via the Connector, maps each to a stable `external_id` (e.g. Drive `fileId`), and ingests via the **M11 `external_id` re-ingest** path (unchanged content = idempotent no-op; changed = version bump). The cursor (Drive `startPageToken`) is persisted per connection; re-syncs are scheduled via the **already-installed `pg-boss`** (Rule 9 — no new scheduler).
**Rationale:** M11 built exactly the idempotent re-sync primitive (unchanged = no-op); pg-boss is already looprag's ingest queue (`references/nango` uses a custom scheduler only because it has no such queue). Parsimony ladder rung 4 (reuse installed dep).
**Alternatives considered:** a Nango-style custom PG-interval scheduler + orchestrator (rejected — YAGNI, pg-boss covers v1); a Temporal/graph engine (rejected — massive dep for one connector).

## Recommendations for the project

1. **Migration:** a `connections` table (workspace-scoped) with `provider_id`, `status` (active/expired/revoked/error), `encrypted_credentials`+`iv`+`tag` (AES-256-GCM), `cursor` (Drive page token), `created_at`/`updated_at` — D2.
2. **Domain:** a `Connector` port (`discover`/`fetch`/`providerId`) + a declarative provider descriptor — D1.
3. **Infra adapter:** `GoogleDriveConnector` using `googleapis` + `google-auth-library` (OAuth refresh; `access_type=offline`+`prompt=consent` — EC-4); never log tokens (redact).
4. **Sync worker:** a pg-boss job that runs a connection's sync → maps sources → `external_id` → M11 re-ingest; persists the cursor; reschedules — D3.
5. **Edge:** the OAuth redirect + app client secret live at loop-console/edge; looprag receives the per-tenant `refresh_token` over the authenticated edge — D2.
6. **Deps (Rule 9):** add `googleapis` + `google-auth-library`; reuse `node:crypto` (vault) + `pg-boss` (schedule). No KMS, no scheduler, no OAuth hand-roll.
7. **Tests:** hermetic OAuth (mock token URL + injected clock + fixture creds), a sync run asserting external_id→re-ingest (no-op + version bump), cross-tenant isolation (connection + credentials scoped by workspace_id), failure scenarios (token expired/revoked → typed error + re-auth; Drive 429/5xx → backoff; deleted file → tombstone/delete).

## Blocked questions (if any)

None — all 7 research questions answered with verified citations.

## Halt-loop progress (audit trail)

- Q1 done — nango `oauth2.client.ts:84,95` + auth `api.ts:3-22,91-104`; composio `ConnectedAccounts.ts:71-77` + `connectedAccounts.types.ts:8-28`.
- Q2 done — nango `oauth.controller.ts:5` (simple-oauth2), `kms/envelope.ts:1-28` (AWS Enc SDK), `scheduler/schedules.ts:1-54`.
- Q3 done — superglue `oauth-token-refresh.ts:19,30` + `types.ts:401`.
- Q4 done — nango `providers.yaml:8860,9027` + `provider.ts:47-80`.
- Q5 done — nango `integration/api.ts:9-14` + `provider.ts:47`; composio `Toolkits.ts:31-34`; superglue `types.ts:401`.
- Q6 done — nango `oauth2.client.ts:84`, `connection/db.ts:19-43`, `oauth.controller.ts:32`; composio `AuthScheme.ts:17-46`.
- Q7 done — nango `server.ts:1-150` (control) vs `runner/server.ts:20-80` + `jobs/processor.ts:1-39` (data); composio `ConnectedAccounts.ts:71-77` (SDK/backend); nango `sync.service.ts:125` (cursor). BOTH a Nango control/runtime path AND a Composio SDK/backend path cited (keystone satisfied).

## Related

- Plan: `.claude/knowledge-base/plans/connector-foundation-plan.md` (to be produced by `/to-plan` for M12)
- Competitive source: `.claude/knowledge-base/competitive/ragie-analysis-2026-07-03.md`
- Strategic pivot: [[project-connectors-platform-pivot]]
- The re-sync primitive: `.claude/knowledge-base/plans/ingest-robustness-plan.md` (M11 external_id re-ingest)
- Rules: `.claude/rules/architecture.md` (DIP), `.claude/rules/parsimony-ladder.md` (reuse googleapis/pg-boss/node:crypto), `.claude/rules/error-handling.md` (typed OAuth errors), `.claude/rules/testing.md` (hermetic OAuth test), `loopscale-data/CLAUDE.md` (workspace_id == tenant_id; data plane doesn't know accounts)
