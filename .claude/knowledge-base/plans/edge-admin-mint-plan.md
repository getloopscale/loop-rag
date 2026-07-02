---
slug: edge-admin-mint
milestone_id: M12
roadmap: ROADMAP-edge-integration.md
created_at: 2026-07-01
goal: Add a scope-gated `POST /v1/admin/keys` mint (plus GET/DELETE/rotate) that issues `rag_live_*` keys bound to `{workspace_id, scopes}` pinned to role member (user_id=null), with anti-escalation on rag:platform-admin/foreign-workspace and a single-use bootstrap token — verified by a green scope×verb+anti-escalation+bootstrap suite and `pnpm -r test`/`typecheck`/`lint`.
---

# Plan: Admin mint surface (`POST /v1/admin/keys`) — M12 (edge-integration)

> **v1.1** (2026-07-01) — absorbed `/edge-case-plan` EC-1 MUST FIX: GET/DELETE/rotate (T4.2) apply the SAME
> foreign-workspace anti-escalation as POST (`?workspace_id` override requires `rag:platform-admin`) —
> closes a cross-tenant IDOR on the admin surface. EC-2 (rotate 404 before mint) + EC-3 (empty/unknown
> scopes) folded into TDD; EC-4 (bootstrap needs a pool) documented. See
> `.claude/knowledge-base/reviews/edge-admin-mint-plan-edge-cases-2026-07-01.md`.
>
> **v1.0** (2026-07-01) — from blueprint `.claude/knowledge-base/discoveries/blueprints/edge-admin-mint-blueprint.md` (SHIPPABLE 99.7).

## Goal

Add a scope-gated `POST /v1/admin/keys` mint surface (+ `GET`/`DELETE`/`:id/rotate`) that issues
`rag_live_*` keys bound to `{workspace_id, scopes}` pinned to role `member` (`user_id=null`), enforces
anti-escalation (minting `rag:platform-admin` or a foreign `workspace_id` requires the caller hold
`rag:platform-admin`), and supports a single-use `THEORAG_ADMIN_BOOTSTRAP_TOKEN` for the first admin key —
verified by a green mint / role-pin-403 / anti-escalation / rotate-revoke / bootstrap-single-use suite plus
`pnpm -r test`/`typecheck`/`lint`.

## Context

ROADMAP-edge-integration.md § M12 (deps M10+M11, merged) adds the per-tenant key-mint endpoint the
theo-cloud broker (M14) calls. The DISCOVER cycle produced
`.claude/knowledge-base/discoveries/blueprints/edge-admin-mint-blueprint.md` (SHIPPABLE 99.7), which
resolved: copy theo-memory `handlers/admin-keys.ts` + `auth/bootstrap-token.ts` (Rule 9, `memory:`→`rag:`,
`tenant_id='self'`→`workspace_id`); pin role=member via `user_id=null` (the M10/M11 role-join default);
anti-escalation on two axes; single-use bootstrap via a new `admin_bootstrap` table (migration 0011) with
consume-first; rotate = revoke-old + mint-new (no `expires_at`). This plan implements the blueprint's 6
Recommendations. Decisions resolved upstream (blueprint ADRs D1–D3).

## Baseline Context

### Files that will be touched

| File | LoC today | Role |
|---|---|---|
| `packages/core/src/infrastructure/db/schema.ts` | ~445 | Add `admin_bootstrap` pgTable |
| `packages/core/src/infrastructure/db/migrations/0011_*.sql` (NEW) | 0 | `CREATE TABLE admin_bootstrap` + seed row |
| `packages/core/src/infrastructure/db/admin-bootstrap-schema.test.ts` (NEW) | 0 | schema shape test |
| `packages/api/src/server/auth/bootstrap-store.ts` (NEW) | 0 | `isBootstrapAllowed` / `consumeBootstrap` (copy theo-memory) |
| `packages/api/src/server/auth/bootstrap-store.test.ts` (NEW) | 0 | consume-first single-flip test |
| `packages/api/src/server/store/api-keys-store.ts` | ~130 | Add `mint` to `ApiKeysRepository`; `ApiKeyPublic.scopes`; in-mem impl |
| `packages/api/src/server/store/api-keys-store-pg.ts` | ~95 | PG `mint` (workspace upsert + user_id=null + scopes); persist scopes in list |
| `packages/api/src/server/store/api-keys-store.test.ts` | — | mint persists scopes + user_id=null |
| `packages/api/src/server/auth/api-key-pg-verifier.ts` | ~95 | Bootstrap-token bridge → synthetic platform-admin Principal |
| `packages/api/src/server/handlers/admin-keys.ts` (NEW) | 0 | POST/GET/DELETE/rotate + validation + anti-escalation + consume-first |
| `packages/api/src/server/app.ts` | ~530 | `registerAdminKeysRoutes(app, …)` |
| `packages/api/tests/contract/admin-mint.contract.test.ts` (NEW) | 0 | mint / role-pin-403 / anti-escalation / rotate / bootstrap |

