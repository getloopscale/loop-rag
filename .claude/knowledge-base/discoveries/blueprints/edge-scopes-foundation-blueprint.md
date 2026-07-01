# Blueprint: Scopes foundation (`Principal.scopes` + `rag:` hierarchy) — M10 (edge-integration)

**Slug:** `edge-scopes-foundation` · **Owner:** paulohenriquevn · **Created:** 2026-07-01
**Source plan:** `.claude/knowledge-base/discoveries/plans/edge-scopes-foundation-plan.md` (SHIPPABLE 99.5)

## Context

M10 gives theo-rag a first-class `rag:` scopes model — the prerequisite for M11 (per-verb enforcement),
M12 (mint), M18 (edge proof). theo-rag today resolves `Principal{workspaceId, userId, role}` with **no
scopes** (`packages/api/src/server/auth/auth-verifier.ts:40-45`) and `api_keys` has **no scopes column**
(`packages/core/src/infrastructure/db/schema.ts:95-109`). The reference is theo-memory's Model-B slice-1
(`theo-memory/packages/api/src/server/auth/scope-hierarchy.ts`), copied verbatim with the `memory:`→`rag:`
prefix swap (Rule 9). theo-rag already has the parallel `roleSatisfies` precedent
(`auth-verifier.ts:31-33`), so this is purely additive. **Note:** this is a sibling-repo reference (not a
`knowledge-base/references/` clone), so citations are to `theo-memory/...` + in-repo paths.

## Objective

Give M10's `/to-plan` a citation-backed design for: the `rag:` scope-hierarchy (copy theo-memory), the SIX
`Principal`-construction sites where `scopes` is added, the non-destructive `api_keys.scopes` migration +
the `RAG_DATA_SCOPES` backfill (excl. admin), and the unit-test set.

## Coverage Corner 1 — Integration Tests

theo-rag co-locates auth unit tests under `packages/api/src/server/auth/`. theo-memory ships the exact
reference test at `theo-memory/packages/api/src/server/auth/__tests__/scope-hierarchy.test.ts` (copy it).
The M10 test set (per `.claude/rules/testing.md` — both edge + negative lenses):

- **`scopeSatisfies` truth table** (`scope-hierarchy.test.ts`): exact membership satisfies; `rag:platform-admin` satisfies `rag:admin` (implied); **`rag:platform-admin` does NOT satisfy `rag:read`/`rag:write`/`rag:delete`** (negative — the least-privilege invariant); an empty granted set satisfies nothing.
- **Backfill (NULL → RAG_DATA_SCOPES)** — a DB row with `scopes IS NULL` resolves to `['rag:read','rag:write','rag:delete']`.
- **No-widen (EC-3, negative)** — a DB row with a stored non-null `['rag:read']` resolves to EXACTLY `['rag:read']` (a future M12 limited-scope mint must never be silently widened).
- **Per-site scope set (EC-4)** — the legacy `THEORAG_API_KEY` path (`bearer-verifier.ts`) and the dev-mode default (`middleware/auth.ts`) both resolve `scopes: RAG_DATA_SCOPES`; assert NONE of these paths grants `rag:admin`/`rag:platform-admin` implicitly.
- **Principal shape** — every `resolvePrincipal` return + default carries a `scopes: string[]` (typecheck + a shape assertion).

## Coverage Corner 2 — Dependencies

**Zero new runtime dependencies.** Scopes are plain strings; the column is JSONB via the existing
`drizzle-orm` (`schema.ts` already imports `jsonb`); hashing/lookup already use `node:crypto` +
drizzle (`api-key-verifier.ts:16`, `api-key-pg-verifier.ts:13-15`). `scopeSatisfies` is a pure ~7-line
function (no lib). `/deps-audit` seed: no NEW row; the milestone reuses `pg`/`drizzle-orm`.

## Coverage Corner 3 — Tools

