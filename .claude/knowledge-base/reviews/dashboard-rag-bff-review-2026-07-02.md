# Review — dashboard-rag-bff (M17) — looprag slice

**Date:** 2026-07-02
**Slug:** dashboard-rag-bff · **milestone_id:** M17 (edge-integration) · **Repo:** looprag
**Verdict:** READY_TO_MERGE

## Scope

The looprag slice of M17: `GET /v1/analytics` moves from `requireRole('admin')` to
`requireScopeOnPrincipal('rag:read')` — aligned with loopmem's `memory:read`-gated dashboard metrics
(`loopmem app.ts:368`), so the loop-console read-only dashboard BFF can reach it with a minted per-tenant
read key. Consolidated 4-repo review:
`loop-console/.claude/knowledge-base/reviews/dashboard-rag-bff-review-2026-07-02.md`.

## Result

Two parallel specialist agents on the full change returned **SECURITY_CLEAN** + **CROSS_VALIDATION CLEAN**.
For this repo specifically:

- **Analytics scope loosening is SAFE:** analytics aggregates ONLY the caller's own workspace
  (`getPrincipal(c).workspaceId`; `workspace_id==tenant_id`) — no cross-tenant read. `/v1/members` +
  `/v1/api_keys` (genuine management surfaces) STAYED admin-role-gated (no collateral change).
- **Tests have real teeth:** `analytics.test.ts` (member+rag:read → 200, workspace-scoped, rag:write-only →
  403, malformed since → 422); the contract tests were correctly re-split (`per-verb-scope`: members/api_keys
  stay 403 for a data key, analytics now 200); `router-scope-completeness` re-points analytics to the scope
  axis (un-gating it fails the build) + the role-axis negative control re-pointed to `/v1/members` (retains teeth).

## Gates

- `pnpm --filter looprag-api exec vitest run` — **770 passed** / 91 skipped / 3 todo (exit 0).
- `tsc --noEmit` — **0** · `eslint` — 0 errors.
- Commits on `develop`, none on `main`, no Co-Authored-By, no secrets.

## Verdict

**READY_TO_MERGE** — the analytics gate now matches loopmem's read-scoped metrics precedent and is safe
(own-workspace read); the admin management surfaces are provably unchanged. See the consolidated report in
loop-console for the full 2-repo assessment.
