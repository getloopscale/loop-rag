# Blueprint: Admin mint surface (`POST /v1/admin/keys`) — M12 (edge-integration)

**Slug:** `edge-admin-mint` · **Owner:** paulohenriquevn · **Created:** 2026-07-01
**Source plan:** `.claude/knowledge-base/discoveries/plans/edge-admin-mint-plan.md` (SHIPPABLE 100)

## Context

M12 (deps M10+M11, merged) adds the per-tenant key-mint endpoint the theo-cloud broker (M14) calls.
theo-rag has a role-gated `/v1/api_keys` surface + M10 `api_keys.scopes` + M11 `requireScopeOnPrincipal`.
M12 adds a DISTINCT scope-gated `/v1/admin/keys` that mints `rag_live_*` bound to `{workspace_id, scopes}`
pinned to role `member`, with anti-escalation + a single-use bootstrap token. Reference: theo-memory
`handlers/admin-keys.ts` + `auth/bootstrap-token.ts` (single-tenant `tenant_id='self'` → `workspace_id`),
copied (Rule 9). Sibling-repo reference (not a `references/` clone) → citations are `theo-memory/…` + in-repo.

## Objective

Give M12's `/to-plan` a citation-backed design for the mint contract, the role=member pin, anti-escalation,
rotate/revoke/list, and the single-use bootstrap path (new table + migration + verifier bridge).

## Coverage Corner 1 — Integration Tests

theo-rag co-locates contract tests under `packages/api/tests/contract/` (stub `AuthVerifier` → Principal
per key, e.g. `api-keys.contract.test.ts`). The M12 test set (both lenses, `.claude/rules/testing.md`):

