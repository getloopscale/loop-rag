# Edge Case Review — connector-foundation (implementation plan) + deps-audit

Date: 2026-07-03
Plan analyzed: .claude/knowledge-base/plans/connector-foundation-plan.md
Tasks analyzed: 9 (T1.1, T1.2, T2.1, T2.2, T3.1, T4.1, T4.2, T4.3, T5.1)
Edge cases found: 4 (MUST FIX: 0, SHOULD TEST: 2, DOCUMENT: 2)

## deps-audit (Mode 2 — plan-bound)

| Package | Version | OSV result | Verdict |
|---|---|---|---|
| `googleapis` | `^173` | 0 vulns (CLEAN) | PASS |
| `google-auth-library` | `^10` | 0 vulns (CLEAN) | PASS |

Both new deps are official Google packages, actively maintained, CVE-clean at the current major (verified via `api.osv.dev` 2026-07-03). Rule-9 rationale present in the plan (hand-rolled OAuth/Drive REST rejected). **deps-audit verdict: PASS.**

## MUST FIX

(none — Coverage 10/10; ADRs D1/D2/D3 carry rejected alternatives; failure scenarios cover Google OAuth + Drive + Postgres; the boundary ADR (D2) resolves the data-plane-vs-edge question with the v1 split + the M13 migration path.)

## SHOULD TEST

### EC-1: the OAuth `refresh_token` is a long-lived credential — a rotation/expiry-of-the-refresh-token itself (not just the access token) must fail-closed
- **Affected task:** T2.2
- **Family:** State machine / security
- **Scenario:** T2.2 covers access-token refresh + a revoked refresh_token (`invalid_grant`). But a refresh_token can also silently expire (Google expires unused refresh_tokens after 6 months, or on password change). The connection must transition to a re-auth-required state, not loop.
- **Suggested test (fold into T2.2):** `test_oauth_expired_refresh_token_flips_status_and_stops_syncing()` — an expired refresh_token → status `expired` → the sync worker skips the connection until re-auth (no infinite retry).

### EC-2: a sync that ingests hundreds of Drive files must not hold all content in memory at once
- **Affected task:** T4.2
- **Family:** Resource / scale
- **Scenario:** `discover` yields an `AsyncIterable<SourceRef>` (good — streaming), but if the sync collects all `fetch` results before ingesting, a large Drive blows memory. The sync must process file-by-file (fetch → resolveIngest → next), not batch.
- **Suggested test (fold into T4.2):** assert the sync processes sources one at a time (a spy confirming `resolveIngest` is called incrementally as `discover` yields, not after collecting all) — bounds memory to one file.

## DOCUMENT

### EC-3: v1 OAuth routes live in theo-rag (app secret from env) — a deliberate divergence from blueprint D2's "edge owns the redirect"
- **Accepted risk:** ADR D2 chose the v1 split (vault + OAuth routes in theo-rag, app secret env) to keep M12 independently shippable with no cross-repo blocker. This diverges from the blueprint's ideal "edge owns the browser redirect". Documented in D2 with the M13 migration path (move the vault to the edge when a credential service exists). Not a defect — a scoped v1 decision.

### EC-4: AC-executability soft-floor (plan-confidence 0.75 < 0.80) is a heuristic caveat, not a real gap
- **Accepted risk:** `/plan-confidence` verdict is SHIPPABLE_WITH_CAVEATS (70) with the `vague_acceptance_criteria` soft floor at acceptable_ratio 0.75. Every AC in the plan is test-backed (each names a concrete `pnpm ... test <slug>`). The checker's own docstring states the linguistic heuristic can false-positive; the concurrency + coverage + fabrication + ADR-alternative hard checks all pass. Proceeds to `/implement` (cycle-plan: ≥ SHIPPABLE_WITH_CAVEATS is a valid implement gate).

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T2.2 | 1 | 0 | 1 (EC-1) | 0 |
| T4.2 | 1 | 0 | 1 (EC-2) | 0 |
| D2 (plan-wide) | 1 | 0 | 0 | 1 (EC-3) |
| plan-confidence | 1 | 0 | 0 | 1 (EC-4) |

**Verdict:** PLAN OK — 0 MUST-FIX; deps-audit PASS (both new deps CVE-clean). The 2 SHOULD-TEST items (refresh-token-expiry fail-closed; file-by-file streaming sync) are folded into the T2.2 + T4.2 RED sets during `/implement`. Proceeds to `/implement`.
