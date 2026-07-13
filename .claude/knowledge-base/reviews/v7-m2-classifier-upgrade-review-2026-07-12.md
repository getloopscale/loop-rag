# Review: v7-m2-classifier-upgrade

**Date:** 2026-07-12
**Reviewers (spawned agents):** 1 fresh-eyes (honesty/bounding/policy-DRY/seed/cross-validation, `a2305f6ea9eec6133`)
**Findings:** READY_TO_MERGE (1 HIGH — fixed; 2 LOW; 1 INFO)
**Verdict:** READY_TO_MERGE

## Milestone

ROADMAP-v7 M2 — classifier upgrade + routing-policy expansion. Plan
`.claude/knowledge-base/plans/v7-m2-classifier-upgrade-plan.md` (SHIPPABLE 98.0), blueprint
`.claude/knowledge-base/discoveries/blueprints/v7-m2-classifier-upgrade-blueprint.md`. Commits `14b7d69`
(plan) → `5099f2e` (T0.1 LLM classifier + shared policy) → `d49f0bd` (T1.1 policy swap both routers + seed
embed fix + live harness) → `4bf967a` (TF.1 evidence + honest CHANGELOG) → `1ba2e70` (review fix: data-driven
evidence honesty).

## The result — MIXED, honestly reported

**(A) The classifier upgrade WORKED:** the LLM classifier raised classification accuracy **0.7143 → 0.8571**
(multi_hop recall **0.00 → 0.50** — it correctly discriminates the semantic multi_hop questions the heuristic
couldn't). The DoD's "raise accuracy to the target" is met.

**(B) The policy expansion did NOT pay off:** with fair (real) chunk embeddings, **`hybrid` dominates every
stratum** (global_sensemaking 0.72, multi_hop 1.00). The expanded per-class policy is SUBOPTIMAL on this small
entity-rich corpus — routing multi_hop→graph (0.25) is far worse than hybrid (1.00); gs→global (0.60) < hybrid
(0.72). The upgraded router **holds the M1 floor with no regression** (0.60/0.50/1.00 ≥ M1's 0.60/0.00/0.00)
but does NOT beat a single strong retriever. Per-class routing has no measured recall payoff here — a valid
gated outcome (ADR-M2-4, pre-registered in the plan before the run).

## The honesty (Rule 3) — the crux, verified PASS

The reviewer's most important check: is the mixed result reported truthfully without spinning the classifier
win to hide the policy failure? **PASS, unambiguously.** The evidence `outcome: partial` (not `pass`); the
per-stratum table shows hybrid winning in dedicated columns; the "Honest reading" states the policy is
SUBOPTIMAL + the premise refuted; the CHANGELOG leads with "**mixed, honestly reported**". ADR-M2-4 pre-registered
the honest gated outcome before the run (designed-in honesty, not retrofit).

## Findings → resolutions

| Sev | Finding | Resolution |
|---|---|---|
| HIGH | the live harness hardcoded `outcome: pass` + an optimistic reading → a re-run would overwrite the (manually-corrected) honest evidence with a misleading `pass` (a Rule-3 footgun in the reproducible artifact) | `1ba2e70` — the driver now DERIVES `outcome` from the data (`partial` when any explicit strategy beats router_v2 on any stratum) + writes the honest per-stratum reading + refuted-premise automatically. Every re-run stays honest without a manual patch. |
| LOW | inflated test count in the T0.1 commit message ("12" vs actual 6 classifier + 1 policy) | Cosmetic; the plan/DoD correctly say 6; the tests are meaningful. |
| LOW | a filtered api test run showed a `pipeline.answer` fixture-leak flake; full runs clean (1349 pass) | Pre-existing subset-isolation artifact, not an M2 defect. |
| INFO | "no regression" is trivially true against a depressed M1 floor (mh/lf were artifactually 0) | Disclosed honestly in the evidence. |

## Verified invariants (against the real code)

- **LLM classifier bounded:** one `generate` call/query (temp 0); sha-cache short-circuits repeats to zero LLM (`cache_hit_skips_llm` asserts `calls()===1`); token ceiling fails CLOSED to the heuristic (`ceiling_degrades` asserts `calls()===0`); heuristic fallback on empty/null-parse/thrown-error. `parseClass` handles a class buried in prose + returns null → fallback. 6 behavioral unit tests.
- **Policy DRY (ADR-M2-2):** both routers import the shared `routerPolicy`; no divergence. Production router still honors explicit strategy, fails soft, off-by-default.
- **Seed embed fix (ADR-M2-3):** real OpenAI chunk embeddings (text-embedding-3-small, 1536) inserted into `embeddings`; runtime `embeddings > 0` assertion; vector/hybrid now a fair baseline.
- **On shipping the known-suboptimal opt-in policy:** acceptable, not a blocker — the router is off by default; the suboptimality is corpus-dependent (the v5-M20 premise held on the earlier corpus); the honest docs name the reopen condition + defer the data-driven policy to M6; the classifier win is the retained deliverable.

## Evidence (100% functional)

- Unit: `llm-query-classifier.test.ts` 6/6, `router-policy.test.ts` 1/1, `router-retriever.test.ts` 2/2, `query-router.test.ts` 6/6.
- Live: `v7-m2-router-upgrade.integration.test.ts` 1/1 (real PG + OpenAI, real embeddings); evidence records the LLM accuracy + per-stratum recall + the honest suboptimality finding.
- Suites: core 850/850, 0 type errors; api 1349 pass; typecheck 0 both packages; lint 0 errors.

## Handoff decision

**READY_TO_MERGE** — no BLOCKER, the one HIGH fixed, honesty verified end-to-end. The classifier upgrade is a
real accuracy win (retained); the policy expansion's null payoff is a valid, honestly-reported gated outcome.
Delivered on `develop`. Next: **M3 — recall quality (entity-type taxonomy + gleaning-depth tuning)** — but the
M2 finding reframes M3/M6: on this corpus hybrid already dominates, so the lever is a **data-driven per-collection
policy** (M6) more than raw recall; M3's recall-quality work should be measured against the hybrid ceiling.

## Spawned agents (audit trail)

- `a2305f6ea9eec6133` — M2 honesty/bounding/policy-DRY/seed/cross-validation review (READY_TO_MERGE, HIGH-1 flagged + since fixed).