- **Role pin (EC-1, the #1 risk):** a key minted via `/v1/admin/keys` (bound `user_id=null`) resolves role
  `member` → **403 on `/v1/api_keys` AND `/v1/members`** (it can NEVER satisfy `requireRole('admin')`).
- **Anti-escalation (EC-4, both axes):** a `rag:admin` (non-platform) caller → **403** minting
  `rag:platform-admin` scope; **403** minting for a foreign `workspace_id`; **201** minting a data-scope key
  for its own workspace. A `rag:platform-admin` caller → **201** on all three.
- **Mint contract:** `POST /v1/admin/keys {name, workspace_id?, scopes[]}` → 201 with `rag_live_*` returned
  ONCE + the stored scopes; the minted key then authenticates and its `Principal.scopes` equals the minted set.
- **Rotate/revoke/list:** `POST /v1/admin/keys/:id/rotate` revokes old + returns a NEW `rag_live_*` with the
  same scopes; `DELETE` revokes (tenant-scoped 404 on foreign id); `GET /v1/admin/keys` lists tenant keys.
- **Bootstrap single-use (EC-3/EC-5):** with `THEORAG_ADMIN_BOOTSTRAP_TOKEN` set + `admin_bootstrap.consumed=false`,
  a bootstrap-authenticated `POST /v1/admin/keys {workspace_id, scopes}` → 201 (mints the first admin key);
  a SECOND bootstrap POST → **403 `bootstrap_already_consumed`**. A bootstrap POST WITHOUT `workspace_id` → 422.
- **Completeness (M11):** the new `/v1/admin/keys*` routes carry `requireScopeOnPrincipal('rag:admin')` →
  the M11 router-completeness test passes them with NO allowlist change (they have `SCOPE_GUARD_MARKER`).

## Coverage Corner 2 — Dependencies

**Zero new runtime dependencies.** `rag_live_*` generation reuses `node:crypto` `randomBytes`; hashing reuses
`hashApiKey` (SHA-256); scopes persist via the existing `drizzle-orm` `api_keys.scopes` JSONB (M10);
`timingSafeEqual` (bootstrap compare) is `node:crypto`. `/deps-audit` seed: no NEW row.

## Coverage Corner 3 — Tools

**Migration 0011.** A new `admin_bootstrap` table is added to the drizzle schema, then
`pnpm --filter @usetheo/rag db:generate` emits `0011_*.sql` (0010 is last — never hand-number). The migration
seeds the single row: `INSERT INTO admin_bootstrap (id, consumed) VALUES (1, false) ON CONFLICT DO NOTHING`
(appended to the generated SQL, mirroring the M4/M9 non-destructive seed precedent). No other tooling.

## Coverage Corner 4 — Techniques

**(a) Mint contract + `rag_live_*` + scope validation (copy theo-memory createKeyHandler, ADR D1).**
`POST /v1/admin/keys`, gated `requireScopeOnPrincipal('rag:admin')`. Body `{ name: string, workspace_id?: string, scopes: string[] }`.
- `VALID_SCOPES = {rag:read, rag:write, rag:delete, rag:admin, rag:platform-admin}` — reject unknown (422); dedupe (Set).
- `target_ws = body.workspace_id ?? principal.workspaceId`.
- Generate `rag_live_<base64url(32 random bytes)>`; store `hashApiKey(raw)`; return raw ONCE.

**(b) Role=member pin via `user_id=null` (EC-1, ADR D2).**
The `mint` store method sets `user_id = null` UNCONDITIONALLY. The pg-verifier leftJoin (`api-key-pg-verifier.ts:48-56`)
misses → `role: (r.role ?? 'member')` = `member` (M10/M11 verified). So a minted data key NEVER satisfies
`requireRole('admin')`. This is the load-bearing anti-escalation pin. The existing `/v1/api_keys` create is
UNCHANGED (still defaults userId to the caller) — mint is a distinct method.

**(c) Anti-escalation (EC-4, two independent guards).**
```
if (target_ws !== principal.workspaceId && !scopeSatisfies(principal.scopes, 'rag:platform-admin'))
    → 403 insufficient_scope_for_foreign_workspace
if (scopes.includes('rag:platform-admin') && !scopeSatisfies(principal.scopes, 'rag:platform-admin'))
    → 403 cannot_mint_platform_admin
```
A `rag:admin` key mints only data-scope keys for its own workspace; only a `rag:platform-admin` key mints
cross-workspace or platform-admin keys. Mirrors theo-memory `PRIVILEGED_MINT_SCOPES` (`admin-keys.ts:76`).

**(d) Store changes (EC-1/EC-2).** Add to `ApiKeysRepository`:
```ts
mint(workspaceId: string, input: { name: string; scopes: readonly string[] }): Promise<CreateApiKeyResult>;
```
- In-memory: insert row `{workspace_id, user_id: null, key_hash, name, scopes, ...}`, raw = `rag_live_*`.
- PG: `INSERT INTO workspaces (id) VALUES ($ws) ON CONFLICT (id) DO NOTHING` (EC-2 FK), THEN insert api_keys
  with `user_id: null, scopes`. `list`/`revoke` already tenant-scoped; extend to persist/return `scopes`.
- `ApiKeyPublic` gains `scopes` (redacted list is fine — scopes aren't secret).

**(e) Single-use bootstrap (EC-3/EC-5, copy theo-memory bootstrap-token.ts, ADR D3).**
- Schema: `admin_bootstrap` pgTable `{ id: integer pk, consumed: boolean notNull default false, consumed_at: timestamptz }`. Migration 0011 seeds `(1, false)`.
- `bootstrap-store.ts` (copy theo-memory): `isBootstrapAllowed(pool): Promise<boolean>` (row.consumed===false); `consumeBootstrap(pool): Promise<boolean>` (`UPDATE … SET consumed=true, consumed_at=NOW() WHERE id=1 AND consumed=false RETURNING id` → true iff flipped).
- Verifier bridge (`api-key-pg-verifier.ts`, mirrors the legacy-key bridge): if `token === THEORAG_ADMIN_BOOTSTRAP_TOKEN` (timingSafeEqual, length-guarded) AND `await isBootstrapAllowed(pool)` → synthetic Principal `{ workspaceId: DEFAULT_WORKSPACE_ID, userId: BOOTSTRAP_SUBJECT, role: 'member', scopes: ['rag:platform-admin'] }`. (Only queries the DB when the token matches the env bootstrap token — no per-request cost otherwise.)
- Handler consume-first (EC-5): if `principal.userId === BOOTSTRAP_SUBJECT` → require `body.workspace_id` (EC-3, else 422); call `consumeBootstrap(pool)` → if false → 403 `bootstrap_already_consumed`; else proceed to mint. Consume-first prevents the double-mint race; a mint failure after consume burns the token (operator resets `admin_bootstrap.consumed=false` — documented).

## Cross-cutting Comparison

| Dimension | theo-memory (reference) | theo-rag (M12 decision) |
|---|---|---|
| Mint endpoint | `POST /v1/admin/keys` scope `memory:admin` (`admin-keys.ts`) | `POST /v1/admin/keys` scope `rag:admin` |
| Tenancy | single-tenant `tenant_id='self'` | multi-tenant `workspace_id` (target from body) |
| Role pin | default-deny member | `user_id=null` → role-join miss → `member` |
| Anti-escalation | `PRIVILEGED_MINT_SCOPES` + rank guard | foreign-ws OR platform-admin-scope ⇒ require platform-admin |
| Bootstrap | `admin_config.bootstrap_consumed` + atomic tx | `admin_bootstrap.consumed` + consume-first |
| Rotate | grace window + `expires_at` + lineage | revoke-old + mint-new (no `expires_at` → simpler) |
| New deps | none | none |

## ADRs

### D1 — Copy theo-memory's mint + anti-escalation shape (prefix/tenancy swap); simplify rotate
**Decision:** copy createKeyHandler's scope validation + `PRIVILEGED_MINT_SCOPES` anti-escalation (`memory:`→`rag:`, `tenant_id='self'`→`workspace_id`); rotate = revoke-old + mint-new (no grace window/`expires_at`/lineage).
**Rationale:** the anti-escalation is security-critical + production-validated (#77). Grace-window rotation needs `expires_at` (theo-rag api_keys has none) — YAGNI for the broker's revoke+re-mint need.
**Alternatives:** full lineage/grace port (rejected — YAGNI, no column); generic RBAC engine (rejected — one edge).

### D2 — Role=member pinned via `user_id=null` (reuse the M10/M11 role-join default)
**Decision:** the `mint` store method sets `user_id=null` unconditionally; the pg-verifier role-join miss yields `member`.
**Rationale:** reuses the existing, tested default (KISS) — no new "role" column on api_keys, no separate membership. A minted key is structurally incapable of `requireRole('admin')`. The existing `/v1/api_keys` create is untouched (SRP).
**Alternatives:** store an explicit `role` on api_keys (rejected — duplicates workspace_users; the join default already gives member); bind to a synthetic member user (rejected — extra row, same effect as null).

### D3 — Single-use bootstrap via `admin_bootstrap` + consume-first (copy theo-memory)
**Decision:** new `admin_bootstrap(id=1, consumed, consumed_at)` table (migration 0011, seeded); verifier bridge resolves the bootstrap token to a synthetic platform-admin Principal while `isBootstrapAllowed`; handler consumes BEFORE minting.
**Rationale:** consume-first prevents the double-mint race (the security-critical property). A true consumed-flag honors the DoD's "single-use" literally (copy theo-memory, Rule 9). Consume-first (vs atomic-tx) keeps the store interface simple; the trade-off (burn-on-mint-failure) is a documented operator-reset, safe.
**Alternatives:** atomic tx (INSERT + flip in one tx) — more correct on mint-failure but requires threading a tx through the repository (rejected — added coupling for a rare one-shot op; consume-first's only cost is a resettable burn); "no admin key exists yet" stateless gate (rejected — deviates from theo-memory + reopens on revoke; the explicit flag is the DoD-literal single-use).

## Recommendations

1. **Add `admin_bootstrap` table + migration 0011** (seeded row) + `bootstrap-store.ts` (isBootstrapAllowed/consumeBootstrap, copy theo-memory). (Corner 3/4e, D3)
2. **Add `mint(workspaceId, {name, scopes})` to `ApiKeysRepository`** (in-mem + PG) — `user_id=null`, persist scopes, `rag_live_*`; PG upserts workspaces (EC-2). Extend `ApiKeyPublic` with `scopes`. (Corner 4b/d, D2)
3. **Verifier bridge for the bootstrap token** in `api-key-pg-verifier.ts` (synthetic platform-admin Principal while allowed). (Corner 4e, D3)
4. **`admin-keys.ts` handler + `registerAdminKeysRoutes`** — POST/GET/DELETE/rotate under `requireScopeOnPrincipal('rag:admin')`; scope validation; anti-escalation (both axes); consume-first bootstrap; `body.workspace_id` required for bootstrap. (Corner 4a/c, D1)
5. **Register in `app.ts`** after bearerAuth; the routes carry the scope guard so M11 completeness passes with no allowlist change. (Corner 3, Q6)
6. **Tests** (Corner 1): role-pin 403; anti-escalation both axes; mint contract; rotate/revoke/list; bootstrap single-use + missing-workspace_id 422; completeness sees the new routes guarded.

### Blocked questions

None — all 6 research questions answered with resolving citations (theo-memory `admin-keys.ts` + `bootstrap-token.ts` + all in-repo store/verifier/schema paths). Honest caveat: sibling-repo reference (not a `references/` clone) → citation-density reads low, structurally expected for a "copy the sibling capability" milestone.
