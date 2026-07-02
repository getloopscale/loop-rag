# Edge Case Review — edge-fail-closed (M13 implementation plan)

Date: 2026-07-01
Plan analyzed: .claude/knowledge-base/plans/edge-fail-closed-plan.md
Tasks analyzed: 2 (T1.1, T2.1)
Cases found: 3 (EDGE: 1, NEGATIVE: 2 | MUST FIX: 0, SHOULD TEST: 2, DOCUMENT: 1)

> The DISCOVER-phase edge review already absorbed the design edges (strict true/1 parse, exempt-stays-exempt,
> gate-on-no-config-not-invalid-token, no verify-only branch). This review targets NEW implementation-level
> edges in the single gated-branch change.

## SHOULD TEST

### EC-1: an explicit `opts.requireCredential: false` MUST override a truthy env (`??` semantics)
- **Affected task:** T1.1
- **Kind:** NEGATIVE (config-precedence bug)
- **Scenario:** the default is `opts.requireCredential ?? parseRequireCredentialEnv(env)`. `??` falls through only on `null`/`undefined`, so `opts.requireCredential: false` correctly yields `false` even when `LOOPKNOWLEDGE_REQUIRE_CREDENTIAL=true`. But a naive `opts.requireCredential || parse(env)` would let the env RE-ENABLE require despite an explicit `false` override — breaking deterministic tests + any caller that intentionally disables it. Assert the `??` precedence.
- **Suggested test:** `bearerAuth(undefined, { requireCredential: false })` with `LOOPKNOWLEDGE_REQUIRE_CREDENTIAL='true'` in env at construction → no-config request resolves the dev-default (200), NOT 401 (the explicit `false` wins).

### EC-2: the gate must NOT leak to the present-`LOOPKNOWLEDGE_API_KEY` single-key path
- **Affected task:** T1.1
- **Kind:** NEGATIVE (over-broad gate)
- **Suggested test:** when `LOOPKNOWLEDGE_API_KEY` IS set (single-key mode) + `requireCredential=true`, the collapse branch is SKIPPED (`apiKey !== undefined`), so a valid bearer token still 200s and a missing header still 401s via the existing path — the new gate fires ONLY on the no-config branch. Assert: single-key mode + require + valid token → 200 (the CREDENTIAL_REQUIRED gate did not fire).

## DOCUMENT

### EC-3: `requireCredential` is hoisted at construction; `apiKey` stays a per-request read
- **Kind:** EDGE
- **Accepted risk / note:** the existing `bearerAuth` reads `readApiKey()` INSIDE the handler (per-request); M13 reads `requireCredential` ONCE at construction (hoisted, D3). These are intentionally different: `requireCredential` is static deployment config (hoist is perf-neutral + the `opts` seam makes tests deterministic), while the per-request `apiKey` read is pre-existing behavior left unchanged. Record so the implementer does not "consistency-refactor" the apiKey read into the hoist (out of scope, would change existing behavior).

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T1.1 | 1 (EC-3) | 2 (EC-1,2) | 0 | 2 (EC-1,2) | 1 (EC-3) |
| T2.1 | 0 | 0 | 0 | 0 | 0 |

**Verdict:** PLAN OK (with 2 SHOULD-TEST additions) — no MUST FIX; the design is a single well-scoped gated branch. EC-1 (`??` false-override) + EC-2 (single-key path not gated) fold into T1.1's TDD; EC-3 documented. Plan is sound (4/4 Coverage-Matrix items, blueprint-backed).
