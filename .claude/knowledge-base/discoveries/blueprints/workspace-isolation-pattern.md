# Pattern: Workspace Isolation (multi-tenant flat, API-first)

Stack-agnostic reusable design for closing an IDOR/no-authz gap in an API-first
service. Extracted from the `r4-api-workspace-isolation` grill so it can be
ported to adjacent projects. Validated against R2R + AnythingLLM source.

## One line

Every request carries a **Principal** resolved from a credential; every row
belongs to a **workspace**; every query is scoped by the Principal's workspace.
Isolation lives in the **application/repository layer**, not the database.

## Data model (3 pieces + 1 rule)

```
workspaces     (id, name, created_at)                       -- the tenant boundary
api_keys       (id, workspace_id, key_hash, name,           -- credential → workspace
                created_at, revoked_at, last_used_at)
<anchor>       (..., workspace_id)                          -- root of the ownership graph
<queried-child>(..., workspace_id [denormalized])           -- direct-query tables
```

**Golden rule:** pick the ONE anchor table (root of your ownership graph), put
`workspace_id` there, then **denormalize `workspace_id` onto every table you
query directly** — even though it is derivable by join. Leaf tables only ever
reached via a parent inherit through the join and need no column.

> Why denormalize: avoids a mandatory join on every list query and enables a
> direct `(workspace_id, ...)` index. Cost: set the column on insert (trivial —
> it comes from the Principal). R2R does exactly this with `owner_id`.

## Request lifecycle

```
Authorization: Bearer <key>
  → AuthVerifier.resolvePrincipal(token) → Principal { workspaceId }   (NOT boolean)
       (hash key, lookup by key_hash, reject if revoked_at set)
  → middleware injects Principal into request context
  → handler calls repo.method({ workspaceId, ... })
  → repository: WHERE workspace_id = $workspaceId  (ALWAYS)
  → object from another workspace → 404 (not 403)
```

The pivotal change: the auth check stops answering *"is this key valid?"*
(boolean) and starts answering *"whose key is this?"* (`Principal`). Everything
else hangs off that.

## The 6 load-bearing decisions (and why — adapt these)

| Decision | Choice | Why |
|---|---|---|
| Identity | API-key → workspace; `Principal{workspaceId}` | API-first/M2M has no "user" yet; the account owning the key IS the tenant. Human login is a later layer feeding the same Principal. |
| Key storage | store **SHA-256 hash**, never raw; unique index on hash | keys are high-entropy (≥128-bit) → fast hash is correct; bcrypt/argon2 are for human passwords and break O(1) lookup. Show raw once. Revoke via `revoked_at`. |
| Enforcement | **app-level repository scoping**; RLS optional/later | both direct competitors (R2R, AnythingLLM) do app-level. RLS is stronger but needs per-tx `SET LOCAL` and leaks GUC across pooled connections if mishandled. |
| Anti-leak | `workspaceId` is a **mandatory parameter** of every repo method | in a typed stack, forgetting it is a **compile error**, not a silent runtime leak — turns discipline into a compiler guarantee. |
| Cross-tenant response | **404**, not 403 | 403 confirms the resource exists in another tenant (existence leak). 404 reveals nothing. |
| No-credential mode | collapse to a single `"default"` workspace | dev/single-tenant keeps working; with one tenant there is no cross-tenant IDOR, so any "insecure-mode" override flag can be removed. |

## Non-destructive migration recipe (single-tenant → multi-tenant)

1. `ADD COLUMN workspace_id` **nullable** on anchor + denormalized tables.
2. Create the `"default"` workspace; **backfill** all existing rows → `"default"`.
3. `ALTER COLUMN workspace_id SET NOT NULL` (after backfill).
4. **Compat bridge:** the legacy single credential resolves to the `"default"`
   workspace → existing deployments keep working with no reconfiguration.
5. Only then enable enforcement in the handlers.

## Failure modes to test (where it leaks)

- GET/PATCH/DELETE by ID of another workspace → must be **404** (the IDOR test).
- List without filter → returns only the Principal's workspace.
- Create → `workspace_id` comes from the Principal, **never the body** (else the
  client forges the tenant).
- Revoked key → 401.
- Child resource (chunk/embedding) reached via another workspace's document → 404.
- Side effects (webhooks) also scoped — no cross-workspace event delivery.

## Deliberately deferred (don't over-build)

- **Human members + roles** (`users`, `workspace_users` M:N) → separate slice;
  the schema already supports it (workspace exists), so it is additive.
- **Nested/reseller tenancy** (recursive sub-tenants) → separate epic; only if
  your system must provision + isolate your customers' customers.
- **Postgres RLS** → add as a second defense-in-depth layer later; not required
  to close the IDOR gap.

## Porting checklist

1. Identify the anchor table + directly-queried tables → those get `workspace_id`.
2. Change auth from boolean → `Principal`.
3. Make `workspaceId` a mandatory repository-layer parameter (let the compiler help).
4. 404 on cross-tenant; `workspace_id` always from the Principal, never the body.
5. Migrate: nullable → backfill default → NOT NULL → legacy-credential bridge → enable enforcement.
6. Defer members/roles and RLS to later slices.