### Reference (read-only) — verified

| Reference | path:line | Proves |
|---|---|---|
| Mint + anti-escalation to copy | `theo-memory/packages/api/src/server/handlers/admin-keys.ts:76,224-244` | `PRIVILEGED_MINT_SCOPES` + role guard |
| Bootstrap single-use to copy | `theo-memory/packages/api/src/server/auth/bootstrap-token.ts` | `isBootstrapAllowed`/`markConsumedTx` |
| Existing api_keys store | `packages/api/src/server/store/api-keys-store.ts:53-64` | `CreateApiKeyInput`/`ApiKeysRepository` to extend |
| PG INSERT | `packages/api/src/server/store/api-keys-store-pg.ts:48-62` | where `mint` INSERT + upsert land |
| Role-join default (member) | `packages/api/src/server/auth/api-key-pg-verifier.ts:48-64` | `user_id=null` → role `member` |
| Legacy-key bridge (mirror) | `packages/api/src/server/auth/api-key-pg-verifier.ts:82-88` | the bridge pattern the bootstrap bridge copies |
| Scope guard (M11) | `packages/api/src/server/middleware/auth.ts` | `requireScopeOnPrincipal('rag:admin')` |

### Current callers / dependents — verified

- `registerApiKeysRoutes` (`app.ts:435`) is the existing role-gated surface — UNCHANGED. `registerAdminKeysRoutes` is a NEW sibling registered after `bearerAuth` (`app.ts:418`).
- The pg-verifier role-join (`api-key-pg-verifier.ts:48-64`) already resolves `null` user_id → `member` (M10/M11 tests). The mint relies on this.
- `resolveAuthVerifier` (`api-key-pg-verifier.ts:29`) composes the api-key + legacy verifiers; the bootstrap bridge is added here.

### Domain glossary

| Term | Definition |
|---|---|
| `rag_live_*` | The minted per-tenant key prefix (Stripe-shape); hash stored, raw returned once. |
| role pin | Minted key binds `user_id=null` → role-join miss → role `member` (never admin/owner). |
| anti-escalation | Minting `rag:platform-admin` OR a foreign `workspace_id` requires the caller to hold `rag:platform-admin`. |
| bootstrap single-use | `admin_bootstrap.consumed` flag; the bootstrap token mints exactly one admin key, then 403. |
| consume-first | Flip `consumed` BEFORE minting → prevents the double-mint race (one flip wins). |

### Architecture boundaries affected

- Auth + handlers are API-layer (`.claude/rules/architecture.md`); `admin_bootstrap` is a core schema change. The mint goes through the DIP `ApiKeysRepository` (in-mem for unit, PG for integration). The bootstrap bridge lives at the composition root (`resolveAuthVerifier`), not in domain code. No layer inversion.

## Prior Art & Related Work

- Internal blueprint `.claude/knowledge-base/discoveries/blueprints/edge-admin-mint-blueprint.md` (design source; 4 corners + 3 ADRs).
- Reference: theo-memory Model-B `admin-keys.ts` + `bootstrap-token.ts` — copied (Rule 9).
- In-repo precedent: the M10 `api_keys.scopes` column + the M11 `requireScopeOnPrincipal` guard + the legacy-key bridge (`api-key-pg-verifier.ts:82-88`) are the exact patterns extended here; the non-destructive `cache_epoch`/`workspace_id` migrations are the additive-table precedent.

