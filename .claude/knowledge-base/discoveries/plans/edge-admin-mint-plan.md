# Discovery Plan: Admin mint surface (`POST /v1/admin/keys`) — M12 (edge-integration)

> **Version 1.1** (2026-07-01) — absorbed `/discover-edge-cases`: EC-1 MUST FIX — the mint binds
> `user_id=null` UNCONDITIONALLY (the role=member pin; never the caller's userId, else escalation); EC-2
> MUST FIX — PG mint upserts `workspaces(id) ON CONFLICT DO NOTHING` before the api_keys INSERT (FK for a
> not-yet-seeded tenant). EC-3/EC-4 fold into Q4 (bootstrap requires body.workspace_id; anti-escalation on
> BOTH foreign-ws + platform-admin-scope). EC-5/EC-6 documented (consume-first burns on mint-failure;
> bootstrap needs a pool; empty-scopes valid).
>
> **Version 1.0** (2026-07-01) — Investigate theo-memory's Model-B admin mint (`handlers/admin-keys.ts`
> createKeyHandler + role-pin + anti-escalation + `bootstrap-token.ts` single-use), map it to theo-rag's
> workspace model (`api_keys` + `workspace_users` role join), and decide the minimal correct design for a
> `POST /v1/admin/keys` that mints `rag_live_*` bound to `{workspace_id, scopes}` pinned to role `member`,
> with rotate/revoke + a single-use bootstrap-token path + anti-escalation on `rag:platform-admin`.

**Slug:** `edge-admin-mint`
**Owner:** paulohenriquevn
**Created:** 2026-07-01
**Time budget:** 1.5h (theo-memory admin-keys + bootstrap 0.6h; theo-rag api_keys store/schema 0.5h; role-pin + anti-escalation + bootstrap wiring 0.4h)

## Context

ROADMAP-edge-integration.md § M12 (deps M10, merged; M11 also merged) adds the per-tenant key-mint
endpoint the theo-cloud broker (M14) calls. theo-rag already has a role-gated `/v1/api_keys` management
surface (`handlers/api-keys.ts`) and the M10 `api_keys.scopes` column + M11 `requireScopeOnPrincipal`.
M12 adds a DISTINCT scope-gated `/v1/admin/keys` surface that mints `rag_live_*` keys carrying explicit
`scopes`, pinned to role `member` (so a minted data key can NEVER satisfy `requireRole('admin')`), with
anti-escalation (minting `rag:platform-admin` or minting for a foreign workspace requires the caller to
hold `rag:platform-admin`) and a single-use bootstrap token (`THEORAG_ADMIN_BOOTSTRAP_TOKEN`) to mint the
first admin credential. Reference: theo-memory `handlers/admin-keys.ts` + `auth/bootstrap-token.ts`
(single-tenant `tenant_id='self'` → theo-rag `workspace_id`). Boundaries: `.claude/rules/architecture.md`
(auth API-layer, DIP `ApiKeysRepository`), `.claude/rules/error-handling.md` (typed 403 anti-escalation),
`.claude/rules/testing.md`.

## Objective

Let M12's `/to-plan` decide, with cited reference shapes: (a) the `POST /v1/admin/keys` mint contract +
`rag_live_*` generation + scope validation; (b) the role-pin mechanism (`user_id = null` → the pg-verifier
role-join defaults to `member`, M10/M11 verified); (c) the anti-escalation guard (foreign workspace OR
`rag:platform-admin` scope requires the caller hold `rag:platform-admin`); (d) rotate/revoke/list; (e) the
single-use bootstrap path — a new `admin_bootstrap` table (migration 0011) + `isBootstrapAllowed`/`consume`
(copy theo-memory) + how the bootstrap token authenticates as a synthetic platform-admin Principal.

- [ ] All research questions answered with citations
- [ ] Cross-cutting comparison (theo-memory single-tenant `tenant_id='self'` vs theo-rag `workspace_id`)
- [ ] ≥ 1 concrete decision proposal per question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `theo-memory` (sibling reference) | `packages/api/src/server/handlers/admin-keys.ts`, `auth/bootstrap-token.ts`, `auth/scope-verifier.ts` | The Model-B mint + single-use bootstrap theo-rag copies |
| (in-repo) theo-rag | `handlers/api-keys.ts`, `store/api-keys-store{,-pg}.ts`, `auth/api-key-pg-verifier.ts` (bridge), `auth/scope-hierarchy.ts`, `middleware/auth.ts` (requireScopeOnPrincipal), `core/.../schema.ts` (api_keys + workspaces) | The exact integration points M12 extends |

### Out-of-Scope (explicit)

| Item | Why excluded |
|---|---|
| `THEORAG_REQUIRE_CREDENTIAL` fail-closed mode | M13 |
| theo-cloud broker / ForwardAuth / edge wiring | M14/M15 (sibling repos) |
| Key rotation grace windows / `expires_at` / lineage | YAGNI for M12 — theo-rag api_keys has no `expires_at`; rotate = revoke-old + mint-new (simplest correct) |
| Any project NOT theo-memory or in-repo | Cross-Project Rule |

## ADRs

### D1 — Time budget + stop conditions
**Decision:** theo-memory admin-keys + bootstrap 0.6h; theo-rag store/schema 0.5h; wiring 0.4h.
**Stop condition — per question:** reference path unreadable after 2 retries → BLOCKED, continue. Never fabricate (Rule 3).