**Migration generation.** The `api_keys.scopes` column is added to the drizzle schema
(`packages/core/src/infrastructure/db/schema.ts:95-109`), then `pnpm --filter @usetheo/rag db:generate`
(script present) emits the **next** migration `0010_*.sql` (0009 is the last — EEC-2: never hand-number;
drizzle-kit auto-numbers). The generator appends the `meta/` snapshot. The migration is applied in the
integration/e2e suites against pgvector (same as the M8/M9 `0008`/`0009` precedent). Non-destructive:
`ADD COLUMN scopes jsonb` (nullable — no default needed; the nullable-tolerant verifier read supplies
`RAG_DATA_SCOPES` for NULL, so existing rows keep working with zero backfill SQL required).

## Coverage Corner 4 — Techniques

**(a) The `rag:` scope-hierarchy — copy theo-memory verbatim (Rule 9, ADR D2).**
theo-memory's `scope-hierarchy.ts:17-32` is:
```ts
const SCOPE_IMPLIES: Readonly<Record<string, readonly string[]>> = { 'memory:platform-admin': ['memory:admin'] };
export function scopeSatisfies(granted: readonly string[], required: string): boolean {
  if (granted.includes(required)) return true;
  for (const g of granted) if (SCOPE_IMPLIES[g]?.includes(required) === true) return true;
  return false;
}
```
theo-rag copies it to `packages/api/src/server/auth/scope-hierarchy.ts` with `memory:`→`rag:`:
`SCOPE_IMPLIES = { 'rag:platform-admin': ['rag:admin'] }` — platform-admin implies ONLY admin, NEVER a
data scope (least privilege, NIST AC-6). Do NOT copy theo-memory's `@see ...model-b-...plan.md` docstring
(EEC-5 — that path is theo-memory's). Add `export const RAG_DATA_SCOPES = ['rag:read','rag:write','rag:delete'] as const;`
(excludes `rag:admin`/`rag:platform-admin`) as the backfill/default set.

**(b) The SIX `Principal`-construction sites (EEC-1) — `scopes` is REQUIRED so typecheck enumerates them.**
Add `readonly scopes: readonly string[]` to `Principal` (`auth-verifier.ts:40-45`), then supply it at:
1. `api-key-verifier.ts:20-30` — add `scopes` to `ApiKeyRecord`; `resolvePrincipal` (`:58`) returns `record.scopes`.
2. `api-key-pg-verifier.ts:40-66` — SELECT `api_keys.scopes`; row-map `scopes: (r.scopes as string[] | null) ?? [...RAG_DATA_SCOPES]` (nullable-tolerant, EEC-3).
3. `bearer-verifier.ts:57` — legacy `THEORAG_API_KEY` → `scopes: [...RAG_DATA_SCOPES]` (role stays `'owner'`; two-axis, EEC-5).
4. `middleware/auth.ts:31` — `getPrincipal` default → `scopes: [...RAG_DATA_SCOPES]`.
5. `middleware/auth.ts:85-87` — dev-mode default Principal → `scopes: [...RAG_DATA_SCOPES]`.
6. `auth-verifier.ts:40` — the interface itself (the field definition).

**(c) Non-destructive migration + backfill.** `ADD COLUMN scopes jsonb` (nullable). NO data-loss SQL:
existing rows keep `NULL`, and the verifier's `?? RAG_DATA_SCOPES` read supplies the default at resolve
time — so a legacy key issued before M10 keeps full data access, and a future M12-minted limited key
(non-null stored scopes) is honored exactly (EEC-3 no-widen). This mirrors the non-destructive
`cache_epoch`/`workspace_id` precedents (schema.ts).

## Cross-cutting Comparison

| Dimension | theo-memory (reference) | theo-rag (M10 decision) |
|---|---|---|
| Hierarchy | `memory:platform-admin ⊇ memory:admin` (`scope-hierarchy.ts:18`) | `rag:platform-admin ⊇ rag:admin` (verbatim, prefix-swapped) |
| `scopeSatisfies` | pure, exact-or-implied (`:26-32`) | identical |
| Principal shape | `{workspaceId, userId, role, scopes}` | add `scopes` to existing `{workspaceId, userId, role}` |
| Role precedent | `roleSatisfies` | already present (`auth-verifier.ts:31-33`) — scopes mirror it |
| Backfill | theo-memory migration | `RAG_DATA_SCOPES` via nullable-tolerant read (no backfill SQL) |
| New deps | none | none |

The only theo-rag-original decision is the **nullable-tolerant read** (no backfill SQL — the default is
supplied at resolve time), which is simpler than a data-migration backfill and honors the no-widen
invariant for future limited-scope keys.

## ADRs

### D1 — Copy theo-memory's scope-hierarchy verbatim (prefix swap only)

**Decision:** `scope-hierarchy.ts` (`SCOPE_IMPLIES` + `scopeSatisfies`) is copied with `memory:`→`rag:`; no re-derivation.

**Rationale:** theo-memory's version is production-validated (Model-B #77); re-deriving invites drift (Rule 9). The satisfies algorithm + the single implication edge are exactly what M11/M12 need.

**Alternatives considered:** a generic scope engine (rejected — YAGNI, one edge); role-only (rejected — the broker mints scope-limited keys; roles can't express read-only).

### D2 — `scopes` is a REQUIRED Principal field; the default is supplied at resolve time (no backfill SQL)

**Decision:** `Principal.scopes: readonly string[]` is REQUIRED; the column is nullable and the verifier reads `?? RAG_DATA_SCOPES`. No `UPDATE` backfill migration.

**Rationale:** a required field makes typecheck enumerate all six construction sites (no site silently missed — invariant 3 completeness). Nullable-tolerant read keeps the migration non-destructive AND honors the no-widen invariant (a future non-null limited key is not overwritten). Simpler than a backfill UPDATE.

**Alternatives considered:** optional `scopes?` (rejected — weakens invariant 3, and a missing scopes at a call site would silently mean "no scopes" = 403 everywhere); a `NOT NULL DEFAULT` column + backfill UPDATE (rejected — more migration surface; the resolve-time default is KISS).

### D3 — `RAG_DATA_SCOPES` excludes admin scopes; role + scope are two independent axes

**Decision:** `RAG_DATA_SCOPES = ['rag:read','rag:write','rag:delete']` (NO `rag:admin`/`rag:platform-admin`). Legacy/dev keys resolve to it while keeping their existing `role` (`owner`).

**Rationale:** the two axes are independent — role gates workspace-management (M11 keeps `requireRole('admin')` there), scope gates data verbs. A legacy owner key reaches admin surfaces via role, and data via scopes; it does NOT need `rag:admin` in its scope set. Backfilling admin scopes would over-grant on the scope axis.

**Alternatives considered:** backfill legacy keys to ALL scopes incl. admin (rejected — over-grants; a legacy key does not need scope-axis admin when it has role-axis owner).

## Recommendations

1. **Add `packages/api/src/server/auth/scope-hierarchy.ts`** — copy theo-memory verbatim (prefix swap) + `RAG_DATA_SCOPES`. Unit test the truth table incl. the platform-admin-not-data negative case. (Corner 4a, D1)
2. **Add `scopes: readonly string[]` (REQUIRED) to `Principal`** (`auth-verifier.ts:40`) — let typecheck enumerate the six sites. (Corner 4b, D2)
3. **Supply `scopes` at all 6 sites** — api-key-verifier (from record), pg-verifier (SELECT + `?? RAG_DATA_SCOPES`), bearer-verifier (legacy → RAG_DATA_SCOPES), middleware getPrincipal + dev-default (RAG_DATA_SCOPES). (Corner 4b, D3)
4. **Add `api_keys.scopes jsonb` (nullable)** to the drizzle schema; `pnpm db:generate` → `0010_*.sql`. (Corner 3, EEC-2)
5. **Nullable-tolerant read** in the pg-verifier row-map (`?? RAG_DATA_SCOPES`) — no backfill SQL; no-widen for non-null. (Corner 4c, D2)
6. **Tests** (Corner 1): scopeSatisfies truth table + platform-admin-not-data (negative) + NULL→backfill + no-widen (negative) + legacy/dev → RAG_DATA_SCOPES + none-grants-admin. Copy theo-memory's `scope-hierarchy.test.ts` shape.

### Blocked questions

None — all 6 research questions answered with resolving citations (theo-memory sibling + in-repo). The one honest caveat: this is a sibling-repo reference (not a `knowledge-base/references/` clone), so the citation-density metric will read low — structurally expected for a "copy the sibling capability" milestone.
