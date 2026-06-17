---
slug: r4-api-workspace-members
created_at: 2026-06-17
goal: Add human members + roles (owner/admin/member) to workspaces, with role-gated API-key and member management endpoints, the API key carrying its member's role in the Principal.
---

# Plan — Workspace Members + Roles (Slice 2)

Implements grill `r4-api-workspace-members` (READY_FOR_PLAN). Builds on Slice 1
(`r4-api-workspace-isolation`).

## Goal

A workspace has **members** (users) with a **role** (`owner` > `admin` > `member`).
Each API key acts as a member; its role is resolved into the `Principal`. Only
`owner`/`admin` may manage API keys and members; RAG endpoints stay open to any
member. Legacy `LOOPKNOWLEDGE_API_KEY` → default workspace resolves to `owner`.

**Measurable success:** a `member`-role key gets **403** on `POST /v1/api_keys`
and `POST /v1/members`; an `owner`/`admin` key succeeds; cross-workspace member
ops return 404; existing single-key deployments keep working as `owner`.

## Baseline Context (current state, post-Slice-1)

| File | Role |
|---|---|
| `packages/core/src/infrastructure/db/schema.ts` | `workspaces`, `api_keys(workspace_id,key_hash,...)` — NO user/role |
| `packages/api/src/server/auth/auth-verifier.ts` | `Principal { workspaceId }`; `resolvePrincipal` |
| `.../auth/api-key-verifier.ts` | `ApiKeyAuthVerifier` (hash lookup → `{workspaceId}`) |
| `.../auth/api-key-pg-verifier.ts` | composition-root PG lookup + legacy bridge |
| `.../auth/middleware.ts` | injects Principal; `getPrincipal(c)` |
| `.../server/app.ts` | composition root; wires verifier + routes |

Glossary: **member** = a `users` row linked to a workspace via `workspace_users`;
**role** = `owner`/`admin`/`member`; **actor** = the API key, resolving to its
member's role.

## Dependencies

No new runtime deps. Reuses `drizzle-orm`, `pg`, `node:crypto`, `@paralleldrive/cuid2`.

## Coverage Matrix (goal claim → phase)

| Goal claim | Phase |
|---|---|
| users + workspace_users(role) tables; api_keys.user_id | P1 |
| default workspace seeded with an owner user + membership | P1 |
| Principal carries {workspaceId, userId, role}; resolve joins role | P2 |
| legacy LOOPKNOWLEDGE_API_KEY → owner | P2 |
| requireRole(min) authz helper | P2 |
| POST/GET/DELETE /v1/api_keys gated to owner/admin | P3 |
| GET/POST/DELETE/PATCH /v1/members gated to owner/admin | P4 |
| member-role key → 403 on admin ops; owner/admin → 200 | P5 |
| cross-workspace member/key ops → 404 | P5 |
| CHANGELOG + review | P6 |

## Phases

### P1 — Schema + migration

- T1.1 `users (id text pk, email text unique, name text, created_at)`.
- T1.2 `workspace_users (workspace_id fk, user_id fk, role text not null default 'member', created_at, PRIMARY KEY (workspace_id, user_id))`. Role constrained to owner/admin/member (check or app-level).
- T1.3 `api_keys` add `user_id text` (FK → users, nullable; the member the key acts as).
- T1.4 migration `0004`: seed a `default-owner` user + `workspace_users('default','default-owner','owner')`; backfill existing `api_keys.user_id = 'default-owner'`.

#### TDD
- migration applies; default workspace has an owner membership; existing api_keys → default-owner.

### P2 — Principal + role resolution

- T2.1 `Principal` → `{ workspaceId, userId, role }` with `WorkspaceRole` type.
- T2.2 `ApiKeyAuthVerifier`/lookup resolves `user_id` + the membership `role` (join api_keys→workspace_users); legacy bridge → `{default, 'default-owner', 'owner'}`. Dev mode → owner of default.
- T2.3 `requireRole(min: WorkspaceRole)` middleware/helper: 403 `insufficient_role` when `getPrincipal(c).role` rank < min.

#### TDD
- key of an admin member → role 'admin'; member → 'member'; revoked → 401.
- requireRole('admin') passes owner+admin, 403 for member.
- legacy key → role 'owner'.

### P3 — API-key management endpoints (role-gated)

- T3.1 `ApiKeysRepository` (in-memory + PG): `create(workspaceId, {name, userId, rawKeyHash})`, `list(workspaceId)`, `revoke(workspaceId, id)`.
- T3.2 `POST /v1/api_keys {name, user_id?}` → mint (generate random key, store hash, return raw ONCE); `GET /v1/api_keys` → list redacted; `DELETE /v1/api_keys/:id` → revoke. All `requireRole('admin')`. Cross-workspace key id → 404.

#### TDD (contract)
- member key → POST /v1/api_keys 403; admin → 201 returns raw once.
- GET lists only workspace keys (redacted, no hash).
- DELETE another workspace's key → 404.

### P4 — Member management endpoints (role-gated)

- T4.1 `MembersRepository` (in-memory + PG): `list(workspaceId)`, `addByEmail(workspaceId, email, role)` (create user if new), `setRole(workspaceId, userId, role)`, `remove(workspaceId, userId)`.
- T4.2 `GET /v1/members`, `POST /v1/members {email, role}`, `PATCH /v1/members/:user_id {role}`, `DELETE /v1/members/:user_id`. All `requireRole('admin')`. Invariants: cannot remove the last owner; cannot demote the last owner; cross-workspace member → 404.

#### TDD (contract)
- member key → POST /v1/members 403; admin → 201.
- removing the last owner → 409.
- cross-workspace member op → 404.

### P5 — Authz regression suite

- T5.1 `tests/contract/workspace-members.contract.test.ts`: owner/admin/member keys (3 principals via injected verifier); assert member is 403 on every admin op, owner/admin 200; cross-workspace 404; RAG endpoint (GET /v1/collections) is 200 for a plain member (role does NOT gate RAG).

### P6 — CHANGELOG + review

- T6.1 CHANGELOG `[Unreleased] § Added` member/role entry.
- T6.2 `/review` → READY_TO_MERGE.

## Failure scenarios (external I/O — Postgres)

- Role-join lookup fails (DB down) → 503 (do not fail-open to owner).
- Adding a member with an existing email in the workspace → 409 (idempotent-ish) not duplicate.
- Minting a key for a user_id not a member of the workspace → 422.

## Test Plan

- Unit: role-rank comparison, requireRole, resolvePrincipal role join (in-memory).
- Integration (PG): migration + repos.
- Contract: api_keys + members endpoints role-gating + 404 + the members regression suite.
- Regression: full api + core suites green.

## Drawbacks & Risks

1. **API-key-as-actor is a simplification** — roles attach to keys via their member,
   not a logged-in human. Acceptable for API-first; human login is Slice 3. Documented.
2. **Legacy key → owner is broad** — existing single-key deployments get full admin.
   Mitigation: that matches today's behavior (single key already does everything).
3. **`api_keys.user_id` nullable** — keys minted before a member existed. Mitigation:
   backfill to default-owner; new mints require a valid workspace member.

## Unresolved Questions

- Should `member`-role keys be allowed to mint keys for themselves? (Default: no —
  only owner/admin mint; revisit if self-service is needed.)
- Owner transfer flow (PATCH role to make someone else owner) — included as
  `PATCH /v1/members/:id`, but multi-owner vs single-owner policy: allow multiple
  owners; only block removing/demoting the LAST owner.

## Order

P1 → P2 → P3 → P4 → P5 → P6. Each phase ends green + atomic commit.