## ADRs

### D1 — Copy theo-memory's mint + anti-escalation (prefix/tenancy swap); rotate = revoke+mint

**Decision:** copy createKeyHandler scope-validation + `PRIVILEGED_MINT_SCOPES` anti-escalation (`memory:`→`rag:`, `tenant_id='self'`→`workspace_id`); rotate revokes old + mints new (no grace window/`expires_at`/lineage).

**Rationale:** the anti-escalation is security-critical + production-validated (#77); re-deriving invites drift (Rule 9). Grace-window rotation needs an `expires_at` column theo-rag lacks — YAGNI for the broker's revoke+re-mint need.

**Alternatives considered:** full lineage/grace port (rejected — YAGNI, no column); a generic RBAC engine (rejected — one edge).

### D2 — Role=member pinned via `user_id=null` (reuse the role-join default)

**Decision:** the `mint` store method sets `user_id=null` unconditionally; the pg-verifier role-join miss yields `member`.

**Rationale:** reuses the existing tested default (KISS) — no new `role` column, no membership row. A minted key is structurally incapable of `requireRole('admin')`. The existing `/v1/api_keys` create is untouched (SRP).

**Alternatives considered:** store an explicit `role` on api_keys (rejected — duplicates `workspace_users`); bind to a synthetic member user (rejected — extra row, same effect as null).

### D3 — Single-use bootstrap via `admin_bootstrap` + consume-first

**Decision:** new `admin_bootstrap(id=1, consumed, consumed_at)` table (migration 0011, seeded); verifier bridge resolves the bootstrap token to a synthetic platform-admin Principal while `isBootstrapAllowed`; handler consumes BEFORE minting.

**Rationale:** consume-first prevents the double-mint race (the security-critical property); the explicit flag honors the DoD's "single-use" literally (copy theo-memory). Consume-first keeps the repository tx-free; the trade-off (burn-on-mint-failure) is a documented operator reset.

**Alternatives considered:** atomic INSERT+flip tx (rejected — threads a tx through the repository for a rare one-shot op); stateless "no admin key yet" gate (rejected — deviates from theo-memory, reopens on revoke).

## Dependencies

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale | Why |
|---|---|---|---|---|
| (none) | — | — | `rag_live_*` via `node:crypto` randomBytes; hashing via existing `hashApiKey`; scopes via existing `drizzle-orm` JSONB; `timingSafeEqual` via `node:crypto`. | Zero new runtime dependency. |

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `drizzle-orm` | (existing) | npm | `admin_bootstrap` table + mint INSERT + workspace upsert |
| `pg` | (existing) | npm | bootstrap store + mint run on the existing pool |

## Dependency Graph

```
Phase 1 (admin_bootstrap table + migration 0011 + bootstrap-store) ──┐ (schema + pure store)
Phase 2 (ApiKeysRepository.mint + ApiKeyPublic.scopes) ──────────────┤ (store; parallel with P1)
        ↓                                                             │
Phase 3 (verifier bridge: bootstrap token → platform-admin Principal)┤ (needs P1 store)
        ↓                                                             │
Phase 4 (admin-keys.ts handler + app.ts wiring) ─────────────────────┤ (needs P2+P3)
        ↓                                                             │
Phase 5 (Integration Validation) ────────────────────────────────────┘ (needs all)
```

## Phase 1 — `admin_bootstrap` table + bootstrap store

### T1.1 — Add `admin_bootstrap` table + migration 0011 + `bootstrap-store.ts`

#### Why this step
Single-use bootstrap needs a persisted consumed flag; copying theo-memory's `bootstrap-token.ts` (Rule 9) gives the proven `isBootstrapAllowed`/consume-first `consumeBootstrap` with the single-flip guard. Reasoning: the `UPDATE … WHERE id=1 AND consumed=false RETURNING id` is what makes consume atomic-enough to prevent the double-mint race without a tx.

#### Files to edit
- `packages/core/src/infrastructure/db/schema.ts` (add table); `migrations/0011_*.sql` (generated + seed); `packages/api/src/server/auth/bootstrap-store.ts` (NEW) + `bootstrap-store.test.ts` (NEW); `admin-bootstrap-schema.test.ts` (NEW).

#### Deep file dependency analysis
`admin_bootstrap = pgTable('admin_bootstrap', { id: integer('id').primaryKey(), consumed: boolean('consumed').notNull().default(false), consumed_at: timestamp('consumed_at', {withTimezone:true}) })`. `pnpm --filter @usetheo/rag db:generate` → `0011_*.sql`; append `INSERT INTO admin_bootstrap (id, consumed) VALUES (1, false) ON CONFLICT DO NOTHING;`. `bootstrap-store.ts`: `isBootstrapAllowed(pool)` (SELECT consumed; row.consumed===false), `consumeBootstrap(pool)` (UPDATE … RETURNING id → boolean). Consumed by Phase 3 bridge + Phase 4 handler.

#### TDD
RED: `admin_bootstrap_schema_has_consumed_and_consumed_at`; `bootstrap_store_allowed_when_row_false`; `bootstrap_store_consume_flips_once_returns_true_then_false` (consume twice → true then false — the single-flip guard). GREEN: add table + store (copy theo-memory). REFACTOR: none.

#### Concurrency tests
Consume-first single-flip — a **concurrent test** issues two `consumeBootstrap` calls (simulating two racing bootstrap mints) and asserts exactly ONE returns `true`, the other `false`. The `UPDATE … WHERE id=1 AND consumed=false RETURNING id` is a compare-and-set that makes the flip atomic at the DB, so two concurrent connections cannot both flip. This is the race-aware invariant that a single-threaded happy-path test would miss.

#### Acceptance criteria
- `admin_bootstrap` schema test asserts `consumed` (notNull, default false) + `consumed_at` (nullable); `consumeBootstrap` returns `true` on first call, `false` on second (single-flip); `0011_*.sql` generated + seeds row 1.

#### DoD
`pnpm --filter @usetheo/rag test` + `@usetheo/rag-api test` green for the new tests; typecheck Done.

## Phase 2 — `ApiKeysRepository.mint` + `ApiKeyPublic.scopes`

### T2.1 — Add `mint` (user_id=null + scopes + workspace upsert) to the store

#### Why this step
The mint must persist explicit scopes and pin `user_id=null` (the role=member anti-escalation, EC-1); the PG path must ensure the target workspace row exists (EC-2 FK) for a not-yet-seeded tenant. Reasoning: a distinct `mint` method keeps the existing `/v1/api_keys` create untouched (SRP) and makes the `user_id=null` pin explicit and un-bypassable.

#### Files to edit
- `packages/api/src/server/store/api-keys-store.ts` (interface + in-mem + `ApiKeyPublic.scopes`); `api-keys-store-pg.ts` (PG mint + upsert); `api-keys-store.test.ts`.

#### Deep file dependency analysis
Add `mint(workspaceId, input: { name: string; scopes: readonly string[] }): Promise<CreateApiKeyResult>`. Raw = `rag_live_${randomBytes(32).toString('base64url')}`. In-mem: push row `{workspace_id, user_id: null, key_hash, name, scopes, ...}`. PG: `INSERT INTO workspaces (id) VALUES ($ws) ON CONFLICT (id) DO NOTHING` then insert api_keys with `user_id: null, scopes`. `ApiKeyPublic` gains `readonly scopes: readonly string[] | null`; `redact`/`mapToPublic` include it; `list` returns scopes.

#### TDD
RED: `mint_binds_user_id_null` (in-mem row.user_id === null); `mint_persists_scopes` (row.scopes === input.scopes); `mint_raw_key_has_rag_live_prefix`; `mint_key_appears_in_list_with_scopes`. GREEN: implement mint. REFACTOR: none.

#### Concurrency tests
(none — single-threaded) — a store insert returning a value object.

#### Acceptance criteria
- `mint` returns `raw_key` starting `rag_live_`; the persisted row has `user_id === null` and `scopes` equal to the input; the key is listable with its scopes.

#### DoD
`pnpm --filter @usetheo/rag-api test` green; typecheck Done.

## Phase 3 — Bootstrap verifier bridge

### T3.1 — Resolve the bootstrap token to a synthetic platform-admin Principal (while allowed)

#### Why this step
The bootstrap token is not a real api_key, so `bearerAuth` would 401 it; the bridge (mirroring the legacy-key bridge) resolves it to a synthetic `rag:platform-admin` Principal ONLY while `isBootstrapAllowed`, so the first admin key can be minted. Reasoning: gating the synthetic principal on `isBootstrapAllowed` means once consumed, the token stops authenticating (401) — defense in depth beyond the handler's consume check.

#### Files to edit
- `packages/api/src/server/auth/api-key-pg-verifier.ts` (bridge); `api-key-pg-verifier` test (or admin-mint contract covers it).

#### Deep file dependency analysis
In `resolveAuthVerifier`, read `THEORAG_ADMIN_BOOTSTRAP_TOKEN` from env. In `resolvePrincipal`: after the api-key + legacy paths miss, if the token `timingSafeEqual`-matches the bootstrap token (length-guarded) AND `await isBootstrapAllowed(pool)` → return `{ workspaceId: DEFAULT_WORKSPACE_ID, userId: BOOTSTRAP_SUBJECT, role: 'member', scopes: ['rag:platform-admin'] }`. Export `BOOTSTRAP_SUBJECT` sentinel. Only queries the DB when the token matches the env value.

#### TDD
RED: `bootstrap_token_resolves_platform_admin_principal_when_allowed`; `bootstrap_token_resolves_null_when_consumed` (isBootstrapAllowed false → null → 401); `non_bootstrap_token_does_not_query_bootstrap` (a normal miss returns null without the bootstrap branch). GREEN: add the bridge. REFACTOR: none.

#### Concurrency tests
(none — single-threaded) — the verifier resolves one request at a time; the double-mint race is handled by consume-first in Phase 4, not here.

#### Acceptance criteria
- With `admin_bootstrap.consumed=false` + the env token set, the bootstrap token resolves a Principal with `scopes: ['rag:platform-admin']` + `userId === BOOTSTRAP_SUBJECT`; with `consumed=true`, it resolves `null`.

#### DoD
`pnpm --filter @usetheo/rag-api test` green; typecheck Done.

## Phase 4 — `admin-keys.ts` handler + wiring

### T4.1 — `POST /v1/admin/keys` mint with validation + anti-escalation + consume-first bootstrap

#### Why this step
This is the broker's entry point; it must validate scopes, enforce anti-escalation on both axes, pin role=member (via the mint's user_id=null), and consume the bootstrap first. Reasoning: consume-first guarantees no double-mint; requiring `body.workspace_id` for bootstrap (EC-3) prevents the first key silently binding to `default`.

