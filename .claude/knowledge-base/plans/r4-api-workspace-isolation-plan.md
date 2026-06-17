---
slug: r4-api-workspace-isolation
created_at: 2026-06-17
goal: Close the IDOR gap by scoping every /v1 object to the workspace resolved from the API key, so the server drops LOOPKNOWLEDGE_ACK_NO_AUTH and is multi-tenant-safe.
---

# Plan — Workspace Isolation (Slice 1)

Implements the grill `r4-api-documents-tenancy-and-authz` (verdict READY_FOR_PLAN)
and the pattern in `discoveries/blueprints/workspace-isolation-pattern.md`.

## Goal

Every `/v1/*` object (collection, document, chunk, webhook endpoint, retrieval,
answer) is owned by a **workspace**. A request's workspace is resolved from its
API key (`Principal{workspaceId}`). Cross-workspace access returns **404**. The
legacy single `LOOPKNOWLEDGE_API_KEY` maps to a `"default"` workspace (compat). The
`LOOPKNOWLEDGE_ACK_NO_AUTH` boot guard is removed because the IDOR is closed.

**Measurable success:** a request with workspace A's key that GETs/PATCHes/DELETEs
an object created by workspace B receives 404; existing single-key deployments
keep working unchanged.

## Baseline Context (current state)

| File | LoC | Role |
|---|---|---|
| `packages/api/src/server/auth/auth-verifier.ts` | ~20 | `AuthVerifier.verify(token): Promise<boolean>` — NO principal |
| `packages/api/src/server/auth/bearer-verifier.ts` | ~55 | `BearerAuthVerifier` reads `LOOPKNOWLEDGE_API_KEY` |
| `packages/api/src/server/auth/middleware.ts` | ~70 | `bearerAuth` middleware; sets nothing on context |
| `packages/api/src/server/app.ts` | ~230 | composition root; mounts `bearerAuth` on `/v1/*` |
| `packages/api/src/server.ts` | ~190 | boot; `LOOPKNOWLEDGE_ACK_NO_AUTH=1` guard at ~L80 |
| `packages/api/src/server/store/collections-store.ts` | — | `CollectionsRepository` (create/get/list/update/delete) + in-memory |
| `.../store/collections-store-pg.ts` | — | PG impl |
| `.../store/documents-store.ts` | — | `DocumentsRepository` (+ checkContentHash/checkIdempotencyKey/deleteAtomic) |
| `.../store/documents-store-pg.ts` | — | PG impl |
| `.../store/chunks-store.ts` | — | `ChunksRepository` (getById/deleteByDocumentId) |
| `.../store/webhook-endpoints-store.ts` | — | `WebhookEndpointsRepository` |
| `packages/core/src/infrastructure/db/schema.ts` | ~240 | Drizzle schema; `collections.name` is GLOBALLY unique (must become per-workspace) |
| `.../db/migrations/000{0,1,2}_*.sql` | — | existing migrations; add `0003` |

Glossary: **workspace** = tenant boundary; **Principal** = `{ workspaceId }`
resolved from a request credential; **anchor** = `collections` (cascade root).

## Dependencies

No new runtime dependencies. Uses existing `pg`, `drizzle-orm`, `drizzle-kit`,
`node:crypto` (SHA-256 for key hashing — already used by webhook signing). Rule 9
respected: no reinvented crypto/ORM. `drizzle-kit generate` produces the migration.

## Coverage Matrix (goal claim → phase)

| Goal claim | Phase |
|---|---|
| workspaces + api_keys tables exist; workspace_id on collections/documents/webhook_endpoints | P1 |
| collection name unique per-workspace (not global) | P1 |
| existing rows backfilled to "default" workspace | P1 |
| API key resolves to Principal{workspaceId}; revoked key → 401 | P2 |
| legacy LOOPKNOWLEDGE_API_KEY → "default" workspace | P2 |
| middleware injects Principal into request context | P2 |
| every repository method scoped by workspaceId (mandatory param) | P3 |
| handlers pass principal.workspaceId; create takes workspace from Principal not body | P4 |
| cross-workspace GET/PATCH/DELETE → 404 | P4 |
| LOOPKNOWLEDGE_ACK_NO_AUTH guard removed; dev → "default" workspace | P5 |
| IDOR regression tests (404 across resources) | P6 |

