---
slug: rag-sdk-mcp-surface-parity
milestone_id: M21
created_at: 2026-07-11
goal: Expose the connectors platform + analytics on the SDK and MCP surfaces, proven by dogfood DOGFOOD_PASS
---

# Plan: M21 — Expose 100% of the RAG capability on the SDK & MCP surfaces

> **Version 1.0** — The theo-rag connectors platform (12 providers) is reachable only via raw HTTP. This plan adds the missing connection-management API routes (list/get/delete), a typed `connectors` SDK resource, MCP connector + analytics tools, and proves parity through the dogfood harness (`ctx.sdk` + `ctx.mcp`). Outcome: an SDK user or MCP agent can connect, list, sync, and revoke a data source without hand-crafting HTTP, verified by `DOGFOOD_PASS` on real Postgres. Dashboard+BFF are out of scope (theo-cloud #191).

## Goal

> "Enable SDK and MCP consumers to connect, list, sync, and revoke the 12 connector providers (and read analytics) so that every RAG capability is reachable without raw HTTP, measured by `pnpm --filter @usetheo/rag-api dogfood-run` returning `DOGFOOD_PASS` with `s010-connectors` and the new `s014-mcp-analytics-doc` scenario driving connect/list/sync/delete via `ctx.sdk` AND `ctx.mcp`."

## Context

The 2026-07-11 dogfood surface audit found the connectors platform (this repo's M12–M18; issues theo-rag #97, theo-cloud #191) exposed at ZERO product surfaces beyond raw HTTP: no SDK `connectors` resource, no MCP connector tool. The connectors handler group (`/v1/connectors/*`) is the 2nd-largest API surface (13 routes). The audit also found the connection-management verbs are missing at the API layer itself: there is a `POST /connect` per provider and `POST /:id/sync`, but no `GET` (list), no `GET /:id`, and no `DELETE /:id` — a user cannot see or revoke what they connected. This plan closes the theo-rag-owned half of that gap (SDK + MCP + the API routes they wrap). The UI half (dashboard page + BFF proxy) is tracked separately in theo-cloud #191.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/api/src/server/store/connections-store.ts` | 122 | `ef7c0a2` (2026-07-03) | `ConnectionsRepository` interface + in-memory impl (`create`/`get`/`updateStatus`/`claimForSync`) + `Connection` type | `get`/`updateStatus`/`claimForSync` signatures unchanged; workspace-scoped ownership (`owned()`); `Connection` fields stable |
| `packages/api/src/server/store/connections-store-pg.ts` | 104 | `ef7c0a2` (2026-07-03) | pg impl of `ConnectionsRepository` | Every query scoped by `workspace_id`; no cross-tenant leak |
| `packages/api/src/server/handlers/connectors.ts` | 618 | `0abd74b` (2026-07-10) | 12 provider `POST /connect` routes + `POST /:id/sync`; `presentConnection()` presenter; `ConnectBody` | Provider connect routes + `presentConnection` unchanged; already >500 LoC → NO new routes added here (SRP + budget) |
| `packages/api/src/server/handlers/connections.ts` (NEW) | 0 | — | connection-management routes (list/get/delete) | — |
| `packages/api/src/server/app.ts` | ~500 | `a09f67e` (2026-07-11) | composition root; mounts handler groups + `rateLimitRpm` | Mount order + per-verb scope guards preserved |
| `packages/core/src/contract/connector/connection.ts` (NEW) | 0 | — | wire `Connection` response type for the SDK | — |
| `packages/core/src/contract/connector/connect-params.ts` (NEW) | 0 | — | `ConnectParams` discriminated union (per-provider typed) | — |
| `packages/core/src/contract/connector/index.ts` (NEW) | 0 | — | barrel export | — |
| `packages/sdk/src/resources/connectors.ts` (NEW) | 0 | — | SDK `Connectors` resource (connect/sync/list/get/del) | — |
| `packages/sdk/src/resources/connectors.test.ts` (NEW) | 0 | — | route-name + payload tests vs live handler contract | — |
| `packages/sdk/src/client.ts` | 192 | `a3024f9` (2026-06-23) | wires 10 resources | Existing 10 resources unchanged; additive `this.connectors` |
| `packages/mcp/src/tools.ts` | 184 | `a09f67e` (2026-07-11) | 5 tools + `safeToolCall` + `TOOL_NAMES` | `safeToolCall` secret-safe contract; existing 5 tools unchanged |
| `packages/mcp/src/tools.test.ts` | ~232 | `a09f67e` (2026-07-11) | tool unit tests + `TOOL_NAMES` drift guard | drift-guard asserts the exact tool set |
| `packages/api/dogfood/scenarios/s010-connectors/scenario.ts` | 46 | `42b2b58` (2026-07-11) | connectors HTTP fail-closed scenario | HTTP fail-closed assertions preserved (add sdk/mcp) |
| `packages/api/dogfood/scenarios/s014-mcp-analytics-doc/scenario.ts` (NEW) | 0 | — | MCP get_analytics + SDK doc-lifecycle scenario | — |

Every file in any task's `#### Files to edit` appears above.

### Current callers / dependents

- **Symbol:** `ConnectionsRepository` (interface) in `connections-store.ts`
  - **Callers (production):** `packages/api/src/server/handlers/connectors.ts` (connect + sync), `packages/api/src/server/connectors/connector-sync.ts:108` (`connectionsRepo.get`), `packages/api/src/server/app.ts` (wiring). Adding `list`+`delete` to the interface forces BOTH impls (pg + in-memory) to implement them — the type-checker enforces this.
  - **Callers (tests):** connector integration tests under `packages/api/src/server/connectors/*.test.ts`.
  - **External (public API consumed by other repos):** no — server-internal.
- **Symbol:** `RagClient` in `packages/sdk/src/client.ts`
  - **Callers (production):** `packages/mcp/src/tools.ts` (injected), `packages/api/dogfood/_helpers/scenario-context.ts` (`buildScenarioContext`).
  - **External:** yes — `@usetheo/rag-sdk` is a published contract; `this.connectors` is additive (no breaking change).
- **Symbol:** `TOOL_NAMES` in `packages/mcp/src/tools.ts`
  - **Callers (tests):** `packages/mcp/src/tools.test.ts` (drift guard). Adding tools requires updating the guard.

### Domain glossary

- **Connection** — a persisted binding of a `collection_id` + `provider_id` + encrypted credential + sync `cursor` + `status`, workspace-scoped (id prefix `conn_`).
- **provider_id** — one of the 12 connector providers (`google-drive`, `dropbox`, `gmail`, `box`, `zendesk`, `salesforce`, `github`, `notion`, `microsoft-365`, `s3`, `web`, `slack`).
- **ConnectionStatus** — `active | syncing | error | revoked | expired` (`oauth-token-service.ts`). `claimForSync` single-flights `active|error → syncing`.
- **presentConnection** — the API presenter that maps a `Connection` to the wire JSON (never emits the encrypted credential).
- **safeToolCall** — the MCP wrapper mapping any SDK failure to a secret-safe `isError` result (never echoes the credential or raw error).

### Architecture boundaries affected

- `rules/architecture.md § 1` — interface (handlers) → application → domain → infrastructure (stores). The new `connections.ts` handler depends inward on the `ConnectionsRepository` port (DIP); the pg impl satisfies it. No inner→outer import.
- `rules/architecture.md § 3` — SRP/LoC: `connectors.ts` is already 618 LoC; new routes go to a dedicated `connections.ts` (cohesion: "manage existing connections" vs "connect a provider").
- SDK/MCP consume `@usetheo/rag/contract/*` only — the new `Connection`/`ConnectParams` types live in core's contract layer, not in the api package (DIP: the SDK must not import server internals).

## Prior Art & Related Work

- **Internal blueprint:** `.claude/knowledge-base/discoveries/blueprints/connector-foundation-blueprint.md` (M12 discovery — the `Connector` port, credential vault, OAuth refresh, sync worker; Q5 documents the declarative-provider-descriptor pattern the SDK's discriminated union mirrors). Discovery for the connector foundation is DONE; M21 is surface exposure, needs no new external discovery (`cycle-discover § Do NOT trigger DISCOVER for questions answered by reading your own code`).
- **In-repo pattern (SDK resource shape):** `packages/sdk/src/resources/webhooks.ts:1-33` — the `APIResource` subclass with `create/list/retrieve/update/del` methods is the exact shape the `Connectors` resource copies.
- **In-repo pattern (MCP tool shape):** `packages/mcp/src/tools.ts:63-183` — `registerTool` + `safeToolCall` secret-safe error handling is the shape the new connector/analytics tools copy.
- **In-repo pattern (contract types):** `packages/core/src/contract/document/create-document-params.ts` — the zod-schema + inferred-type shape the `connect-params.ts` discriminated union copies.
- **Patterns skills:** (none — `ls .claude/skills/*-patterns/` returns no matches).

## Objective

- [ ] Sub-goal 1 — `ConnectionsRepository` gains `list(workspaceId)` + `delete(workspaceId, id)` on the interface + pg impl + in-memory impl.
- [ ] Sub-goal 2 — `GET /v1/connectors`, `GET /v1/connectors/:id`, `DELETE /v1/connectors/:id` routes (scoped `rag:read`/`rag:read`/`rag:delete`, workspace-isolated) in a new `connections.ts` handler.
- [ ] Sub-goal 3 — core `Connection` wire type + `ConnectParams` discriminated union in `@usetheo/rag/contract/connector`.
- [ ] Sub-goal 4 — SDK `client.connectors.{connect,sync,list,get,del}` wired + tested against the live handler contract.
- [ ] Sub-goal 5 — MCP `connect_source`, `sync_source`, `list_sources`, `get_analytics` tools + `TOOL_NAMES` drift-guard updated.
- [ ] Sub-goal 6 — SDK document-lifecycle parity confirmed (createRaw/createFromUrl/createFromFile/retry + chunks/elements) with a mirror-completeness test.
- [ ] Sub-goal 7 — dogfood `s010` extended to drive connect/list/sync/delete via `ctx.sdk` + `ctx.mcp`; new `s014` for MCP analytics + SDK doc-lifecycle; `DOGFOOD_PASS`.

## ADRs

### D1 — New `connections.ts` handler instead of extending `connectors.ts`
  - Decision: put list/get/delete in a new `handlers/connections.ts`; leave the 12 provider connect routes + sync in `connectors.ts`.
  - Rationale: `connectors.ts` is already 618 LoC (> the 500 budget in `rules/architecture.md § 3`); "connect a provider" and "manage an existing connection" are two responsibilities (SRP).
  - Alternatives considered: (a) extend `connectors.ts` — rejected: pushes a 618-LoC file further over budget and mixes responsibilities. (b) fold routes into a generic REST helper — rejected: YAGNI, only 3 routes.
  - Consequences: enables independent testing of connection management; requires a second `registerX(app, deps)` call at the composition root.

### D2 — One typed `connect(params)` with a provider-discriminated union, NOT 12 per-provider methods
  - Decision: `client.connectors.connect(params: ConnectParams)` where `ConnectParams` is a discriminated union on `provider`; the resource routes to `/v1/connectors/{params.provider}/connect`.
  - Rationale: the server's `ConnectBody` is already a per-provider field bag; a discriminated union gives each provider typed params without 12× duplication (DRY) and without a leaky `Record<string, unknown>` (type-safety). Mirrors the blueprint's declarative-provider-descriptor pattern (the connector-foundation blueprint's provider-descriptor pattern).
  - Alternatives considered: (a) `connect(provider, Record<string,unknown>)` — rejected: leaky, no compile-time credential typing. (b) 12 methods `connectDropbox()`… — rejected: 12× duplication, violates DRY.
  - Consequences: adding a 13th provider is one union arm; the union is the single source of per-provider credential shape.

### D3 — SDK/MCP are credential conduits; the vault stays server-side
  - Decision: the SDK/MCP pass the credential in the request body and NEVER log/echo it; the MCP `connect_source` uses `safeToolCall` so a failure surfaces only the HTTP status.
  - Rationale: `rules/error-handling.md` + Unbreakable Rule 8 — secrets never in logs/evidence. The encryption-at-rest vault is a server concern (`resolveCredentialVault`); the client must not attempt to encrypt or persist.
  - Alternatives considered: client-side credential caching — rejected: expands the secret blast radius for zero benefit.
  - Consequences: a dogfood secrets-scan on evidence files is a DoD gate.

### D4 — `DELETE /v1/connectors/:id` is a hard delete of the connection row (cascade per existing FK), refusing a `syncing` connection
  - Decision: delete returns 409 when `status == 'syncing'` (a sync is in flight); otherwise deletes and returns 204.
  - Rationale: deleting a row mid-sync would orphan the running job (TOCTOU); refusing is fail-closed (`rules/error-handling.md`). Mirrors the document-delete cancellable-state guard in `documents.ts`.
  - Alternatives considered: soft-delete (status=`revoked`) — rejected for THIS milestone: the API has no "revoked-but-listed" semantics wired for connections; a hard delete + 409-on-syncing is the minimal correct surface (YAGNI). Can add soft-delete later if a product need appears.
  - Consequences: `delete` on the repo is a real row delete; the 409 path needs a concurrency test.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Credential (OAuth refresh_token) leaking into dogfood evidence or logs | High | SDK/MCP are conduits (D3); MCP uses `safeToolCall`; dogfood adds a secrets-scan gate over evidence files; `presentConnection` never emits the credential | eng |
| Discriminated union drifts from the server `ConnectBody` (a provider field added server-side but not in the union) | Medium | The SDK `connectors.test.ts` asserts the payload against the live handler per provider (per the "SDK review vs live handlers" convention); a drift surfaces as a failing test | eng |
| `DELETE` mid-sync orphaning a running job (TOCTOU) | Medium | D4: 409 on `syncing`; concurrency test asserts delete-while-syncing is refused | eng |
| `connectors.ts` already > 500 LoC; more connection logic worsens it | Low | D1: new routes live in `connections.ts`, not `connectors.ts` | eng |
| Cross-repo drift: the UI half (theo-cloud #191) lags this SDK/MCP surface | Low | Explicitly out of scope + referenced, not coupled; M21 completes when SDK+MCP are green | eng |

## Unresolved Questions

- Q1 — Does `DELETE` need to also delete the documents ingested by that connection, or only the connection row? (Assumption: only the connection row for M21; document cleanup is a separate concern. `/edge-case-plan` to confirm the FK/cascade behavior in `0016_connections.sql`.)
- Q2 — Should `list` paginate (cursor) like other list endpoints, or return all (connections are few per workspace)? (Assumption: cursor page for consistency with `getPage`; confirm in T0.2.)

## Dependency Graph

```
Phase 0 (API: repo methods + routes) ──▶ Phase 1 (core contract types)
                                              │
                                              ▼
                                         Phase 2 (SDK connectors resource)
                                              │
                              ┌───────────────┼───────────────┐
                              ▼               ▼               ▼
                        Phase 3 (MCP)   Phase 4 (SDK doc     (Phase 3 & 4 parallel)
                              │          parity verify)
                              └───────────────┬───────────────┘
                                              ▼
                                         Phase 5 (dogfood parity)
                                              ▼
                                    Final Phase (integration validation)
```

Phase 0 → 1 → 2 are sequential blockers. Phase 3 (MCP) and Phase 4 (SDK doc parity) can run in parallel after Phase 2. Phase 5 depends on 3 + 4.

---

## Phase 0: API connection-management (repo methods + routes)

**Objective:** make connections listable, gettable, and deletable at the HTTP layer, workspace-isolated and per-verb scoped.

### T0.1 — Add `list` + `delete` to `ConnectionsRepository` (interface + in-memory + pg)

#### Objective
Extend the connections repository port with `list(workspaceId): Promise<Connection[]>` and `delete(workspaceId, id): Promise<boolean>`, implemented in both the in-memory and pg adapters.

#### Why this step (action + reasoning)
1. **What:** add two methods to the `ConnectionsRepository` interface and both implementations.
2. **Why now:** the routes in T0.2 depend on these methods; the interface (port) must exist before the handler (D1) can call it. The type-checker forces both impls to comply, preventing a half-wired port (Baseline: `connections-store.ts` has only `create/get/updateStatus/claimForSync`).

#### Evidence
`packages/api/src/server/store/connections-store.ts:41-54` — the interface today lists `create`, `get`, `updateStatus`, `claimForSync`; no `list`/`delete`. `connections-store-pg.ts` (`ef7c0a2`) mirrors it.

#### Files to edit
```
packages/api/src/server/store/connections-store.ts — add list/delete to interface + in-memory impl
packages/api/src/server/store/connections-store-pg.ts — add list/delete pg queries (workspace-scoped)
packages/api/src/server/store/connections-store.test.ts — RED tests first (co-located)
```

#### Deep file dependency analysis
- `connections-store.ts` today declares the port + in-memory impl (Baseline row). Adding methods to the interface forces `connections-store-pg.ts` to implement them (compile error otherwise) — this is the DIP enforcement point.
- Downstream: T0.2 handler calls `list`/`delete`; no other caller today.

#### Deep Dives
- `list(workspaceId)`: `SELECT ... FROM connections WHERE workspace_id = $1 ORDER BY created_at DESC`. Returns `Connection[]` (presenter applied at the handler).
- `delete(workspaceId, id)`: `DELETE FROM connections WHERE workspace_id = $1 AND id = $2` → returns `true` if a row was deleted (rowCount === 1), `false` if not found (drives 404). Workspace scope in the WHERE clause prevents cross-tenant delete.
- Invariant: every query scoped by `workspace_id` (Baseline invariant for pg impl).

#### Pseudo-code / Signatures
```pseudocode
interface ConnectionsRepository:
  list(workspaceId: string): Promise<Connection[]>
  delete(workspaceId: string, id: string): Promise<boolean>   -- true iff a row was removed
```

#### Tasks
1. Add `list`/`delete` to the interface.
2. Implement in the in-memory impl (filter the Map by workspace; `store.delete(id)` guarded by ownership).
3. Implement the pg queries (parameterized, workspace-scoped).

#### TDD
```
RED:  connections_store_list_returns_only_this_workspace() — create 2 connections in ws A + 1 in ws B; expect list(A).length === 2 and none from B
RED:  connections_store_delete_removes_and_returns_true() — create then delete → expect true; get() → undefined
RED:  connections_store_delete_unknown_returns_false() — delete a non-existent id → expect false
RED:  connections_store_delete_is_workspace_scoped() — delete(wsB, connFromWsA) → expect false AND the row still exists
GREEN: implement list/delete in both impls
REFACTOR: extract the `owned()` guard reuse if duplicated — else None expected
VERIFY: pnpm --filter @usetheo/rag-api test:integration -- connections-store
```

#### Concurrency tests
(none — single-threaded). The delete-vs-sync race is exercised at the route level in T0.2 via `claimForSync` status, not in the plain repo methods.

#### Acceptance Criteria
- [ ] `list` returns only the caller workspace's connections
- [ ] `delete` returns true on hit, false on miss, and is workspace-scoped
- [ ] Pass: coverage — `test:integration` ≥ 90% on changed files
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-api lint` exits 0 with zero warnings on changed files
- [ ] Pass: size — `connections-store.ts` ≤ 500 lines

#### DoD
- [ ] All RED tests pass GREEN
- [ ] `pnpm --filter @usetheo/rag-api typecheck` zero errors (both impls satisfy the interface)
- [ ] Lint: `pnpm --filter @usetheo/rag-api lint` exits 0

### T0.2 — Add list/get/delete routes in a new `connections.ts` handler

#### Objective
Expose `GET /v1/connectors` (list), `GET /v1/connectors/:id` (get), `DELETE /v1/connectors/:id` (delete) — per-verb scoped, workspace-isolated, 409 on delete-while-syncing (D4).

#### Why this step (action + reasoning)
1. **What:** create `handlers/connections.ts` with the three routes, mounted at the composition root.
2. **Why now:** the SDK/MCP surfaces (Phases 2-3) wrap these routes; they must exist first. New file per D1 (SRP + `connectors.ts` LoC budget).

#### Evidence
`connectors.ts:605` has `POST /:id/sync` but no list/get/delete (Baseline). `documents.ts` delete guards a cancellable state — the model for D4's 409-on-syncing.

#### Files to edit
```
packages/api/src/server/handlers/connections.ts (NEW) — 3 routes + reuse presentConnection
packages/api/src/server/handlers/connectors.ts — export presentConnection for reuse (or move it to a shared presenter)
packages/api/src/server/app.ts — mount registerConnections(app, deps)
packages/api/src/server/handlers/connections.test.ts (NEW) — RED integration tests
```

#### Deep file dependency analysis
- `presentConnection` currently lives in `connectors.ts:88`; export it (or lift to a shared `connection-presenter.ts`) so `connections.ts` reuses it — DRY, one presenter.
- `app.ts` mounts handler groups; add `registerConnections`. Preserve existing per-verb scope guards + mount order.

#### Deep Dives
- `GET /v1/connectors` → `requireScopeOnPrincipal('rag:read')` → `connectionsRepo.list(ws)` → `{ items: connections.map(presentConnection) }` (or cursor page per Q2).
- `GET /v1/connectors/:id` → `rag:read` → `get` → 404 if undefined → `presentConnection`.
- `DELETE /v1/connectors/:id` → `rag:delete` → `get` → 404 if undefined → if `status === 'syncing'` return 409 `{ error: 'connection_syncing' }` (D4) → else `delete` → 204.
- Route ordering: `/v1/connectors/:id` must NOT shadow `/v1/connectors/{provider}/connect` — the connect routes are literal `/{provider}/connect`; `:id` is a single segment, `/{provider}/connect` is two segments → no collision, but assert in a test.

#### Pseudo-code / Signatures
```pseudocode
DELETE /v1/connectors/:id:
  conn = repo.get(ws, id); if !conn: return 404
  if conn.status == 'syncing': return 409 {error:'connection_syncing'}
  ok = repo.delete(ws, id); return ok ? 204 : 404
```

#### Tasks
1. Export/lift `presentConnection`.
2. Write `registerConnections(app, deps)` with the 3 routes.
3. Mount at the composition root.

#### TDD
```
RED:  GET /v1/connectors lists this workspace's connections (200 + items) — expect(res.status).toBe(200)
RED:  GET /v1/connectors/:id returns 200 for own, 404 for unknown/foreign
RED:  DELETE /v1/connectors/:id returns 204 then GET → 404
RED:  DELETE returns 409 when status='syncing' (D4) — expect(res.status).toBe(409)
RED:  route /connectors/:id does not shadow /connectors/dropbox/connect — POST connect still 201/503
RED:  GET/DELETE without scope → 403 (per-verb scope: rag:read / rag:delete)
GREEN: implement the handler + mount
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-api test:integration -- connections
```

#### Concurrency tests

(none — single-threaded). The D4 delete-vs-sync guard is verified deterministically: `delete_while_syncing_refused()` sets `status='syncing'` via `claimForSync`, then asserts DELETE → 409 and the row still exists. The production race window is closed by the DB-level status check, so a single-threaded test proves the guard.

#### Acceptance Criteria
- [ ] 3 routes return the documented status codes (200 list / 200|404 get / 204|404|409 delete), asserted by `pnpm --filter @usetheo/rag-api test:integration -- connections`
- [ ] Per-verb scopes enforced: a request lacking `rag:read`/`rag:delete` returns HTTP 403, asserted in `connections.test.ts`
- [ ] `:id` does not shadow `/{provider}/connect`
- [ ] Pass: coverage ≥ 90% on changed files; lint clean; `connections.ts` ≤ 500 lines

#### DoD
- [ ] All RED tests pass GREEN; `pnpm --filter @usetheo/rag-api typecheck` exits 0; lint exits 0
- [ ] CHANGELOG `[Unreleased] § Added` updated

---

## Phase 1: Core contract types (`@usetheo/rag/contract/connector`)

**Objective:** a wire `Connection` type + a per-provider `ConnectParams` discriminated union the SDK imports (DIP: SDK must not import server internals).

### T1.1 — Add `Connection` + `ConnectParams` contract

#### Objective
Author `packages/core/src/contract/connector/{connection,connect-params,index}.ts`: `Connection` (response) + `ConnectParams` (discriminated union on `provider`) as zod schemas + inferred types.

#### Why this step
1. **What:** add the contract types the SDK resource is typed against.
2. **Why now:** the SDK (Phase 2) imports `@usetheo/rag/contract/connector`; the type must exist. Placing it in core (not api) honors the DIP boundary — the SDK depends on the contract package, never on server code (Baseline: architecture boundaries).

#### Evidence
`packages/core/src/contract/document/create-document-params.ts` is the zod-schema + inferred-type pattern to copy. Server `ConnectBody` (`connectors.ts:41-60`) enumerates the per-provider fields the union encodes. `Connection` shape from `connections-store.ts:15-26`.

#### Files to edit
```
packages/core/src/contract/connector/connection.ts (NEW)
packages/core/src/contract/connector/connect-params.ts (NEW)
packages/core/src/contract/connector/index.ts (NEW)
packages/core/src/contract/connector/connect-params.test.ts (NEW) — RED
```

#### Deep file dependency analysis
- New files; export via the package's contract entrypoint mirroring how `contract/document` and `contract/webhook` are exposed (so `@usetheo/rag/contract/connector` resolves for the SDK).

#### Deep Dives
- `Connection` = `{ id, workspace_id, collection_id, provider_id, status, cursor: string|null, created_at }` (matches `presentConnection` output).
- `ConnectParams` discriminated union on `provider`:
  - `'google-drive'|'dropbox'|'gmail'|'box'|'zendesk'|'salesforce'|'microsoft-365'`: `{ collection_id, refresh_token }`
  - `'notion'`: `{ collection_id, token }`
  - `'github'`: `{ collection_id, token, repos: string[] }`
  - `'s3'`: `{ collection_id, access_key_id, secret_access_key, region, bucket, prefix?, session_token? }`
  - `'web'`: `{ collection_id, seed_url, max_depth?, max_pages? }`
  - `'slack'`: `{ collection_id, bot_token }`

#### Pseudo-code / Signatures
```pseudocode
ConnectParamsSchema = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal('dropbox'), collection_id: z.string().min(1), refresh_token: z.string().min(1) }),
  ... one arm per provider ...
])
type ConnectParams = z.infer<typeof ConnectParamsSchema>
```

#### Tasks
1. Write `connection.ts`, `connect-params.ts`, `index.ts`.
2. Export from the contract entrypoint.

#### TDD
```
RED:  connect_params_accepts_valid_dropbox() — parse({provider:'dropbox',collection_id:'c',refresh_token:'r'}) → success
RED:  connect_params_rejects_missing_refresh_for_oauth() — parse({provider:'dropbox',collection_id:'c'}) → expect(result.success).toBe(false)
RED:  connect_params_accepts_s3_static_creds() — parse s3 arm → success
RED:  connect_params_rejects_unknown_provider() — parse({provider:'ftp',...}) → failure
GREEN: implement schemas
REFACTOR: factor the shared oauth arm ({collection_id, refresh_token}) if it reduces duplication cleanly — else None
VERIFY: pnpm --filter @usetheo/rag test
```

#### Concurrency tests
(none — single-threaded). Pure zod schema, no shared state.

#### Acceptance Criteria
- [ ] `ConnectParamsSchema.safeParse` returns success for each provider's valid params and `success===false` for missing/invalid credential, asserted in `connect-params.test.ts`
- [ ] `@usetheo/rag/contract/connector` resolves from the SDK package
- [ ] Pass: coverage ≥ 90%; lint clean; each file ≤ 500 lines

#### DoD
- [ ] All RED tests pass GREEN; `pnpm --filter @usetheo/rag typecheck` exits 0

---

## Phase 2: SDK `connectors` resource

**Objective:** `client.connectors.{connect,sync,list,get,del}` typed against the contract, tested against the live handler.

### T2.1 — `Connectors` SDK resource + client wiring

#### Objective
Add `packages/sdk/src/resources/connectors.ts` (`APIResource` subclass) and wire `this.connectors` in `client.ts`.

#### Why this step
1. **What:** the typed SDK surface for connectors.
2. **Why now:** it is the headline gap (#97); depends on Phase 0 routes + Phase 1 types. Mirrors `webhooks.ts` (Baseline prior art).

#### Evidence
`packages/sdk/src/resources/webhooks.ts:1-33` is the resource template. `client.ts:112-121` is the wiring site.

#### Files to edit
```
packages/sdk/src/resources/connectors.ts (NEW)
packages/sdk/src/resources/connectors.test.ts (NEW) — RED
packages/sdk/src/client.ts — this.connectors = new Connectors(this)
```

#### Deep file dependency analysis
- `client.ts` wires 10 resources; add `connectors` (additive; no breaking change to the published client). Import `ConnectParams`/`Connection` from `@usetheo/rag/contract/connector`.

#### Deep Dives
- `connect(params: ConnectParams)`: `POST /v1/connectors/${params.provider}/connect` with body = params minus `provider` (the provider is in the path). Returns `Connection` (201).
- `sync(id)`: `POST /v1/connectors/${id}/sync` → 202.
- `list(query?)`: `getPage<Connection>('/v1/connectors', query)`.
- `get(id)`: `GET /v1/connectors/${id}`.
- `del(id)`: `DELETE /v1/connectors/${id}` → void (204).

#### Pseudo-code / Signatures
```pseudocode
class Connectors extends APIResource:
  connect(p: ConnectParams): Promise<Connection>
    const { provider, ...body } = p
    return this.client.post(`/v1/connectors/${provider}/connect`, { body })
  sync(id): Promise<void>   -> post(`/v1/connectors/${id}/sync`)
  list(q?): Promise<CursorPage<Connection>>  -> getPage('/v1/connectors', q)
  get(id): Promise<Connection>  -> get(`/v1/connectors/${id}`)
  del(id): Promise<void>  -> delete(`/v1/connectors/${id}`)
```

#### Tasks
1. Write the resource.
2. Wire into `client.ts`.

#### TDD (route-name + payload assertions vs live handler contract — "SDK review vs live handlers")
```
RED:  connect_posts_to_provider_path() — connect({provider:'dropbox',collection_id:'c',refresh_token:'r'}) → assert POST '/v1/connectors/dropbox/connect' with body {collection_id:'c',refresh_token:'r'} (no `provider` in body)
RED:  sync_posts_to_id_sync() — sync('conn_1') → assert POST '/v1/connectors/conn_1/sync'
RED:  list_gets_connectors() — list() → assert GET '/v1/connectors'
RED:  get_gets_by_id(); del_deletes_by_id()
GREEN: implement + wire
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-sdk test
```

#### Concurrency tests
(none — single-threaded).

#### Acceptance Criteria
- [ ] `client.connectors.{connect,sync,list,get,del}` resolve and `pnpm --filter @usetheo/rag-sdk typecheck` exits 0 against `ConnectParams`/`Connection`
- [ ] `connect` puts the provider in the PATH, not the body
- [ ] Pass: coverage ≥ 90%; lint clean; file ≤ 500 lines

#### DoD
- [ ] All RED tests pass GREEN; `pnpm --filter @usetheo/rag-sdk typecheck` exits 0; existing 10 resources unchanged

---

## Phase 3: MCP tools

**Objective:** `connect_source`, `sync_source`, `list_sources`, `get_analytics` tools, secret-safe.

### T3.1 — Add connector + analytics MCP tools

#### Objective
Register 4 new tools in `tools.ts` delegating to `client.connectors.*` and `client.analytics.*`, via `safeToolCall`; update `TOOL_NAMES` + drift guard.

#### Why this step
1. **What:** the MCP agent surface for connectors + analytics.
2. **Why now:** #97; depends on Phase 2 (SDK). Mirrors the existing tool shape.

#### Evidence
`tools.ts:12-18` (`TOOL_NAMES`), `:63-183` (registerTool + safeToolCall). `tools.test.ts` drift guard asserts the exact set. SDK `analytics` resource already exists (`client.ts:121`).

#### Files to edit
```
packages/mcp/src/tools.ts — 4 new registerTool calls + extend TOOL_NAMES
packages/mcp/src/tools.test.ts — update drift guard + new tool tests
```

#### Deep file dependency analysis
- `TOOL_NAMES` is imported by the drift-guard test; extending it forces the test update (intentional). New tools reuse `safeToolCall`/`ok`/`fail`.

#### Deep Dives
- `connect_source`: input `{ provider, collection_id, credential fields... }` → validate provider ∈ the 12 → `client.connectors.connect(...)` → `Connected {id} ({provider})`. Credential NEVER echoed (D3).
- `sync_source`: `{ connection_id }` → `client.connectors.sync(id)` → `Sync enqueued for {id}`.
- `list_sources`: `{ limit? }` → `client.connectors.list(...)` → formatted list.
- `get_analytics`: `{ }` → `client.analytics.retrieve?()` (match the SDK analytics method) → formatted KPI text.

#### Pseudo-code / Signatures
```pseudocode
registerTool('connect_source', { inputSchema: { provider, collection_id, refresh_token?, token?, bot_token?, ... } },
  async (args) => safeToolCall('connect_source', async () => {
     const c = await client.connectors.connect(mapArgsToConnectParams(args))  // never log args
     return `Connected ${c.id} (${c.provider_id}).`
  }))
```

#### Tasks
1. Add the 4 tools.
2. Extend `TOOL_NAMES`; update drift guard + add per-tool tests.

#### TDD
```
RED:  registers_exactly_the_canonical_tool_set() — updated: expect 9 tools (5 existing + 4 new)
RED:  connect_source_calls_sdk_connect_and_never_echoes_credential() — fake sdk; assert connectors.connect called with the provider params AND the result text does NOT contain the refresh_token value
RED:  sync_source_calls_sdk_sync()
RED:  list_sources_formats_list()
RED:  get_analytics_returns_kpis()
RED:  connect_source_maps_sdk_error_to_isError_without_leaking_secret() — reject with an error echoing a sentinel; assert isError && text excludes sentinel
GREEN: implement
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-mcp test
```

#### Concurrency tests
(none — single-threaded).

#### Acceptance Criteria
- [ ] 4 tools registered: `[...tools.keys()].length === 9` and the `TOOL_NAMES` drift-guard test passes
- [ ] Credential never appears in any tool result text (D3): the `connect_source` test asserts the result string excludes the `refresh_token` value
- [ ] Pass: coverage ≥ 90%; lint clean; `tools.ts` ≤ 500 lines

#### DoD
- [ ] All RED tests pass GREEN; `pnpm --filter @usetheo/rag-mcp typecheck` exits 0

---

## Phase 4: SDK document-lifecycle parity verification

**Objective:** confirm the SDK is a 1:1 mirror of `/v1/documents/*` (createRaw/createFromUrl/createFromFile/retry + chunks/elements); add a completeness test.

### T4.1 — Document-lifecycle mirror-completeness test

#### Objective
Add a test asserting the SDK exposes every `/v1/documents/*` verb + the chunks/elements resources; fill any gap found.

#### Why this step
1. **What:** verify (and complete if needed) SDK document parity.
2. **Why now:** DoD item 6. Baseline shows `documents.ts` already has createRaw/createFromUrl/createFromFile/retry and `client.ts` wires chunks+elements — so this is verification, and a regression guard.

#### Evidence
`packages/sdk/src/resources/documents.ts:18,22,32,48` (createRaw/createFromUrl/createFromFile/retry present); `client.ts:114-115` (chunks/elements wired).

#### Files to edit
```
packages/sdk/src/resources/documents.test.ts — add a mirror-completeness assertion (co-located; exists today)
```

#### Deep file dependency analysis
- Additive test; no production change unless a gap is found (then add the missing method mirroring the API route).

#### Deep Dives
- Assert the presence + route of: `createRaw` → POST /v1/documents/raw; `createFromUrl` → /url; `createFromFile` → POST /v1/documents (multipart); `retry` → /:id/retry; `client.chunks.listForDocument` (GET /:doc_id/chunks); `client.elements.listForDocument` (GET /:doc_id/elements). If any is absent, add it.

#### Pseudo-code / Signatures
```pseudocode
test: for each expected [method, verb, path] → assert the resource calls client.<verb>(path)
```

#### Tasks
1. Write the completeness test; add any missing method.

#### TDD
```
RED:  sdk_documents_mirror_covers_url_file_raw_retry() — assert each method posts/gets the expected path
RED:  sdk_exposes_chunks_and_elements_for_a_document() — assert client.chunks + client.elements list-by-document routes
GREEN: (verify green; add missing method only if RED fails for a real gap)
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-sdk test
```

#### Concurrency tests
(none — single-threaded).

#### Acceptance Criteria
- [ ] A test asserts each `/v1/documents/*` verb + chunks/elements maps to an SDK method, run by `pnpm --filter @usetheo/rag-sdk test`
- [ ] Pass: lint clean

#### DoD
- [ ] Test green (parity confirmed); any gap filled

---

## Phase 5: Dogfood parity proof

**Objective:** drive connectors via `ctx.sdk` + `ctx.mcp` (not only fetch) and prove MCP analytics + SDK doc-lifecycle; `DOGFOOD_PASS`; secrets never in evidence.

### T5.1 — Extend s010 (sdk+mcp) + new s014 (analytics + doc-lifecycle)

#### Objective
Extend `s010-connectors` to exercise connect/list/sync/delete via `ctx.sdk` AND `ctx.mcp`; add `s014-mcp-analytics-doc` for `ctx.mcp.get_analytics` + the SDK document lifecycle; assert no secret appears in the evidence.

#### Why this step
1. **What:** the parity proof (DoD item 7) — the whole milestone's Goal metric.
2. **Why now:** last, depends on Phases 2-4. This is the "eat your own cooking" gate.

#### Evidence
`packages/api/dogfood/scenarios/s010-connectors/scenario.ts:1-46` (HTTP fail-closed today); `_helpers/scenario-context.ts` provides `ctx.sdk`/`ctx.mcp`; `dogfood-run-golden-rule.md § 4` (WARN-only, but DOGFOOD_PASS is the target).

#### Files to edit
```
packages/api/dogfood/scenarios/s010-connectors/scenario.ts — add sdk+mcp connect/list/sync/delete sub-cases
packages/api/dogfood/scenarios/s014-mcp-analytics-doc/scenario.ts (NEW) — mcp get_analytics + sdk doc lifecycle
```

#### Deep file dependency analysis
- s010 keeps its HTTP fail-closed sub-cases (Baseline invariant) and adds `ctx.sdk.connectors.*` + `ctx.mcp.callTool('connect_source'|'list_sources'|'sync_source', …)` sub-cases; adaptive to the vault-configured state (201/503) like the existing HTTP sub-cases.
- s014 drives `ctx.mcp.callTool('get_analytics', {})` and the SDK document lifecycle (seed via sdk.documents.createRaw → poll → chunks/elements).

#### Deep Dives
- Secret-scan: after the run, assert the persisted evidence files do NOT contain the fake `refresh_token` used (D3 gate). The runner already redacts; the scenario adds an explicit assertion.
- Adaptive: connect via sdk/mcp accepts `{201, 503}` (vault) like the HTTP path.

#### Pseudo-code / Signatures
```pseudocode
s010 additions:
  sdk_connect = await ctx.sdk.connectors.connect({provider:'dropbox',collection_id,refresh_token:'fake'}).then(()=>201).catch(e=>e.status)
  assert sdk_connect in {201, 503}
  sdk_list = await ctx.sdk.connectors.list(); assert Array.isArray(sdk_list.items)
  mcp_connect = await ctx.mcp.callTool('connect_source', {...}); assert !mcp_connect.isError || status in {503}
```

#### Tasks
1. Extend s010 with sdk+mcp sub-cases.
2. Write s014.

#### TDD (dogfood scenarios are executable evidence; the "test" is the run)
```
RED:  running dogfood-run BEFORE implementing the tools → s010 sdk/mcp sub-cases fail (tools/resource absent)
GREEN: with Phases 2-3 done → s010 + s014 pass
REFACTOR: None expected
VERIFY: THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api dogfood-run  (expect DOGFOOD_PASS)
```

#### Concurrency tests
(none — single-threaded). Sequential dogfood scenarios.

#### Failure scenarios (external I/O) — see the plan-level § Failure scenarios

#### Acceptance Criteria
- [ ] s010 drives connect/list/sync/delete via `ctx.sdk` AND `ctx.mcp`
- [ ] s014 asserts MCP `get_analytics` + SDK doc lifecycle
- [ ] Evidence files contain NO secret (D3 scan)
- [ ] `dogfood-run` → `DOGFOOD_PASS`

#### DoD
- [ ] `DOGFOOD_PASS` on real Postgres; CHANGELOG updated

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | API has no list/get/delete for connections | T0.1, T0.2 | repo methods + 3 routes (new handler) |
| 2 | SDK has no `connectors` resource (#97) | T1.1, T2.1 | contract types + `client.connectors.*` |
| 3 | MCP has no connector tool (#97) | T3.1 | connect_source/sync_source/list_sources |
| 4 | MCP has no analytics tool | T3.1 | get_analytics tool |
| 5 | SDK document-lifecycle parity unproven | T4.1 | mirror-completeness test (+ fill gaps) |
| 6 | No dogfood proof of SDK/MCP connector parity | T5.1 | s010 via sdk+mcp + s014; DOGFOOD_PASS |
| 7 | Credential leakage risk on the new surfaces | T3.1 (safeToolCall), T5.1 (secret-scan) | D3 conduit + evidence scan |

**Coverage: 7/7 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected (per `rules/architecture.md`) — `connectors.ts` not grown; new files ≤ 500 LoC
- [ ] CHANGELOG.md updated under `[Unreleased]`
- [ ] Backward compatibility preserved — the published SDK client gains `connectors` additively; existing 10 resources + 5 MCP tools unchanged
- [ ] Plan-specific: `DOGFOOD_PASS` with s010 (sdk+mcp) + s014; no secret in evidence
- [ ] Runtime-metric proof — the dogfood run is the integration workload proving the wiring fires (connect/list/sync/delete round-trip DB)
- [ ] Plan archived after `/review` = READY_TO_MERGE + PR merged

## Failure scenarios (external I/O)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `postgres:connections` (DB) | delete a non-existent / foreign-workspace id | integration test issues DELETE with a bogus/foreign id | `repo.delete` returns false → route 404; no cross-tenant delete |
| `connectors vault` (server) | `CONNECTOR_VAULT_KEY` unset (fail-closed) | dogfood runs without the vault key | connect returns 503 (`connector_vault_unconfigured`); SDK/MCP surface the 503 as a typed error, never a crash — s010 asserts `{201,503}` |
| `connectors provider OAuth` (HTTP) | invalid/expired refresh_token at sync | connect with a fake token then sync | sync enqueues; the worker marks the connection `error`/`expired` (existing behavior) — NOT this milestone's surface; s010 only asserts the enqueue (202) path |
| `postgres:connections` (DB) | delete while `status='syncing'` (TOCTOU) | set status=syncing via claimForSync, then DELETE | 409 `connection_syncing`; row preserved (D4) |

## Final Phase: Integration Validation (MANDATORY)

Runs after all phases. The plan is NOT done until:

- [ ] `pnpm -r test` + `pnpm -r typecheck` + `pnpm -r lint` all green
- [ ] `THEORAG_PG_URI=… pnpm --filter @usetheo/rag-api dogfood-run` → `DOGFOOD_PASS` (13→14 scenarios; s010 extended)
- [ ] `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}
- [ ] Evidence secret-scan clean
- [ ] `/review` = READY_TO_MERGE