#### Files to edit
- `packages/api/src/server/handlers/admin-keys.ts` (NEW); `app.ts` (register); `admin-mint.contract.test.ts` (NEW).

#### Deep file dependency analysis
`registerAdminKeysRoutes(app, { apiKeysRepo, pool })`. `POST /v1/admin/keys` under `requireScopeOnPrincipal('rag:admin')`. Body `{name, workspace_id?, scopes[]}`; validate `scopes ⊆ VALID_SCOPES` (else 422), dedupe. `target_ws = body.workspace_id ?? principal.workspaceId`. Anti-escalation: `target_ws !== principal.workspaceId` OR `scopes.includes('rag:platform-admin')` ⇒ require `scopeSatisfies(principal.scopes,'rag:platform-admin')` (else 403). If `principal.userId === BOOTSTRAP_SUBJECT`: require `body.workspace_id` (else 422); `await consumeBootstrap(pool)` → false ⇒ 403 `bootstrap_already_consumed`. Then `apiKeysRepo.mint(target_ws, {name, scopes})` → 201 raw once.

#### TDD
RED: `mint_returns_rag_live_once_with_scopes`; `minted_key_403_on_api_keys_and_members` (role-pin); `rag_admin_cannot_mint_platform_admin_403` + `rag_admin_cannot_mint_foreign_workspace_403` + `platform_admin_can_mint_both_201` (anti-escalation); `unknown_scope_422_lists_offender` + `empty_scopes_201_zero_access` (EC-3); `bootstrap_mints_once_then_403` + `bootstrap_without_workspace_id_422`. GREEN: implement handler + register. REFACTOR: none.

