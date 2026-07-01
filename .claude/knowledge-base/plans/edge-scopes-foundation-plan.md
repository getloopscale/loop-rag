---
slug: edge-scopes-foundation
milestone_id: M10
roadmap: ROADMAP-edge-integration.md
created_at: 2026-07-01
goal: Add a `rag:` scopes model — a required `Principal.scopes` populated at all 6 construction sites + a copied-from-theo-memory `scopeSatisfies` hierarchy + a non-destructive `api_keys.scopes` column — proven by a green `pnpm -r test`/`typecheck`/`lint` incl. the scopeSatisfies truth-table, platform-admin-not-data, backfill, and no-widen unit tests.
---

# Plan: Scopes foundation (`Principal.scopes` + `rag:` hierarchy) — M10 (edge-integration)

> **v1.1** (2026-07-01) — absorbed `/edge-case-plan` EC-1 MUST FIX: T3.1 row-map uses an `Array.isArray`
> guard (subsumes NULL-backfill AND coerces malformed non-array JSONB) + EC-2/EC-3 tests folded into T3.1's
> TDD. See `.claude/knowledge-base/reviews/edge-scopes-foundation-edge-cases-2026-07-01.md`.
>
> **v1.0** (2026-07-01) — from blueprint `.claude/knowledge-base/discoveries/blueprints/edge-scopes-foundation-blueprint.md` (SHIPPABLE 99.7).

## Goal

Add theo-rag's `rag:` scopes model — the prerequisite for the whole edge integration (M11 per-verb, M12
mint, M18 proof): a `scope-hierarchy.ts` copied verbatim from theo-memory (`SCOPE_IMPLIES` +
`scopeSatisfies`, prefix `memory:`→`rag:`), a REQUIRED `Principal.scopes: readonly string[]` populated at
all SIX construction sites, and a non-destructive nullable `api_keys.scopes` JSONB column whose default
(`RAG_DATA_SCOPES`, excl. admin) is supplied at resolve time (no backfill SQL) — proven by a green
`pnpm -r test`/`typecheck`/`lint` including the `scopeSatisfies` truth table, the platform-admin-does-NOT-satisfy-data-scope
negative test, the NULL→backfill test, and the no-widen test.

## Context

