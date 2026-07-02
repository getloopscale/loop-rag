# Discovery Plan: Scopes foundation (`Principal.scopes` + `rag:` hierarchy) — M10 (edge-integration)

> **Version 1.1** (2026-07-01 — absorbed `/discover-edge-cases`: EC-1 MUST FIX — `Principal` has SIX
> construction sites (adding a REQUIRED `scopes` makes typecheck enumerate them): `auth-verifier.ts:40`
> (interface), `api-key-verifier.ts:58`, `api-key-pg-verifier.ts` (lookup+map), `bearer-verifier.ts:57`
> (legacy), `middleware/auth.ts:31` (getPrincipal default), `middleware/auth.ts:85-87` (dev-mode default).
> EC-2 MUST FIX — next migration is `0010_*.sql` via `pnpm db:generate` (0009 is last; never hand-number).
> EC-3/EC-4 SHOULD TEST — nullable-tolerant read must NOT widen an explicitly-limited key + every
> construction site gets the RIGHT scope set (none grants admin implicitly). EC-5 — two-axis (role+scope)
> model documented; do not copy theo-memory's `@see` plan-path docstring.)
>
> **Version 1.0** — Investigate how theo-memory (the Model-B reference implementation) shapes its API-key
> **scopes model** — the `scope-hierarchy.ts` (`SCOPE_IMPLIES` + `scopeSatisfies`), how `Principal.scopes`
> is resolved from the key row, the `theo_api_keys.scopes` column + its non-destructive migration/backfill —
> so M10's `/to-plan` can COPY it faithfully into theo-rag (Rule 9). theo-rag already has the parallel
> `roleSatisfies` precedent + a DIP `AuthVerifier`; this is additive.

**Slug:** `edge-scopes-foundation`
**Owner:** paulohenriquevn
**Created:** 2026-07-01
**Time budget:** 1.5h (theo-memory scope model 0.75h; theo-rag current auth surface 0.5h; migration/backfill 0.25h)

## Context

ROADMAP-edge-integration.md § M10 opens the platform-edge integration: theo-rag needs a `rag:` scopes model
(`Principal.scopes` + a `scopeSatisfies` hierarchy) before any per-verb enforcement (M11), mint (M12), or edge
proof (M18) can exist. theo-rag today resolves a `Principal{workspaceId, userId, role}` with **no scopes**
(`packages/api/src/server/auth/auth-verifier.ts:40-45`), and its `api_keys` table has **no scopes column**
(`packages/core/src/infrastructure/db/schema.ts:95-109`). The reference is theo-memory's Model-B slice-1
(`theo-memory/packages/api/src/server/auth/scope-hierarchy.ts`), which theo-rag copies (Rule 9). The design is
mostly settled by the ROADMAP DoD; discovery pins the EXACT reference shapes + the non-destructive migration
strategy so `/to-plan` has zero ambiguity. Boundaries: `.claude/rules/architecture.md` (auth is API-layer, DIP
`AuthVerifier`); `.claude/rules/testing.md` (the scope×verb + backfill invariants need unit tests).

## Objective

Let M10's `/to-plan` decide, with cited reference shapes: the `rag:` scope vocabulary + the `SCOPE_IMPLIES`
edges (`rag:platform-admin ⊇ rag:admin` ONLY); the `scopeSatisfies` signature; where `Principal.scopes` is
populated in the verifier chain (`ApiKeyRecord` → `resolvePrincipal`); the `api_keys.scopes` JSONB column shape
+ the non-destructive nullable→backfill→nullable-tolerant-read migration; and the `RAG_DATA_SCOPES` backfill
const (excludes admin scopes) applied to legacy DB keys + the `THEORAG_API_KEY` env path.

- [ ] All research questions answered with citations
- [ ] Cross-cutting comparison (theo-memory scope model vs theo-rag's existing `roleSatisfies`/`Principal`)
- [ ] ≥ 1 concrete decision proposal per question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `theo-memory` (sibling reference — NOT under references/) | `packages/api/src/server/auth/{scope-hierarchy,api-key-verifier}.ts`, the `theo_api_keys` scopes migration | The Model-B slice-1 scope model theo-rag copies |
| (in-repo) theo-rag | `packages/api/src/server/auth/{auth-verifier,api-key-verifier,api-key-pg-verifier,bearer-verifier}.ts`, `packages/core/src/infrastructure/db/schema.ts` (api_keys) | The exact integration points M10 extends |

### Out-of-Scope (explicit)

| Item | Why excluded |
|---|---|
| `requireScopeOnPrincipal` middleware + per-verb route mounting | M11 (per-verb enforcement) — M10 is only the model + resolution |
| `POST /v1/admin/keys` mint + anti-escalation | M12 |
| `THEORAG_REQUIRE_CREDENTIAL` fail-closed | M13 |
| theo-cloud broker + edge wiring | M14/M15 (sibling repos) |
| Any project NOT theo-memory or in-repo | Cross-Project Rule |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** theo-memory scope model 0.75h; theo-rag current auth surface 0.5h; migration/backfill 0.25h.

**Rationale:** the reference is ~33 lines (`scope-hierarchy.ts`); the theo-rag verifier chain is 4 small files; the migration mirrors the existing non-destructive `cache_epoch`/`workspace_id` precedents.

**Stop condition — per question:** reference path unreadable after 2 retries → BLOCKED, continue. Never fabricate (Rule 3).

### D2 — Copy theo-memory verbatim where the shape is proven (Rule 9)

**Decision:** `scope-hierarchy.ts` (`SCOPE_IMPLIES` + `scopeSatisfies`) is copied verbatim with the `memory:` → `rag:` prefix swap; do NOT re-derive the hierarchy or the satisfies algorithm.

**Rationale:** theo-memory's version is validated in production (Model-B #77); re-deriving invites drift. The ONLY delta is the scope prefix + the backfill const.

**Alternatives considered:** a generic scope engine (rejected — YAGNI, one implication edge); a role-only model (rejected — the edge broker mints scope-limited keys, roles alone can't express `read`-only).

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A | Fase B | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | What is theo-memory's exact `SCOPE_IMPLIES` + `scopeSatisfies` shape, and how does it map to `rag:`? | techniques | `theo-memory` | Read `packages/api/src/server/auth/scope-hierarchy.ts` | Capture the `SCOPE_IMPLIES` record + the `scopeSatisfies(granted, required)` algorithm; swap `memory:`→`rag:` | The `rag:` scope-hierarchy proposal, verbatim-with-prefix, with citation |
| Q2 | What is theo-rag's current `Principal` + ALL its construction sites, and exactly where does `scopes` get populated? | techniques | in-repo | Read `auth-verifier.ts` (`Principal`), `api-key-verifier.ts` (`ApiKeyRecord`+`resolvePrincipal`), `api-key-pg-verifier.ts` (lookup), `bearer-verifier.ts` (legacy), `middleware/auth.ts` (getPrincipal + dev-mode default) | Enumerate ALL SIX `Principal`-construction sites (EC-1) + `ApiKeyRecord.scopes` + the SELECT/row-map; `scopes` stays REQUIRED (typecheck enumerates) | The exact 6-site add-point list, with citations |
| Q3 | How is the `api_keys.scopes` column shaped + migrated non-destructively, and what backfill set do legacy/dev keys resolve to? | techniques | in-repo, `theo-memory` | Read `schema.ts` api_keys (95-109) + the existing non-destructive migrations (`cache_epoch`, `workspace_id` backfill) + `bearer-verifier.ts` + `api-key-pg-verifier.ts` legacy bridge (78-88) | Decide JSONB `string[]` nullable → backfill → nullable-tolerant read; `RAG_DATA_SCOPES = ['rag:read','rag:write','rag:delete']` (excl. admin); legacy `THEORAG_API_KEY` + dev-default + NULL DB rows → `RAG_DATA_SCOPES` | The column DDL + non-destructive migration + `RAG_DATA_SCOPES` backfill + legacy/dev resolution, with citations |
| Q4 | How is the scope model unit-tested (platform-admin-not-data + backfill + no-widen + per-site scope set)? | tests | in-repo, `theo-memory` | Read theo-memory's `scope-hierarchy.test.ts` (exists) + theo-rag's existing auth unit tests | Test set: `scopeSatisfies` truth table; `rag:platform-admin` does NOT satisfy data scopes; NULL→`RAG_DATA_SCOPES`; **EC-3 non-null `['rag:read']` stays `['rag:read']` (no widen)**; **EC-4 legacy + dev-default → `RAG_DATA_SCOPES`, none grants admin implicitly** | The test plan, with citations |
| Q5 | Are there new dependencies? (expected: none — `node:crypto` + drizzle already present) | deps | in-repo | Read `api-key-verifier.ts` imports + package.json | Confirm zero new deps (scopes are strings; JSONB via existing drizzle) | deps-audit seed: zero new dep |
| Q6 | How does the drizzle migration get generated + applied in theo-rag (the `db:generate` flow)? | tools | in-repo | Read `packages/core/package.json` scripts + the migrations dir | Confirm `pnpm db:generate` emits the next `0010_*.sql` (EC-2 — never hand-number) | the migration-generation step, with citation |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q4 | Covered |
| Dependencies | Q5 | Covered |
| Tools | Q6 | Covered |
| Techniques | Q1, Q2, Q3 | Covered |

**Coverage: 4/4 corners covered (100%)** — techniques 3 (hierarchy, verifier-sites, migration+backfill), tests 1, deps 1, tools 1. Question count: 6 (≤ 15, ≤ 3 per corner).

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | the cited file exists + is readable | Mark Qx BLOCKED, continue |
| After answering Qx | section has ≥ 1 citation | Re-iterate Qx (1 retry) |
| Q3 specifically | the migration is NON-destructive (nullable→backfill, no data loss) | Re-iterate Q3 to record the non-destructive path |
| Before promising complete | all 4 corners populated + the 6 Principal-construction sites enumerated | Refuse promise, continue |

## Acceptance Criteria

- [ ] All 6 questions answered OR BLOCKED with reason
- [ ] Every citation resolves (theo-memory sibling paths or in-repo)
- [ ] Blueprint has: `rag:` scope-hierarchy, the 4-file verifier add-points, the non-destructive migration + backfill, the test plan
- [ ] ≥ 1 ADR (expected: copy-theo-memory; RAG_DATA_SCOPES excludes admin; nullable-tolerant read)
- [ ] `/discover-confidence` ≥ SHIPPABLE_WITH_CAVEATS

## Global Definition of Done

Per `.claude/rules/discover-blueprint-golden-rule.md`: 4 coverage corners populated, zero fabricated `knowledge-base/references/` citations, ≥ 1 ADR.