## Phases

### Phase 1 — Schema + migration

**Why this step:** isolation needs a column to scope by; the anchor + denormalized
columns and the per-workspace name uniqueness are the foundation everything else
depends on.

Tasks:
- T1.1 Add `workspaces (id text pk, name text unique, created_at)` to schema.
- T1.2 Add `api_keys (id text pk, workspace_id fk→workspaces, key_hash text unique, name text, created_at, revoked_at nullable, last_used_at nullable)`.
- T1.3 Add `workspace_id text` (FK→workspaces) to `collections`, `documents`, `webhook_endpoints`.
- T1.4 Change `collections` uniqueness from `name` to composite `(workspace_id, name)`.
- T1.5 `drizzle-kit generate` → `0003_*.sql`; hand-augment with: create `"default"` workspace row, backfill `workspace_id = 'default'` on all existing rows, then `SET NOT NULL`.

#### TDD
- `test`: schema snapshot/migration applies cleanly against a fresh PG (integration).
- `test`: after migration, an existing collection has `workspace_id = 'default'`.
- `test`: two workspaces can each have a collection named `"docs"` (composite unique holds; global unique gone).

### Phase 2 — Principal + AuthVerifier

**Why this step:** the whole design hinges on auth resolving *who* (workspace),
not *valid yes/no*. This is the identity backbone.

Tasks:
- T2.1 New `Principal { workspaceId: string }` type; widen `AuthVerifier` to `resolvePrincipal(token): Promise<Principal | null>` (null = reject). Keep a thin `verify` adapter only if needed for back-compat tests.
- T2.2 `BearerAuthVerifier` (legacy): when token matches `LOOPKNOWLEDGE_API_KEY`, resolve `{ workspaceId: 'default' }`; else null. Constant-time compare retained.
- T2.3 New `ApiKeyAuthVerifier` (pool-backed): `resolvePrincipal` = SHA-256 the token, `SELECT workspace_id FROM api_keys WHERE key_hash=$1 AND revoked_at IS NULL`; update `last_used_at` async (fire-and-forget). null when no row.
- T2.4 `middleware.ts`: on success, `c.set('principal', principal)`; on null → 401. Auth-exempt paths (healthz, openapi.json) unchanged. When NO verifier and NO `LOOPKNOWLEDGE_API_KEY` and NO pool → inject `{ workspaceId: 'default' }` (dev mode) and continue.

#### TDD
- `test`: valid legacy key → Principal{workspaceId:'default'}.
- `test`: api_keys row (hash match, not revoked) → Principal with its workspace_id.
- `test`: revoked key (revoked_at set) → null → 401.
- `test`: unknown key → null → 401.
- `test`: dev mode (no key configured) → Principal{'default'} injected, request proceeds.

### Phase 3 — Repository scoping (mandatory workspaceId)

**Why this step:** app-level scoping is the enforcement mechanism; making
`workspaceId` mandatory turns "forgot the filter" into a compile error.

Tasks (each: in-memory + PG impl):
- T3.1 `CollectionsRepository`: add `workspaceId` as first param to `create/get/list/update/delete`. PG: `WHERE workspace_id=$ws`. create stamps `workspace_id` from param.
- T3.2 `DocumentsRepository`: same for `create/get/list/update/delete/checkContentHash/checkIdempotencyKey/deleteAtomic`. Denormalize `workspace_id` on insert.
- T3.3 `ChunksRepository`: `getById/deleteByDocumentId` take `workspaceId`; scope via join to document's workspace.
- T3.4 `WebhookEndpointsRepository`: scope create/get/list/update/delete + `listActive` by workspace.

#### TDD
- `test` (per repo, in-memory + PG integration): `get(wsA, idOwnedByWsB)` → undefined/null.
- `test`: `list(wsA)` returns only wsA rows.
- `test`: `create(wsA, ...)` stamps `workspace_id=wsA`.
- `test`: chunk `getById(wsA, chunkOfWsBDoc)` → null.

### Phase 4 — Handler wiring + 404 contract

**Why this step:** the handlers are the boundary that must read the Principal and
translate "not in my workspace" into a 404, and must take workspace from the
Principal — never the request body.