### D2 — Copy theo-memory's mint + bootstrap shape (Rule 9); simplify rotate (no grace window)
**Decision:** copy the createKeyHandler anti-escalation + `bootstrap-token.ts` single-use pattern (`memory:`→`rag:`, `tenant_id='self'`→`workspace_id`); rotate = revoke-old + mint-new (theo-rag has no `expires_at`, so grace windows are YAGNI).
**Rationale:** the anti-escalation + single-use logic is security-critical and production-validated (#77); re-deriving invites drift. Grace-window rotation is theo-memory-specific (it has `expires_at`); theo-rag's simpler revoke+mint is sufficient for the broker.
**Alternatives considered:** full lineage/grace-window port (rejected — YAGNI, no `expires_at` column); a generic RBAC engine (rejected — one edge).

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A | Fase B | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | What is theo-memory's `createKeyHandler` mint contract + anti-escalation + role-pin, mapped to `rag:`/`workspace_id`? | techniques | `theo-memory` | Read `handlers/admin-keys.ts` createKeyHandler + PRIVILEGED_MINT_SCOPES + role guard | Capture: body `{name, workspace_id?, scopes[]}`; `rag_live_*` gen; role pinned via `user_id=null`; anti-escalation (foreign ws OR platform-admin scope ⇒ require caller holds platform-admin); scope validation set | The mint contract + guards, with citations |
| Q2 | How does theo-rag persist scopes + a role=`member` minted key, and what store/schema changes are needed? | techniques | in-repo | Read `store/api-keys-store{,-pg}.ts` create/INSERT + `api-key-pg-verifier.ts` role-join + schema api_keys(scopes M10) | Decide: add `mint(workspaceId,{name,scopes,userId:null})` to `ApiKeysRepository` (in-mem+PG) persisting `scopes` + `user_id=null` (role→member via M10/M11 default); PG ensures workspace row exists (upsert) for FK | The store/schema change list, with citations |
| Q3 | How is the single-use bootstrap token implemented + wired to authenticate as platform-admin? | techniques | `theo-memory`, in-repo | Read `auth/bootstrap-token.ts` (isBootstrapAllowed/markConsumed) + `scope-verifier.ts` bootstrap bypass + theo-rag `api-key-pg-verifier.ts` legacy bridge | Decide: migration 0011 `admin_bootstrap`(id=1,consumed,consumed_at) seeded; `bootstrap-store.ts` copy; verifier bridge: bootstrap token + isBootstrapAllowed → synthetic Principal {workspaceId:default, userId:BOOTSTRAP_SUBJECT, role:member, scopes:['rag:platform-admin']}; handler consumes BEFORE mint (consume-first prevents double-mint race) | The bootstrap table + store + bridge + consume-first, with citations |
| Q4 | How is the mint surface tested (role-pin 403, anti-escalation, rotate/revoke, bootstrap single-use, completeness)? | tests | in-repo, `theo-memory` | Read `api-keys.contract.test.ts` + theo-memory admin-keys tests | Test set: minted key→403 on `/v1/api_keys`+`/v1/members` (role=member); rag:admin caller CANNOT mint platform-admin (403); platform-admin caller CAN; rotate revokes old+returns new; bootstrap works once then 403; completeness sees `/v1/admin/keys` carrying `rag:admin` scope guard | The test plan, with citations |
| Q5 | New dependencies? (expected: none — node:crypto + drizzle) | deps | in-repo | Read imports | Confirm zero new deps | deps-audit seed: zero new dep |
| Q6 | How is migration 0011 generated + the bootstrap bridge wired without breaking M11 completeness? | tools | in-repo | Read `db:generate` flow + `api-key-pg-verifier.ts` composition + M11 completeness test allowlist | Confirm `pnpm db:generate`→`0011_*.sql`; `/v1/admin/keys` carries `requireScopeOnPrincipal('rag:admin')` (SCOPE_GUARD_MARKER) so the completeness test passes it with no allowlist change | migration + wiring step, with citation |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q4 | Covered |
| Dependencies | Q5 | Covered |
| Tools | Q6 | Covered |
| Techniques | Q1, Q2, Q3 | Covered |

**Coverage: 4/4 corners covered (100%)** — techniques 3 (mint contract, store/schema, bootstrap), tests 1, deps 1, tools 1. Question count: 6 (≤ 15, ≤ 3 per corner).

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | the cited file exists + is readable | Mark Qx BLOCKED, continue |
| After answering Qx | section has ≥ 1 citation | Re-iterate Qx (1 retry) |
| Q1 specifically | anti-escalation covers BOTH foreign-workspace AND platform-admin-scope | Re-iterate until both are captured |
| Q3 specifically | bootstrap is single-use (double-mint race prevented) | Re-iterate to record consume-first |
| Before promising complete | all 4 corners populated + mint contract + bootstrap design present | Refuse promise, continue |

## Acceptance Criteria

- [ ] All 6 questions answered OR BLOCKED with reason
- [ ] Every citation resolves (theo-memory sibling paths or in-repo)
- [ ] Blueprint has: mint contract, role-pin, anti-escalation, rotate/revoke, bootstrap single-use design, test plan
- [ ] ≥ 1 ADR (expected: copy-theo-memory; role-pin-via-null-user; consume-first bootstrap)
- [ ] `/discover-confidence` ≥ SHIPPABLE_WITH_CAVEATS

## Global Definition of Done

Per `.claude/rules/discover-blueprint-golden-rule.md`: 4 coverage corners populated, zero fabricated `knowledge-base/references/` citations, ≥ 1 ADR.
