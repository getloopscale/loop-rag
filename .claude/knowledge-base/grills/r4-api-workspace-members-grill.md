---
slug: r4-api-workspace-members
date: 2026-06-17
questions_asked: 2
decisions_resolved: 2
verdict: READY_FOR_PLAN
---

# Grill: Workspace members + roles (Slice 2)

Builds on Slice 1 (`r4-api-workspace-isolation`, RELEASED-ready). Slice 1 created
`workspaces` + `api_keys` + per-workspace scoping. Slice 2 adds the human-member
+ role layer (the "Supabase org members" model from the Slice-1 grill Q4).

## Codebase facts (codebase-first)

- `api_keys` today: `(id, workspace_id, key_hash, name, created_at, revoked_at, last_used_at)` — NO role/user.
- `Principal` today: `{ workspaceId }`.
- No member/key-management endpoints exist; keys are seeded via SQL.

## Decisions

1. **Actor model = API key with role.** Keep the API key as the request
   credential (no human login this slice — sessions/OIDC deferred to Slice 3).
   Add `users` + `workspace_users` (M:N membership + role) as data managed via the
   API, and `api_keys.user_id`. `Principal` becomes `{ workspaceId, userId, role }`
   — `resolvePrincipal` joins api_key → workspace_users to derive the role. The
   legacy `LOOPKNOWLEDGE_API_KEY` → default workspace resolves to role `owner` so
   existing deployments can self-manage.
2. **Role scope = workspace management only.** Roles `owner > admin > member`.
   `owner`/`admin` may mint/revoke API keys and add/remove members. The RAG
   endpoints (collections/documents/retrievals/answers/webhooks/chunks) remain
   accessible to ANY workspace member regardless of role (data-write gating is a
   later slice — YAGNI here).

## Deferred (NOT this slice)

- Human login / sessions / OIDC / password / invite-email (Slice 3).
- Per-resource RBAC matrix (over-engineering for now).
- Data-write role gating (member read-only on collections/documents).

## Q&A log

### Q1: How does the human actor enter the flow?
**User decision:** API key with role (option A). Users + workspace_users + role; no human login.

### Q2: What does the role protect?
**User decision:** Workspace management only (mint/revoke keys + member mgmt = owner/admin); RAG open to any member.
