---
slug: r4-api-workspace-isolation
date: 2026-06-17
questions_asked: 5
decisions_resolved: 11
verdict: READY_FOR_PLAN
---

# Grill: Workspace isolation (multi-tenant flat, API-first) — Slice 1

Goal: close the IDOR gap (any shared-key caller reads/modifies any object by ID)
so the server no longer needs `LOOPKNOWLEDGE_ACK_NO_AUTH=1`, enabling safe multi-tenant
production use. Scoped to **Slice 1** (machine/api-key tenancy). Slice 2
(human members + roles) is a separate future topic.

## Codebase facts (codebase-first)

- `AuthVerifier.verify(token): Promise<boolean>` — no principal today.
- No table has owner/tenant; `collections` is the cascade root
  (`documents.collection_id → collections`, `chunks → documents`,
  `embeddings → chunks`).
- Single `LOOPKNOWLEDGE_API_KEY`; fail-closed boot guard requires `LOOPKNOWLEDGE_ACK_NO_AUTH=1`.

## Product vision (user)

"Supabase for RAG" — interpretation **(a)**: flat workspace + multiple human
members (Supabase organization model). The customer's OWN end-users are OUTSIDE
LoopScale's tenancy (the customer's app manages them). NOT nested/reseller tenancy.

## Decision tree resolved (Slice 1)

1. **Principal source** — API-key→workspace; `AuthVerifier` resolves
   `Principal { workspaceId }`. OIDC/human-login is a later backend feeding the
   same Principal.
2. **Key storage** — Postgres `api_keys (id, workspace_id, key_hash, name,
   created_at, revoked_at, last_used_at)`; lookup by `key_hash = SHA-256(key)`
   unique index; raw key shown once; never persisted.
3. **Tenancy granularity** — tenant = workspace (the api-key owner). `workspace_id`
   on `collections` (anchor) + denormalized on `documents`; `chunks`/`embeddings`
   inherit via join. NO membership join in Slice 1.
4. **"Clients having clients"** — option (a) flat workspace + human members
   (deferred to Slice 2). End-users of the customer are out of scope.
5. **Slicing** — TWO slices. Slice 1 `r4-api-workspace-isolation` (this) ships
   first: workspaces + api_keys + workspace_id + Principal + repo scoping +
   migration + remove ACK_NO_AUTH. Slice 2 `r4-api-workspace-members`
   (users + workspace_users M:N + roles + human auth) layers on later.
   Column named `workspace_id` (product vocabulary).
6. **Enforcement** — app-level repository scoping; `workspaceId` is a MANDATORY
   parameter of every repository read/write (missing arg = TS compile error).
   RLS optional/later defense-in-depth.
7. **Migration** — create `"default"` workspace; backfill existing
   collections/documents → `"default"`; legacy `LOOPKNOWLEDGE_API_KEY` resolves to the
   `"default"` workspace (compat bridge); column nullable → backfill → NOT NULL.
8. **Scope** — all `/v1/*` object endpoints (collections, documents, retrievals,
   answers, webhooks, chunks); healthz + openapi.json stay exempt;
   `webhook_endpoints` also gets `workspace_id`.
9. **Cross-tenant response** — 404 (not 403); never leak resource existence.
10. **Dev/no-auth mode** — no `LOOPKNOWLEDGE_API_KEY` + empty `api_keys` → single
    `"default"` workspace; with one tenant there is no cross-tenant IDOR, so the
    `LOOPKNOWLEDGE_ACK_NO_AUTH` boot guard is REMOVED.
11. **API-key shape** — SHA-256 hash + unique index; raw shown once; revoke via
    `revoked_at`; multiple keys per workspace; `last_used_at` async-updated.

## Prior-art consulted

- Local: R2R (per-resource `owner_id`, app-level) + AnythingLLM (workspace +
  workspace_users M:N, app-level) — both use app-level scoping, NOT RLS.
  (`knowledge-base/discoveries/blueprints/tenancy-authz-prior-art.md`)
- Web `/deep-research` (run wf_aee6500a-94d) FAILED on transient rate-limiting
  (0 sources). API-key (Stripe/Unkey) + RLS-vs-app-level synthesis is from
  established engineering knowledge, flagged in the prior-art note.

## Reusable pattern

Extracted to `knowledge-base/discoveries/blueprints/workspace-isolation-pattern.md`
(stack-agnostic, for porting to adjacent projects).

## Q&A log

### Q1: How does a request establish tenant identity?
**Recommended**: API-key→workspace; Principal{workspaceId}; dev → "default"; OIDC deferred.
**User**: Accepted.

### Q2: Where/how is the key stored?
**Recommended**: Postgres api_keys; SHA-256 key_hash unique index; never raw; revoked_at.
**User**: Accepted; then requested competitor deep-research.

### Q3: Tenancy granularity/anchor?
**Recommended**: workspace_id on collections + denormalized on documents; no membership join.
**User**: Override — wants workspace_users (vision: "Supabase for RAG", clients having clients).

### Q4: What does "clients having clients" mean?
**Recommended**: (a) flat workspace + human members; end-users out of scope.
**User**: Confirmed (a).

### Q5: Two slices, security first, column named workspace_id?
**Recommended**: Yes — Slice 1 workspace-isolation (security) now; Slice 2 members later.
**User**: Accepted.

### Q6–Q11 (final consolidation): enforcement=app-level; migration→default+legacy-key bridge; scope=all /v1 objects; 404 cross-tenant; dev→default workspace, remove ACK_NO_AUTH; SHA-256 key shape.
**User**: Set goal to execute the full discover→plan→implement→review cycle for r4-api-workspace-isolation (= ratification of the resolved tree).