#### Concurrency tests
Double-mint race — a **concurrent test** issues two bootstrap `POST /v1/admin/keys` requests; consume-first means only the first `consumeBootstrap` returns true (mints), the second gets 403 `bootstrap_already_consumed`. Asserts the handler honors the single-flip invariant proven in T1.1 (no double-mint under concurrent bootstrap).

### T4.2 — `GET` / `DELETE` / `:id/rotate` admin key routes

#### Why this step
The broker needs to list, revoke, and rotate per-tenant keys; rotate = revoke-old + mint-new (no grace window). Reasoning: all under `rag:admin`, tenant-scoped so a foreign id → 404; rotate returns the new raw key once.

#### Files to edit
- `packages/api/src/server/handlers/admin-keys.ts`; `admin-mint.contract.test.ts`.

#### Deep file dependency analysis
All three resolve `target_ws = query.workspace_id ?? principal.workspaceId` and apply the SAME foreign-workspace anti-escalation as POST (EC-1): `target_ws !== principal.workspaceId ⇒ require scopeSatisfies(principal.scopes,'rag:platform-admin')` (else 403) — closes a cross-tenant IDOR. `GET /v1/admin/keys` (`rag:admin`) → `apiKeysRepo.list(target_ws)` (redacted + scopes). `DELETE /v1/admin/keys/:id` → `apiKeysRepo.revoke(target_ws, id)` (404 on miss). `POST /v1/admin/keys/:id/rotate` → read old key's scopes from `list(target_ws)`; **404 BEFORE minting** if the id is unknown/foreign (EC-2 — never mint an orphan); else revoke old + `mint` new with the same scopes; return new raw once. All carry `requireScopeOnPrincipal('rag:admin')`.

