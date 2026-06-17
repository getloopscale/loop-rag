# Prior-art synthesis — multi-tenant authz + API-key→tenant

**Date:** 2026-06-17 · **For:** `r4-api-documents-tenancy-and-authz` grill
**Status:** partial — web `/deep-research` (run wf_aee6500a-94d) failed on transient
server-side rate-limiting (0 sources). Synthesis below is from **local competitor
source code** (high confidence, file-cited) + **established engineering patterns**
(general knowledge, flagged). Re-run `/deep-research` for fresh web citations.

## (A) API-key storage & key→tenant resolution

### Local evidence
- **AnythingLLM** ships a dedicated `api_keys` Prisma model separate from
  workspaces (`references/anythingllm/server/prisma/schema.prisma`).
- **R2R** resolves a `user_id`/`owner_id` per request and derives a default
  collection per user (`references/r2r/py/shared/utils/base_utils.py:162`).

### Canonical pattern (general engineering knowledge — Stripe/Unkey class)
- **Store a HASH, never the raw key.** For high-entropy (≥128-bit) random keys,
  a fast hash (**SHA-256**) is correct — bcrypt/argon2 are for low-entropy human
  passwords and would also break O(1) lookup. (Confirms grill Q2.)
- **Reveal the raw key once** at creation; persist only the hash + metadata.
- **Lookup:** either (a) hash the whole presented key and unique-index the hash
  (O(1), simplest), or (b) a `prefix_<keyId>_<secret>` split where `keyId` indexes
  the row and only the `secret` is hashed (nicer for display/rotation at scale).
  For pre-release, (a) is sufficient — grill Q2 already chose it.
- **Revocation:** soft via `revoked_at` (auditable) or hard delete. Multiple keys
  per tenant = multiple rows. Optional `last_used_at` updated async.

**Net:** grill Q1+Q2 decisions are consistent with the canonical pattern. No change.

## (B) Postgres multi-tenant isolation — the core decision

Three models and their trade-offs (general knowledge + local evidence):

| Model | How | Pros | Cons / failure mode |
|---|---|---|---|
| **App-level scoping** | every repository query filters by `tenant_id` | simple; fits existing repository DIP; no pooling complexity | a forgotten `WHERE tenant_id=` leaks — relies on discipline + tests |
| **Postgres RLS** | `CREATE POLICY ... USING (tenant_id = current_setting('app.tenant'))` | DB-enforced; a forgotten filter can't leak | per-request `SET LOCAL app.tenant` **inside a transaction** required; GUC **leaks across pooled connections** if set without `LOCAL`; extra complexity with `pg.Pool` |
| **Schema/DB-per-tenant** | one schema/db per tenant | strongest isolation | heavy migration/ops cost; wrong for many small API tenants |

### What the local competitors actually do
- **R2R**: app-level — `owner_id` stamped on documents + carried into search
  filters (`shared/abstractions/document.py:98,185,277`,
  `shared/abstractions/search.py:25`). No RLS.
- **AnythingLLM**: app-level — workspace scoping enforced in the Node/Prisma
  layer; queries filter by `workspaceId`. No RLS.

**Both direct competitors use application-level scoping, not RLS.**

### Recommendation
**App-level repository scoping as the primary mechanism** (KISS, matches both
competitors + the existing `Postgres*Repository` pattern), with RLS available as
an **optional later defense-in-depth layer** (belt-and-suspenders, not required to
close the IDOR gap). The discipline risk (forgotten filter) is mitigated by making
`tenantId` a **mandatory parameter** of every repository read/write — a missing
argument becomes a compile error in TypeScript, not a silent leak.

## (C) Tenancy granularity

- **R2R** = per-user `owner_id` (user IS the tenant; each key ≈ a user).
- **AnythingLLM** = `workspace` + `workspace_users` M:N membership (human teams).

**LoopKnowledge is API-first / machine-to-machine** (REST + API keys, no human login
yet). So the tenant = **the account that owns the API key**. No human "user" or
membership join is needed now.

### Recommendation
- A `tenant` (account/project) owns collections. `api_keys.tenant_id → tenant`.
- **Anchor `tenant_id` on `collections` (the cascade root)** and **denormalize it
  onto `documents`** for direct query scoping (R2R does exactly this with
  `owner_id`). `chunks`/`embeddings` inherit transitively via document/collection
  joins — no own column needed now (add later only if RLS is adopted).
- **Defer** the workspace/membership (multi-human-user-per-tenant) model — that is
  a later feature, orthogonal to closing the IDOR gap.

## Implications for the remaining grill decisions

- **Q3 granularity:** `tenant_id` on `collections` + denormalized on `documents`;
  tenant = api-key owner; no membership join yet.
- **Q4 enforcement:** app-level repository scoping (mandatory `tenantId` param);
  RLS optional/later.
- **Q5 migration:** existing rows → a single `"default"` tenant (matches the
  dev-mode default from Q1).
- **Q7 cross-tenant response:** return **404** (not 403) to avoid leaking
  resource existence across tenants — standard for object-level authz.
