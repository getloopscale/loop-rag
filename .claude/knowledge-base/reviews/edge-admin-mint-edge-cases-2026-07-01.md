# Discover Edge Case Review — edge-admin-mint (M12)

Date: 2026-07-01
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/edge-admin-mint-plan.md
Research questions analyzed: 6
Edge cases found: 6 (MUST FIX: 2, SHOULD TEST: 2, DOCUMENT: 2)

## MUST FIX

### EC-1: the mint MUST bind `user_id = null` unconditionally — never the caller's userId
- **Affected question:** Q1, Q2
- **Family:** Permission / Interpretation
- **Scenario:** The existing `/v1/api_keys` create defaults `userId` to the caller's `userId`. If the admin mint reused that default, a minted key would bind to the CALLER's member row — and the pg-verifier role-join would resolve the CALLER's role (possibly `admin`/`owner`) for the minted key → the "role=member pin" is silently defeated and the minted data key could satisfy `requireRole('admin')` (escalation). This is the milestone's #1 risk.
- **Impact:** Escalation — a minted "data" key inherits admin/owner and reaches `/v1/api_keys` + `/v1/members`.
- **Suggested fix:** Q2's answer: the `mint` store method sets `user_id = null` UNCONDITIONALLY (no caller-userId fallback); the pg-verifier leftJoin miss → role `member` (M10/M11 verified). Test: minted key → 403 on `/v1/api_keys` + `/v1/members`.

### EC-2: minting for a foreign `workspace_id` FK-fails unless the workspace row exists
- **Affected question:** Q2
- **Family:** State / Resource
- **Scenario:** `api_keys.workspace_id` FK → `workspaces.id` (cascade). A platform-admin mint for a brand-new tenant (`workspace_id` not yet in `workspaces`) FK-violates on INSERT. The broker (M14) mints for tenants that may not have a workspaces row yet.
- **Impact:** 500 on the mint for any not-yet-seeded tenant — the Model-B provisioning path breaks.
- **Suggested fix:** Q2's answer: the PG `mint` ensures the workspace exists first — `INSERT INTO workspaces (id) VALUES ($ws) ON CONFLICT (id) DO NOTHING` in the same path before the api_keys INSERT. In-memory store: no FK, no-op. Document the upsert.

## SHOULD TEST

### EC-3: bootstrap mint MUST require an explicit `workspace_id` in the body
- **Affected question:** Q1, Q3
- **Suggested test:** the bootstrap synthetic Principal has a sentinel workspaceId (`default`); a platform-admin mint targets an arbitrary tenant, so the bootstrap POST MUST carry `body.workspace_id` (else 422 `missing_workspace_id`). Otherwise the first admin key silently binds to `default`. Test: bootstrap POST without `workspace_id` → 422; with it → 201 bound to that workspace.

### EC-4: anti-escalation covers BOTH axes (foreign workspace AND platform-admin scope)
- **Affected question:** Q1
- **Suggested test:** two independent guards — (a) `target_ws !== caller.workspaceId` requires `scopeSatisfies(caller.scopes,'rag:platform-admin')`; (b) `scopes.includes('rag:platform-admin')` requires the same. A `rag:admin` (non-platform) key: 403 on foreign-ws mint AND 403 on platform-admin-scope mint; 200 on own-ws data-scope mint. Test all three.

## DOCUMENT

### EC-5: consume-first burns the bootstrap token on a subsequent mint failure
- **Accepted risk / note:** consume-first (mark consumed → then mint) prevents the double-mint race (two concurrent bootstrap requests → only one flips the flag; the other gets 403). Trade-off: if the mint fails AFTER consume (e.g., invalid body), the bootstrap is spent and the operator must reset `admin_bootstrap.consumed=false` via SQL. This is the correct security/availability trade (never double-mint > never-burn). Document the reset procedure in the CHANGELOG/handler comment.

### EC-6: bootstrap requires a DB pool; empty-scopes mint is valid (no-widen)
- **Accepted risk / note:** the bootstrap bridge reads `admin_bootstrap` — with no pool (dev/in-memory) bootstrap is unavailable (returns null → 401), which is correct (bootstrap is a production provisioning path). An empty `scopes: []` mint produces a zero-access key (valid per M10 no-widen); the scope-validation rejects UNKNOWN scopes but allows `[]`.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 3 | 1 (EC-1) | 2 (EC-3,4) | 0 |
| Q2 | 2 | 2 (EC-1,2) | 0 | 0 |
| Q3 | 2 | 0 | 1 (EC-3) | 1 (EC-5) |
| (all) | 1 | 0 | 0 | 1 (EC-6) |

**Verdict:** DISCOVERY PLAN NEEDS ADJUSTMENT — 2 MUST FIX absorb into v1.1: EC-1 (`user_id=null` unconditional — the role-pin) + EC-2 (workspace upsert before mint). EC-3/EC-4 fold into the Q4 test plan; EC-5/EC-6 documented. Plan otherwise sound (4/4 corners, 6 ≤ 15; reference verified: theo-memory `admin-keys.ts` + `bootstrap-token.ts` both exist to copy).