#### TDD
RED: `list_returns_tenant_keys_with_scopes`; `delete_foreign_id_404`; `rotate_revokes_old_and_returns_new_raw_with_same_scopes`; `rotate_unknown_id_404_no_new_key` (EC-2); `rag_admin_foreign_workspace_query_403` (EC-1 — a `rag:admin` key with `?workspace_id=other` → 403; own → 200). GREEN: implement. REFACTOR: none.

#### Concurrency tests
(none — single-threaded) — sequential list/revoke/rotate over the store.

#### Acceptance criteria
- `GET` lists tenant keys incl. scopes; a `rag:admin` key with `?workspace_id` != its own → 403 (only platform-admin crosses tenants); `DELETE`/`rotate` of a foreign/unknown id → 404 (rotate mints nothing); `rotate` marks the old key revoked and returns a new `rag_live_*` carrying the same scopes; all 4 admin routes carry `requireScopeOnPrincipal('rag:admin')` (M11 completeness passes them).

#### DoD
`pnpm --filter @usetheo/rag-api test` green; typecheck Done; lint 0.

## Phase 5 — Integration Validation

### T5.1 — Full-chain gates + migration apply

#### Why this step
Prove the mint surface compiles, all guards + anti-escalation hold, the new routes pass M11 completeness, and no existing suite regressed. Reasoning: a new route family + a verifier bridge can accidentally break auth for existing routes — the full suite + completeness catch it.

#### Files to edit
- (none new) — runs `pnpm -r test`/`typecheck`/`lint`; migration applies in the env-gated integration suite.

#### Failure-scenarios chaos pass
See `## Failure scenarios` — the mint INSERT + bootstrap UPDATE run on the existing pool; a DB error surfaces as a typed 500 (never a partial mint that also consumed silently — consume-first means a burned token, documented). The completeness test asserts the new routes are scope-gated.

#### Concurrency tests
(none — single-threaded) — the integration gate runs the suite; the double-mint race is covered by the T1.1 + T4.1 concurrent tests. No new shared mutable state is introduced here.

#### Acceptance criteria
- `pnpm -r test` + `typecheck` + `lint` green; the M11 router-completeness test still passes (new `/v1/admin/keys*` routes carry `rag:admin` guard); `/deps-audit` PASS (0 new dep); CHANGELOG updated; `run_validation.py` exit 0; `/code-quality` ∉ {FAIL_HARD, INVALID}.

