# Review: r4-api-workspace-members (Slice 2 — workspace members + RBAC)

**Date:** 2026-06-17
**Diff base:** `9b037d0` (last Slice-1 commit)
**Reviewers (spawned agents):** 4 — architecture, tests, wiring+cross-validation, security/auth/api-design
**Code-quality audit:** PASS (`audits/r4-api-workspace-members-code-quality-2026-06-17.md`)

## Pass 1 verdict: NEEDS_FIXES

Findings: BLOCKER 0 · HIGH 4 · MEDIUM 4 · LOW 3 · INFO many.

The core authorization posture is sound (IDOR closed — every store WHERE is workspace-scoped; default-deny `?? 'member'`; `requireRole('admin')` on all 7 management routes after auth; secrets hash-only/returned-once/never-logged; migration 0004 idempotent with role CHECK). But four HIGH findings block merge.

### HIGH findings (must fix)

#### F-auth-3 — Privilege escalation via cross-member key minting
- **Found by:** auth (HIGH), tests (F-test-1 HIGH), wiring/xval (F-xval-1)
- **File:** `packages/api/src/server/handlers/api-keys.ts:33-46`
- `POST /v1/api_keys` accepts an arbitrary `user_id` from the body and passes it to `repository.create` with NO membership validation. The plan's documented `422` ("user_id not a member → 422") is unimplemented; the handler comment "validated against workspace membership in P4" is **stale** (P4 never touches this path). Because the key's role is later resolved via the `workspace_users` join, an **admin can mint a key bound to an owner's `user_id` and self-escalate to owner.**
- **Action:** validate `user_id` membership on mint → 422 when not a member; forbid minting a key whose target member outranks the caller → 403. Correct the stale comment. Add contract tests.

#### F-auth-2 — Last-owner invariant TOCTOU race (PG)
- **Found by:** auth (HIGH), architecture (F-arch-8 INFO, plan-acknowledged)
- **File:** `packages/api/src/server/store/members-store-pg.ts:107-145`
- `setRole`/`remove` do `ownerCount()` then mutate in separate statements with no transaction/lock. Concurrent demote/remove on a 2-owner workspace can leave the workspace **ownerless → permanent management lockout**. The file comment defers to "Slice-3" but no ADR tracks the blast radius.
- **Action:** make the guard atomic (transaction + `SELECT … FOR UPDATE` on owner rows) OR an ADR documenting the deferral. Chosen: fix atomically.

#### F-auth-1 — DB-down returns 500, not the plan's 503
- **Found by:** auth (HIGH, contract axis)
- **File:** `packages/api/src/server/auth/api-key-pg-verifier.ts:39`, `middleware.ts:98`
- The role-join lookup has no error handling; a Postgres outage surfaces as a generic 500. **Security invariant holds** (fails CLOSED — no Principal set, no fail-open to owner), but the plan requires an explicit 503.
- **Action:** translate infra errors to 503 `service_unavailable` in the middleware; regression test with a throwing verifier asserting 503 + no owner grant.

#### F-test-2 — "legacy key → owner" role unasserted
- **Found by:** tests (HIGH)
- **File:** `packages/api/src/server/auth/bearer-verifier.test.ts`
- `bearer-verifier.test.ts` only asserts `verify()` (boolean); no test calls `resolvePrincipal()` to confirm the legacy key resolves to `{workspaceId:'default', userId:'default-owner', role:'owner'}` — the contract the whole "existing deployments keep working as owner" promise rests on.
- **Action:** add a unit test asserting `resolvePrincipal` returns the owner Principal (and `null` for a wrong key).

### MEDIUM findings

- **F-auth-4** — `members-store-pg.addByEmail` duplicate-membership race surfaces a raw PK violation as 500 instead of 409. Fix with `onConflictDoNothing()` + empty-return → 409.
- **F-wiring-1** — the two new PG stores (`api-keys-store-pg.ts`, `members-store-pg.ts`) have no PG-boundary integration test, despite repo precedent (`collections-pg`, etc.). Add `LOOPKNOWLEDGE_PG_URI`-gated integration tests.
- **F-arch-6** — store layer imports `WorkspaceRole` + `hashApiKey` from the auth layer (store→auth coupling). Advisory; relocate to a neutral shared module in a future slice.
- **F-test-4** — several tests bundle multiple behaviors per `it()` (testing.md §3). Split/rename.

### LOW / INFO (logged, non-blocking)

- **F-wiring-2 / pillar (c)** — no runtime metric/audit log on key mint/revoke + member role changes. Consistent codebase-wide absence; track an observability slice.
- **F-test-5** — owner/admin regression rows assert only `!= 403` (not 2xx). Acceptable; per-endpoint tests cover success.
- **F-xval-2 / F-arch-7** — role-default asymmetry (PG `?? 'member'` vs dev/legacy `owner`) — correct by design (migration backfill closes the gap); stale `member_already_exists` mapping symmetry.
- **F-auth-5** — dev-mode + legacy → owner grants: documented (plan Drawbacks #2), acceptable for alpha; must never reach prod.

## Cross-validation summary

All 6 phases MET against their Coverage-Matrix claims (verified: default-workspace owner seed in migration 0004; legacy `LOOPKNOWLEDGE_API_KEY → owner` in bearer-verifier.ts). Caller pillar CLEAN — both route groups registered in `app.ts`; no dead exports.

## Quality gates (pass 1)

- api: 448 tests pass / 35 skip / 3 todo · typecheck clean · lint clean (new files)
- core: 501 tests pass · typecheck clean
- code-quality: PASS

---

_Pass 2 (post-fix) appended below after the HIGH/MEDIUM findings are absorbed._