Tasks:
- T4.1 Each handler reads `c.get('principal').workspaceId`, passes it to repo calls.
- T4.2 GET/PATCH/DELETE by id: repo returns undefined for cross-workspace → existing `notFound` 404 path (already returns 404 on undefined — verify it covers the cross-ws case).
- T4.3 POST create: `workspace_id` comes from Principal; reject/ignore any `workspace_id` in body.
- T4.4 Retrievals + answers handlers: scope the collection lookup + retriever by workspace.

#### TDD (contract tests)
- `test`: wsA key GET /v1/collections/{wsB-collection-id} → 404.
- `test`: wsA key DELETE /v1/documents/{wsB-doc-id} → 404.
- `test`: wsA key GET /v1/documents (list) → only wsA docs.
- `test`: POST /v1/collections with `workspace_id:'other'` in body → created under wsA, not 'other'.

### Phase 5 — Remove ACK_NO_AUTH guard + composition root

**Why this step:** the guard existed solely because authz was absent; with
enforcement wired, it is dead and misleading.

Tasks:
- T5.1 `app.ts`: mount a `requirePrincipal` middleware after `bearerAuth` that guarantees `c.get('principal')` is set (dev → default). Wire `ApiKeyAuthVerifier` when pool present, else `BearerAuthVerifier` when `LOOPKNOWLEDGE_API_KEY` set, else dev-default.
- T5.2 `server.ts`: delete the `LOOPKNOWLEDGE_ACK_NO_AUTH` refuse-to-boot block.

#### TDD
- `test`: app boots without `LOOPKNOWLEDGE_ACK_NO_AUTH` and serves /v1/healthz.
- `test`: `/v1/*` without auth header in non-dev (key configured) → 401.

### Phase 6 — IDOR regression suite + CHANGELOG

**Why this step:** the audit's IDOR is the exact failure mode; a dedicated
cross-workspace test file is the regression guard.

Tasks:
- T6.1 `tests/contract/workspace-isolation.contract.test.ts`: seed 2 workspaces, assert 404/empty across collections, documents, chunks, webhooks.
- T6.2 CHANGELOG `[Unreleased] § Security` + `§ Added` entries.

## Failure scenarios (external I/O — Postgres)

- **DB unreachable during `resolvePrincipal`** → 503 (not 200, not 401); do not fail-open to a default workspace when a pool IS configured.
- **`api_keys` unique violation on key_hash** (duplicate key creation) → 409, never silently map to another workspace.
- **Migration backfill on a huge table** → batched or single transaction; document the lock window in the migration.
- **`last_used_at` async update fails** → swallow + log; never block the request.

## Test Plan

- Unit: AuthVerifier resolution (P2), repository scoping in-memory (P3).
- Integration (real PG): migration apply + backfill (P1), PG repo scoping (P3).
- Contract: handler 404 cross-workspace + list scoping (P4), IDOR suite (P6).
- Regression: full `pnpm --filter looprag-api test` + `looprag` green.

## Drawbacks & Risks

1. **Wide blast radius** — every repository signature changes; many call sites.
   Mitigation: mandatory param = compile error surfaces every missed site; phase
   commits keep each step green.
2. **Migration is destructive-adjacent** — adding NOT NULL after backfill on a
   live DB. Mitigation: nullable → backfill → NOT NULL ordering; documented lock.
3. **Dev-mode fail-open** — injecting `{'default'}` when no auth could mask a
   misconfig in prod. Mitigation: only fail-open when NO pool AND NO key; when a
   pool is configured, an unresolved key is 401/503, never default.
4. **Legacy-key bridge longevity** — `LOOPKNOWLEDGE_API_KEY`→default is a compat
   crutch. Mitigation: documented as deprecated-path; api_keys table is the
   forward path.

## Unresolved Questions

- Do retrievals/answers need `workspace_id` denormalized onto `chunks`/`embeddings`
  for vector-search performance, or is the join to documents acceptable at MVP
  scale? (Default: join; revisit if pgvector query plans regress.)
- Key creation/management endpoints (`POST /v1/api-keys`) — in this slice or a
  follow-up? (Default: out of scope here; keys seeded via migration/SQL for now;
  management API is a small follow-up.)

## Order

P1 → P2 → P3 → P4 → P5 → P6. Each phase ends green + atomic commit.