#### DoD
Full chain green; CHANGELOG `[Unreleased]` has the M12 entry.

## Coverage Matrix

| DoD item (ROADMAP M12) | Task(s) |
|---|---|
| `POST /v1/admin/keys` (auth `rag:admin`) mints `rag_live_*` for `{workspace_id, scopes}`; returned once | T2.1, T4.1 |
| Minted key role=member → 403 on `/v1/api_keys` + `/v1/members` | T2.1 (user_id=null), T4.1 (test) |
| Anti-escalation: minting `rag:platform-admin` requires holding it; rag:admin cannot | T4.1 |
| `/rotate` + `/revoke` + `GET /v1/admin/keys`; single-use bootstrap token | T4.1, T4.2, T1.1, T3.1 |
| `pnpm -r test`/typecheck/lint green; CHANGELOG; `/review` READY_TO_MERGE | T5.1 |

**Coverage: 5/5 DoD items mapped (100%).**

## Failure scenarios

- **DB unavailable during mint (`api_keys` INSERT):** the drizzle INSERT rejects → the handler returns a typed 500 (`mint_failed`); no key is issued. Reproduced by a stub repo whose `mint` rejects → assert 500, no partial state.
- **Bootstrap `consumeBootstrap` UPDATE fails (DB down):** consume-first means the flag flip is attempted first; if it throws, the mint is NOT reached → no key, token not burned (the UPDATE didn't commit). Reproduced by a stub whose `consumeBootstrap` rejects → assert 500/503, `admin_bootstrap` unchanged.
- **Bootstrap consumed between allow-check and mint (race):** two concurrent bootstrap mints — `consumeBootstrap` single-flip: the first returns true (mints), the second returns false → 403 `bootstrap_already_consumed`. No double-mint. Reproduced by a second bootstrap POST after the first (T4.1 concurrency test).
- **Foreign-workspace mint FK (not-yet-seeded tenant):** PG `mint` upserts `workspaces(id) ON CONFLICT DO NOTHING` before the api_keys INSERT → no FK violation. Reproduced in the env-gated integration suite.

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Minted key inherits admin/owner (escalation) if bound to a real member | HIGH | `mint` binds `user_id=null` unconditionally (D2) → role-join miss → member; T4.1 asserts 403 on `/v1/api_keys` + `/v1/members` | paulohenriquevn |
| A `rag:admin` key mints `rag:platform-admin` or cross-workspace (escalation) | HIGH | two anti-escalation guards (D1) require the caller hold `rag:platform-admin`; T4.1 asserts 403 for both axes | paulohenriquevn |
| Bootstrap token left enabled / re-usable | MEDIUM | single-use `admin_bootstrap.consumed` + consume-first (D3); second use → 403; documented operator reset | paulohenriquevn |
| Bootstrap consume-first burns the token on a mint failure | LOW | documented reset (`UPDATE admin_bootstrap SET consumed=false`); consume-first chosen because never-double-mint > never-burn | paulohenriquevn |

## Unresolved Questions

(none — every decision is resolved at plan time: the mint contract + anti-escalation (D1), role-pin (D2),
and bootstrap single-use (D3) are locked by the blueprint. Deferred items — fail-closed mode (M13), the
broker (M14) — are named milestones, not open questions.)

## Global Definition of Done

Per `.claude/rules/testing.md` + `.claude/rules/architecture.md` + ROADMAP M12 DoD: all 5 Coverage-Matrix
items delivered; `pnpm -r test`/`typecheck`/`lint` green; `/deps-audit` PASS (0 new dep); CHANGELOG updated;
the mint / role-pin-403 / anti-escalation / rotate-revoke / bootstrap-single-use tests green; the M11
completeness test still green; `/code-quality` ∉ {FAIL_HARD, INVALID}; `/review` = READY_TO_MERGE. File-size
budget 500 LoC per file.

## Final Phase: Integration Validation

T5.1 is the integration gate — the plan is NOT complete until `pnpm -r test`/`typecheck`/`lint` pass, the
`0011` migration applies, and the M11 completeness test still green-lights every route (the new admin
routes included). A new ungated admin route or a broken existing-route auth means the gate fails.