ROADMAP-edge-integration.md § M10 (the first milestone of the edge integration) closes invariant 3
(resolve a Principal with scopes). The DISCOVER cycle produced
`.claude/knowledge-base/discoveries/blueprints/edge-scopes-foundation-blueprint.md` (SHIPPABLE 99.7),
which resolved: the `rag:` scope-hierarchy is copied verbatim from
`theo-memory/packages/api/src/server/auth/scope-hierarchy.ts:17-32` (Rule 9); `Principal.scopes` is
REQUIRED so typecheck enumerates the six construction sites; the `api_keys.scopes` column is nullable +
the verifier reads `?? RAG_DATA_SCOPES` (no backfill SQL, non-destructive, no-widen for future limited
keys); zero new deps. This plan implements the blueprint's 6 Recommendations. Decisions resolved upstream
(blueprint ADRs D1–D3, re-expressed as this plan's ADRs).

## Baseline Context

### Files that will be touched

| File | LoC today | Role |
|---|---|---|
| `packages/api/src/server/auth/scope-hierarchy.ts` (NEW) | 0 | `SCOPE_IMPLIES` + `scopeSatisfies` (copy theo-memory) + `RAG_DATA_SCOPES` |
| `packages/api/src/server/auth/scope-hierarchy.test.ts` (NEW) | 0 | truth table + platform-admin-not-data negative + RAG_DATA_SCOPES exclusion |
| `packages/api/src/server/auth/auth-verifier.ts` | ~60 | Add `readonly scopes: readonly string[]` to `Principal` (line 40-45) |
| `packages/api/src/server/auth/api-key-verifier.ts` | ~64 | Add `scopes` to `ApiKeyRecord` (21-30); return `record.scopes` in `resolvePrincipal` (58) |
| `packages/api/src/server/auth/api-key-verifier.test.ts` (exists/NEW) | — | scopes in resolved Principal + no-widen |
| `packages/api/src/server/auth/api-key-pg-verifier.ts` | ~95 | SELECT `api_keys.scopes` (40-56); row-map `?? RAG_DATA_SCOPES` (60-66) |
| `packages/api/src/server/auth/bearer-verifier.ts` | ~60 | legacy path (57) → `scopes: RAG_DATA_SCOPES` |
| `packages/api/src/server/middleware/auth.ts` | ~120 | `getPrincipal` default (31) + dev-mode default (85-87) → `scopes: RAG_DATA_SCOPES` |
| `packages/core/src/infrastructure/db/schema.ts` | ~440 | Add `scopes: jsonb('scopes')` (nullable) to `api_keys` (line 95-109) |
| `packages/core/src/infrastructure/db/migrations/0010_*.sql` (NEW) | 0 | drizzle-generated `ADD COLUMN scopes jsonb` |
| `packages/api/src/server/auth/*.test.ts` (backfill/per-site) | — | NULL→backfill, legacy/dev → RAG_DATA_SCOPES, none-grants-admin |

### Reference (read-only) — verified

| Reference | path:line | Proves |
|---|---|---|
| Scope hierarchy to copy | `theo-memory/packages/api/src/server/auth/scope-hierarchy.ts:17-32` | `SCOPE_IMPLIES` + `scopeSatisfies` shape |
| Reference test to copy | `theo-memory/packages/api/src/server/auth/__tests__/scope-hierarchy.test.ts` | truth-table test shape |
| Role precedent (mirror) | `packages/api/src/server/auth/auth-verifier.ts:31-33` | `roleSatisfies` — the parallel this copies |
| Current Principal | `packages/api/src/server/auth/auth-verifier.ts:40-45` | `{workspaceId, userId, role}` — no scopes today |
| Current api_keys | `packages/core/src/infrastructure/db/schema.ts:95-109` | no scopes column today |

### Current callers / dependents — verified

- `Principal` is constructed at SIX sites (adding a REQUIRED field errors at each until updated): `api-key-verifier.ts:58`, `api-key-pg-verifier.ts:60-66`, `bearer-verifier.ts:57`, `middleware/auth.ts:31`, `middleware/auth.ts:85-87`, + the interface `auth-verifier.ts:40`.
- `getPrincipal(c)` (`middleware/auth.ts:29`) is read by every handler; its return now carries `scopes`.
- `scopeSatisfies` has NO caller yet (M11 mounts `requireScopeOnPrincipal` on it) — but `RAG_DATA_SCOPES` + the field ARE consumed by the six sites + the tests, so nothing is a dead export.

### Domain glossary

| Term | Definition |
|---|---|
| `rag:` scope | A capability-verb grant: `rag:read`/`rag:write`/`rag:delete` (data) + `rag:admin` (key lifecycle) + `rag:platform-admin` (gateway mint). |
| `RAG_DATA_SCOPES` | `['rag:read','rag:write','rag:delete']` — the data-verb default for legacy/dev/NULL keys; EXCLUDES admin scopes. |
| `SCOPE_IMPLIES` | `{ 'rag:platform-admin': ['rag:admin'] }` — platform-admin implies ONLY admin, never a data scope. |
| two-axis model | role (owner/admin/member) gates workspace-management; scope gates data verbs — independent (M11). |

### Architecture boundaries affected

- Auth is API-layer (`packages/api/src/server/auth/`) behind the DIP `AuthVerifier` (`.claude/rules/architecture.md`). `scope-hierarchy.ts` is a pure module (no I/O). The `api_keys.scopes` column is a core schema change (`packages/core/src/infrastructure/db/`). No layer inversion.

## Prior Art & Related Work

- Internal blueprint `.claude/knowledge-base/discoveries/blueprints/edge-scopes-foundation-blueprint.md` (design source; 4 corners + 3 ADRs).
- Reference: theo-memory Model-B slice-1 (`scope-hierarchy.ts` + `scope-hierarchy.test.ts`) — copied verbatim (Rule 9).
- In-repo precedent: `roleSatisfies` (`auth-verifier.ts:31-33`) is the exact parallel `scopeSatisfies` mirrors; the non-destructive `cache_epoch` (M9) + `workspace_id` (M4) migrations are the additive-column precedent.

## ADRs

### D1 — Copy theo-memory's scope-hierarchy verbatim (prefix swap only)

**Decision:** `scope-hierarchy.ts` (`SCOPE_IMPLIES` + `scopeSatisfies`) is copied with `memory:`→`rag:`; no re-derivation.

**Rationale:** theo-memory's version is production-validated (Model-B #77); re-deriving invites drift (Rule 9). The single implication edge + the satisfies algorithm are exactly what M11/M12 need.

**Alternatives considered:** a generic scope engine (rejected — YAGNI, one edge); role-only (rejected — the broker mints scope-limited keys; roles can't express read-only).

### D2 — `scopes` is a REQUIRED Principal field; default supplied at resolve time (no backfill SQL)

**Decision:** `Principal.scopes: readonly string[]` is REQUIRED; the column is nullable; the verifier reads `?? RAG_DATA_SCOPES`. No `UPDATE` backfill.

**Rationale:** a required field makes typecheck enumerate all six sites (invariant-3 completeness — no site silently missed). Nullable-tolerant read keeps the migration non-destructive AND honors no-widen (a future non-null limited key is not overwritten). KISS vs a backfill UPDATE.

**Alternatives considered:** optional `scopes?` (rejected — weakens invariant 3; a missing scopes = 403 everywhere); `NOT NULL DEFAULT` + backfill UPDATE (rejected — more migration surface; resolve-time default is simpler).

### D3 — `RAG_DATA_SCOPES` excludes admin; role + scope are independent axes

**Decision:** `RAG_DATA_SCOPES = ['rag:read','rag:write','rag:delete']` (no admin). Legacy/dev keys resolve to it while keeping `role: 'owner'`.

**Rationale:** role gates workspace-management (M11 keeps `requireRole('admin')`), scope gates data verbs — independent. A legacy owner reaches admin via role, data via scopes; it does NOT need `rag:admin` in its scope set (that would over-grant on the scope axis).

**Alternatives considered:** backfill legacy to ALL scopes incl. admin (rejected — over-grants the scope axis).

## Dependencies

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale | Why |
|---|---|---|---|---|
| (none) | — | — | Scopes are strings; JSONB via existing `drizzle-orm`; hashing via existing `node:crypto`; `scopeSatisfies` is ~7 pure lines. | Zero new runtime dependency. |

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `drizzle-orm` | (existing) | npm | `jsonb` column + migration generation |
| `pg` | (existing) | npm | the api_keys lookup runs on the existing pool |

## Dependency Graph

```
Phase 1 (scope-hierarchy.ts + RAG_DATA_SCOPES + test) ──┐ (pure, no deps)
        ↓                                                │
Phase 2 (api_keys.scopes column + 0010 migration) ───────┤ (schema only)
        ↓                                                │
Phase 3 (Principal.scopes REQUIRED + 6 sites + tests) ───┤ (needs P1 RAG_DATA_SCOPES + P2 column)
        ↓                                                │
Phase 4 (Integration Validation) ───────────────────────┘ (needs all)
```

Phase 1 + Phase 2 are parallelizable; Phase 3 needs both; Phase 4 needs all.

## Phase 1 — Scope hierarchy (copy theo-memory)

### T1.1 — `scope-hierarchy.ts` + `RAG_DATA_SCOPES` (copy theo-memory, prefix swap)

#### Why this step
The `scopeSatisfies` + `SCOPE_IMPLIES` are the pure kernel every downstream milestone (M11/M12) depends on; copying the production-validated theo-memory version (Rule 9) avoids re-deriving the least-privilege hierarchy. Reasoning: it is a ~7-line pure function with one implication edge; the ONLY delta from the reference is the `memory:`→`rag:` prefix + the `RAG_DATA_SCOPES` const.

#### Files to edit
- `packages/api/src/server/auth/scope-hierarchy.ts` (NEW), `scope-hierarchy.test.ts` (NEW).

#### Deep file dependency analysis
No runtime deps (pure). Mirrors `theo-memory/.../scope-hierarchy.ts:17-32`. Exports `scopeSatisfies`, `SCOPE_IMPLIES`, `RAG_DATA_SCOPES`. Consumers: Phase 3 sites + M11's `requireScopeOnPrincipal`.

#### TDD
RED: `scope_satisfies_exact_membership`; `scope_satisfies_platform_admin_implies_admin`; `scope_platform_admin_does_NOT_satisfy_read_write_delete` (negative — least-privilege invariant); `scope_empty_granted_satisfies_nothing`; `rag_data_scopes_excludes_admin` (asserts `RAG_DATA_SCOPES` has no `rag:admin`/`rag:platform-admin`). GREEN: copy theo-memory + prefix swap + the const. REFACTOR: none (already minimal).

#### Concurrency tests
(none — single-threaded) — a pure function over string arrays.

#### Acceptance criteria
- `scopeSatisfies(['rag:platform-admin'], 'rag:admin') === true`; `scopeSatisfies(['rag:platform-admin'], 'rag:write') === false`; `scopeSatisfies(['rag:read'], 'rag:read') === true`; `RAG_DATA_SCOPES` contains exactly the 3 data scopes.

#### DoD
`pnpm --filter @usetheo/rag-api test` green for scope-hierarchy; typecheck Done.

## Phase 2 — `api_keys.scopes` column

### T2.1 — Add nullable `scopes` JSONB column + `0010` migration

#### Why this step
The column is where a per-key scope set (future M12 mint) is stored; nullable + resolve-time default keeps it non-destructive (existing keys keep working). Reasoning: mirrors the additive `cache_epoch` (M9) precedent; drizzle-kit auto-numbers the migration `0010` (EEC-2 — 0009 is last).

#### Files to edit
- `packages/core/src/infrastructure/db/schema.ts` (api_keys, line 95-109); `packages/core/src/infrastructure/db/migrations/0010_*.sql` (NEW, generated).

#### Deep file dependency analysis
Add `scopes: jsonb('scopes')` (nullable — no default) to the `api_keys` pgTable. `pnpm --filter @usetheo/rag db:generate` emits `0010_*.sql` + appends the `meta/` snapshot. Consumed by the pg-verifier SELECT (Phase 3).

#### TDD
RED: `api_keys_schema_has_nullable_scopes` — a schema-introspection test asserts the `scopes` column exists + is nullable (mirrors `query-events-schema.test.ts`). GREEN: add the column + generate the migration. REFACTOR: none.

#### Concurrency tests
(none — single-threaded) — schema definition.

#### Acceptance criteria
- Schema test asserts `api_keys.scopes` present + nullable; `0010_*.sql` generated + checked in (applies cleanly in T4.1 integration).

#### DoD
`pnpm --filter @usetheo/rag test` green; migration file present.

## Phase 3 — `Principal.scopes` (REQUIRED) at all 6 sites

### T3.1 — Add `scopes` to `Principal` + `ApiKeyRecord` + the DB verifier chain

#### Why this step
`Principal.scopes` is what M11's per-verb guard reads; making it REQUIRED forces typecheck to enumerate every construction site (no site silently missed — invariant-3 completeness). Reasoning: the pg-verifier is where a real key's stored scopes (or the NULL→`RAG_DATA_SCOPES` default) enters the Principal.

#### Files to edit
- `auth-verifier.ts` (Principal, 40-45); `api-key-verifier.ts` (ApiKeyRecord 21-30 + resolvePrincipal 58); `api-key-pg-verifier.ts` (SELECT 40-56 + row-map 60-66).

#### Deep file dependency analysis
`Principal.scopes: readonly string[]` (REQUIRED). `ApiKeyRecord.scopes: readonly string[]`. pg-verifier: SELECT `api_keys.scopes`; row-map with an **`Array.isArray` guard** (EC-1 MUST FIX — subsumes NULL-backfill AND coerces a malformed non-array JSONB to the default): `scopes: Array.isArray(r.scopes) ? (r.scopes as string[]) : [...RAG_DATA_SCOPES]`. The guard preserves a non-null array unchanged (EEC-3 no-widen: `['rag:read']` stays `['rag:read']`, `[]` stays `[]`) and treats `null`/`{}`/string as "unset" → `RAG_DATA_SCOPES`. `ApiKeyAuthVerifier.resolvePrincipal` returns `record.scopes`.

#### TDD
RED: `resolved_principal_carries_scopes`; `pg_verifier_null_scopes_backfills_to_rag_data_scopes`; `pg_verifier_non_null_scopes_are_not_widened` (EEC-3 — a stored `['rag:read']` stays `['rag:read']`); `pg_verifier_empty_array_scopes_stays_empty` (EC-2 EDGE — stored `[]` resolves to exactly `[]`, NOT the backfill); `pg_verifier_malformed_scopes_backfills_to_rag_data_scopes` (EC-3 NEGATIVE — stored `{}`/bare-string resolves to `RAG_DATA_SCOPES`, result IS an array). GREEN: add the field + SELECT + `Array.isArray` map. REFACTOR: none.

#### Concurrency tests
(none — single-threaded) — a DB read that returns a value object.

#### Acceptance criteria
- A DB key with NULL scopes → `Principal.scopes === RAG_DATA_SCOPES`; a DB key with `['rag:read']` → `['rag:read']`; a DB key with `[]` → `[]` (no widen); a DB key with a malformed non-array value → `RAG_DATA_SCOPES` (result is always an array).

#### DoD
`pnpm --filter @usetheo/rag-api test` green; typecheck Done.

### T3.2 — Supply `scopes` at the legacy + middleware default sites

#### Why this step
The legacy env-key + the two middleware defaults are the remaining three of the six construction sites; without them typecheck fails (and a request via those paths would have no scopes). Reasoning: legacy/dev keys resolve to `RAG_DATA_SCOPES` (data verbs) while keeping their `role` (two-axis, D3).

#### Files to edit
- `bearer-verifier.ts` (legacy, 57); `middleware/auth.ts` (getPrincipal default 31 + dev-mode default 85-87).

#### Deep file dependency analysis
Each of the three literals gains `scopes: [...RAG_DATA_SCOPES]`. Import `RAG_DATA_SCOPES` from `scope-hierarchy.ts`. Role stays `'owner'` (unchanged).

#### TDD
RED: `legacy_env_key_resolves_rag_data_scopes`; `dev_mode_default_principal_has_rag_data_scopes`; `no_default_path_grants_admin_scope` (EEC-4 — assert none of the three contains `rag:admin`/`rag:platform-admin`). GREEN: add the field at the 3 sites. REFACTOR: none.

#### Concurrency tests
(none — single-threaded) — literal construction.

#### Acceptance criteria
- legacy + both middleware defaults → `scopes === RAG_DATA_SCOPES`; none grants an admin scope; `pnpm -r typecheck` Done (all six sites satisfied).

#### DoD
`pnpm --filter @usetheo/rag-api test` green; typecheck Done; lint 0.

## Phase 4 — Integration Validation

### T4.1 — Full-chain gates + migration apply

#### Why this step
The "eat your own cooking" gate: prove the six sites compile, the tests pass, and the migration applies. Reasoning: a required-field addition is exactly the change typecheck must fully enumerate; the gate confirms nothing was missed.

#### Files to edit
- (none new) — runs `pnpm -r test`/`typecheck`/`lint`; the migration applies in the existing env-gated integration suite.

#### Failure-scenarios chaos pass
(none — no external I/O touched) — M10 adds a pure module + a nullable column read on the EXISTING pool; there is no new external dependency, timeout surface, or network call. The DB read reuses the existing verifier's pool (already resilient). Explicit: no failure-scenario section required.

#### Concurrency tests
(none — single-threaded) — pure functions + a value-returning DB read; no shared mutable state introduced.

#### Acceptance criteria
- `pnpm -r test` + `typecheck` + `lint` green; `/deps-audit` PASS (0 new dep); CHANGELOG updated; `run_validation.py` exit 0; `/code-quality` ∉ {FAIL_HARD, INVALID}.

#### DoD
Full chain green; CHANGELOG `[Unreleased]` has the M10 entry.

## Coverage Matrix

| DoD item (ROADMAP M10) | Task(s) |
|---|---|
| `api_keys.scopes` column (JSONB, non-destructive nullable→backfill→nullable-tolerant read) | T2.1, T3.1 |
| `Principal.scopes` populated by the verifier | T3.1, T3.2 |
| `scope-hierarchy.ts` mirrors theo-memory; platform-admin NOT satisfy data scopes | T1.1 |
| `RAG_DATA_SCOPES` excludes admin; legacy env-key resolves to it | T1.1, T3.2 |
| `pnpm -r test`/typecheck/lint green; CHANGELOG; `/review` READY_TO_MERGE | T4.1 |

**Coverage: 5/5 DoD items mapped (100%).**

## Failure scenarios

(none — no external I/O touched.) M10 adds a pure `scope-hierarchy` module + a nullable column whose
value is read on the EXISTING api-key verifier pool. No new external dependency (HTTP client / new DB /
queue / RPC) is introduced; the DB read reuses the existing resilient verifier path. There is no new
timeout / 5xx / connection surface to reproduce.

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| A Principal-construction site missed → typecheck/runtime gap | HIGH | `scopes` REQUIRED → typecheck enumerates all six sites (T3.1/T3.2); the build fails until every site is updated | paulohenriquevn |
| Backfill silently widening a future limited-scope key | MEDIUM | nullable-tolerant read is `?? RAG_DATA_SCOPES` — a NON-null stored array passes through unchanged (T3.1 no-widen test) | paulohenriquevn |
| Legacy/dev key over-granted admin on the scope axis | MEDIUM | `RAG_DATA_SCOPES` excludes admin scopes; T3.2 asserts none grants admin | paulohenriquevn |

## Unresolved Questions

(none — every decision is resolved at plan time: the hierarchy (D1), the required-field + resolve-time
default (D2), and the RAG_DATA_SCOPES/two-axis model (D3) are all locked by the blueprint; the only
deferred items — the `requireScopeOnPrincipal` guard and the mint — are explicitly M11/M12, not open
questions.)

## Global Definition of Done

Per `.claude/rules/testing.md` + `.claude/rules/architecture.md` + ROADMAP M10 DoD: all 5 Coverage-Matrix
items delivered; `pnpm -r test`/`typecheck`/`lint` green; `/deps-audit` PASS (0 new dep); CHANGELOG
updated; the scopeSatisfies truth-table + platform-admin-not-data + backfill + no-widen tests green;
`/code-quality` ∉ {FAIL_HARD, INVALID}; `/review` = READY_TO_MERGE. File-size budget 500 LoC per file.

## Final Phase: Integration Validation

T4.1 is the integration gate — the plan is NOT complete until `pnpm -r test`/`typecheck`/`lint` pass and
the `0010` migration applies. A required-field addition that fails typecheck means a construction site was
missed; the gate is exactly what catches it.
