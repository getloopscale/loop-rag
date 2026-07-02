# Edge Case Review — edge-admin-mint (M12 implementation plan)

Date: 2026-07-01
Plan analyzed: .claude/knowledge-base/plans/edge-admin-mint-plan.md
Tasks analyzed: 6 (T1.1, T2.1, T3.1, T4.1, T4.2, T5.1)
Cases found: 4 (EDGE: 1, NEGATIVE: 3 | MUST FIX: 1, SHOULD TEST: 2, DOCUMENT: 1)

> The DISCOVER-phase edge review already absorbed the discovery edges (user_id=null role-pin, workspace
> upsert, bootstrap requires workspace_id, both anti-escalation axes, consume-first). This review targets
> NEW implementation-level edges in the task decomposition.

## MUST FIX

### EC-1: GET/DELETE/rotate must apply the SAME foreign-workspace anti-escalation as POST
- **Affected task:** T4.2
- **Kind:** NEGATIVE (cross-tenant access)
- **Scenario:** T4.1 (POST) guards `target_ws !== caller.workspaceId ⇒ require platform-admin`, but T4.2 (GET/DELETE/rotate) says "`list(target_ws)`" without defining `target_ws` or its guard. If GET/DELETE/rotate accepted a `?workspace_id` (or `:id` from another workspace) without the platform-admin check, a plain `rag:admin` key could list/revoke/rotate ANOTHER tenant's keys — a cross-tenant IDOR on the admin surface.
- **Impact:** Cross-tenant key enumeration/revocation by a non-platform admin — a tenancy-isolation breach.
- **Suggested fix:** T4.2 — `target_ws = query.workspace_id ?? principal.workspaceId`; if `target_ws !== principal.workspaceId` require `scopeSatisfies(principal.scopes,'rag:platform-admin')` (else 403), identical to POST. `revoke`/`rotate` remain scoped to `target_ws` so a foreign `:id` → 404. Test: a `rag:admin` key with `?workspace_id=other` → 403; its own → 200.

## SHOULD TEST

### EC-2: rotate must fail 404 (not mint an orphan) when the old id is unknown/foreign
- **Affected task:** T4.2
- **Kind:** NEGATIVE
- **Suggested test:** `rotate` reads the old key's scopes from `list(target_ws)`; if the `:id` is not in that tenant's keys → 404 BEFORE minting (never mint a new key for a non-existent/foreign old id). Test: rotate an unknown id → 404, no new key minted.

### EC-3: unknown/empty scopes + platform-admin-only mint
- **Affected task:** T4.1
- **Kind:** EDGE + NEGATIVE
- **Suggested test:** `scopes: []` → 201 (zero-access key, valid per M10 no-widen); `scopes: ['rag:bogus']` → 422 `unknown_scope`; `scopes: ['rag:admin']` minted by a platform-admin → 201 (admin scope is mintable by platform-admin). Assert the 422 lists the offending scope.

## DOCUMENT

### EC-4: bootstrap bridge requires a pool; without one the bootstrap token is inert
- **Kind:** NEGATIVE
- **Accepted risk:** the verifier bridge calls `isBootstrapAllowed(pool)`; with no pool (dev/in-memory) the bootstrap branch is skipped → the token resolves `null` → 401. Correct — bootstrap is a production provisioning path. Contract tests that exercise bootstrap inject a stub verifier that returns the synthetic platform-admin Principal (they don't need the real pool). Document that unit/contract coverage of the handler's consume-first uses a stub Principal + a stub `consumeBootstrap`.

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T4.1 | 1 (EC-3) | 1 (EC-3) | 0 | 1 (EC-3) | 0 |
| T4.2 | 0 | 2 (EC-1,2) | 1 (EC-1) | 1 (EC-2) | 0 |
| (bridge) | 0 | 1 (EC-4) | 0 | 0 | 1 (EC-4) |

**Verdict:** PLAN NEEDS ADJUSTMENT — 1 MUST FIX (EC-1: GET/DELETE/rotate apply the same foreign-workspace anti-escalation as POST — closes a cross-tenant IDOR). EC-2/EC-3 fold into T4.1/T4.2 TDD; EC-4 documented. Plan otherwise sound (5/5 Coverage-Matrix items, blueprint-backed).
