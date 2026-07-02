# Review — m20-register-capability (M20, ROADMAP-edge-integration) [TERMINAL]

**Date:** 2026-07-02
**Slug:** m20-register-capability · **milestone_id:** M20 · **Repos:** looprag + loopscale-data (docs)
**Commits:** looprag `35b7810` + `b9f6c8b` (review-fix) · loopscale-data `0e5669e`
**Verdict:** **READY_TO_MERGE**

## What M20 is

The terminal milestone of `ROADMAP-edge-integration.md` — register looprag as a graduated
**Level-2 (Model B)** capability and close the loop: a row in `loopscale-data/README.md § 1`, edge
pointers in looprag `CLAUDE.md`/`README.md`, and **ADR 0005** recording the Model-B decision +
the 6-invariant closure. Docs-only. The load-bearing rigor is **zero drift** — every claim cited
to shipped `file:line`.

## Specialist agents (2, parallel)

| Agent | Verdict (pre-fix) | Findings |
|---|---|---|
| zero-drift cross-validation (adversarial, code-vs-docs) | **READY_TO_MERGE** | 1 INFO (count phrasing) |
| DoD-completeness + registry-consistency | **NEEDS_FIXES** | 1 HIGH (inflated "verified" counts), 1 LOW (rewrite line ref) |

Both flagged the SAME defect (the ADR row-4 counts); one graded it blocking given M20's zero-drift
contract. **Both resolved in-cycle** → converged READY_TO_MERGE.

## Zero-drift verification (agent 1) — no load-bearing drift

Every path, scope, guard, and invariant citation resolves to real shipped code/config:

- **Edge path `/v1/rag`** — `rag-edge` router + `rag-rewrite` (`^/v1/rag/(.*)→/v1/$1`) in `loopscale-workspace dev/traefik/dynamic.yml`; `forward-auth-rag` mints per-tenant + Del-then-set (matches "customer key never reaches the service").
- **Every scope enforced** — `rag:read`/`rag:write`/`rag:delete`/`rag:admin` all appear in real `requireScopeOnPrincipal` guards; no docs-asserted scope is unenforced.
- **ADR 6-invariant table** — `middleware/auth.ts:104` (`requireScopeOnPrincipal`), `:30` (`getPrincipal`), `:124/:154` (`LOOPKNOWLEDGE_REQUIRE_CREDENTIAL` fail-closed, 401@172 + 503@213), `scope-hierarchy.ts:19-21` (`{'rag:platform-admin':['rag:admin']}`), M18 e2e + M19 dogfood files — all resolve.
- **Anti-escalation (most security-sensitive)** — `scopeSatisfies(['rag:platform-admin'],'rag:read')` is false: platform-admin implies only `rag:admin`, never a data verb → the gateway minting key is 403 on every data route. VERIFIED.
- **Honesty on invariant #6** — the ADR states the M18/M19 proof is READY_TO_MERGE, NOT on `main` (confirmed: the e2e file is on loop-console `develop`, not `main`). No overclaim.

## DoD completeness (agent 2) — 4/4 + consistency

| DoD item | Status |
|---|---|
| loopscale-data/README §1 lists looprag Level-2 + `/v1/rag` + scopes (matches loopmem row format) | PASS |
| looprag CLAUDE.md/README.md point at the edge integration + roadmap + ADR (public-copy voice preserved) | PASS |
| ADR 0005 — Model-B decision + 6-invariant closure, format matches ADR 0001, Status Accepted | PASS |
| CHANGELOG `[Unreleased] § Added` with `(#roadmap-M20)` | PASS |
| Cross-surface consistency (path + scopes identical across 4 surfaces) | PASS — zero contradictions |
| Plan quality (Coverage 4/4, Baseline real not fabricated) | PASS |
| Scope discipline (docs-only, no code/deps/unrelated edits) | PASS |

## Finding resolved in-cycle

| Sev | Finding | Resolution (commit `b9f6c8b`) |
|---|---|---|
| **HIGH** | ADR 0005 invariant-#4 row labeled scope-string reference totals (`rag:read ×21, write ×15, delete ×6, admin ×7`) as "verified `requireScopeOnPrincipal` references" — wrong for all four; on M20's load-bearing zero-drift contract | **FIXED** — corrected to the actual guard invocation counts `18/12/3/4` (37 total, non-test), relabeled "`requireScopeOnPrincipal('<scope>')` guard invocations". |
| LOW | ADR edge-path cited `ROADMAP-edge-integration.md:365` (the M20 checkbox) for the rewrite; the rule is at `:249,:254` | **FIXED** — pointer corrected; `dynamic.yml` remains the primary source. |

Post-fix re-verification: ADR shows `18/12/3/4`; no stale `×21/×15/×6/×7`, no stale `:365`.

## Verdict

**READY_TO_MERGE** — looprag is registered as a graduated Level-2 (Model B) capability across
loopscale-data + looprag docs, with all 6 invariants documented and each claim cited to shipped
source-of-truth. The one blocking defect (inflated guard counts) was corrected in-cycle; the docs
now carry zero drift. M20 is the terminal milestone: with M18/M19 (READY_TO_MERGE, release PRs in
flight) and M20, `ROADMAP-edge-integration.md` is fully delivered once the checkboxes flip
post-merge.
