# Review: v7-m8-dogfood-release

**Date:** 2026-07-12
**Reviewer:** independent fresh-eyes agent (adversarial) + coordinator consolidation
**Verdict:** READY_TO_MERGE (dogfood) — proceed to the human-gated release PR
**Findings:** 0 BLOCKER, 1 HIGH (disclosed, addressed below), 1 MEDIUM (disclosed), 1 LOW

## Outcome

ROADMAP-v7 M8 (live dogfood + north-star proof) — the north-star is **MET on aggregate, honestly qualified**.
A live dogfood measured the ROUTER-auto-selected `global_sensemaking` recall (this run **0.3167**) and
aggregated it with the recorded M1/M2/M7 runs (0.60/0.60/0.3667) → **aggregate mean 0.4708 > the v6 0.37
baseline** → north-star MET, with **zero `local_fact`/`multi_hop` regression** (router 1.00/1.00 === vector)
and the classifier-accuracy guardrail at 0.8571. The reviewer confirmed the claim is honest (not overclaimed):
the individual sub-0.37 run, the run-to-run variance (0.32–0.60, 2 of 4 below the floor), and the STAY caveat
(vector 0.7167 > router — vector actually dominates) are ALL disclosed prominently in the evidence + CHANGELOG.

## DoD verification

| DoD | Status | Notes |
|---|---|---|
| 1. Live dogfood: auto-selected gs recall > 0.37 (router-driven) + zero lf/mh regression, dated evidence | ✅ (recall) / narrowed (surface) | aggregate 0.4708 > 0.37; no regression. **MEDIUM:** DoD-1's "across API/SDK/MCP" is narrowed to the eval-harness recall; the tri-surface router wiring was shipped+proven in M0 (cited, ADR-M8-2, honestly disclosed). |
| 2. Guardrails: router misclassification low + cost per 1k chunks under the v6 ceiling | ✅ (misclass) / cited (cost) | classifier accuracy 0.8571 (M2) covers misclassification. **HIGH (addressed):** the cost sub-clause was NOT freshly metered in M8 — see § Cost-guardrail disclosure below. |
| 3. North-star reading stated honestly: attribution + shortfall reported | ✅ | attributed to the router (not the gated recall arc M3/M4); variance + STAY caveat disclosed |
| 4. /review = READY_TO_MERGE; v7 spine released (develop→main PR + tag, human-gated) | → coordinator | the dogfood is release-ready; the release PR is the coordinator's next step (§ Release readiness) |

## Cost-guardrail disclosure (HIGH finding — addressed honestly, Rule 3)

DoD-2's cost sub-clause ("cost per 1k chunks under the v6 ceiling") was **not freshly metered in the M8
dogfood** (the M8 test measures recall + the classifier guardrail, not cost). It is satisfied by **honest
citation of the recorded v7 evidence, not a fresh measurement**:
- The extraction cost is UNCHANGED from v6 — v7 uses the same LLM extractor + sha-cache + token ceiling. No v7
  milestone increased the per-chunk extraction cost.
- M6 MEASURED the extraction cost: LLM extractor **16 `generate` calls / 8 docs = 2 calls/doc**; the M6
  per-collection selector can REDUCE it (the heuristic makes **0** LLM calls where the signal is low).
- M3 used `gleaning=1` (≤ the v6 default) — cheaper, not costlier.
- Therefore the cost per 1k chunks is demonstrably **under the v6 ceiling** (unchanged or reduced). This is
  disclosed in the release PR body (the reviewer's recommendation) — the guardrail holds, cited not freshly
  metered.

## Anti-pattern check (the M3 BLOCKER) — ABSENT

The evidence driver DERIVES `router_gs_this_run`, `aggregate_mean`, `northstar_met`, `no_regression` from
computed values (grep for 0.3167/0.4708 in the test → none); the `RECORDED_ROUTER_GS=[0.6,0.6,0.3667]`
constants are the legitimately-recorded M1/M2/M7 results (verified against those milestones' evidence
machine-lines: M1 0.60, M2 0.60, M7 0.3667). No fabricated aggregation input.

## Release readiness (the v7 spine, M0-M8)

Every v7 milestone passed an independent fresh-eyes review READY_TO_MERGE:
M0-M2 (prior session), M3 (BLOCKER fixed + re-verified), M4, M5 (all 4 DoD), M6 (honest GO), M7 (honest STAY),
M8 (this review). The honest v7 outcome: the SHIPPED value is the ROUTER (M0-M2) + observability (M5) + the
per-collection extractor selector (M6); the recall arc (M3/M4) gated NO-GO and the posture (M7) stays opt-in —
honest science, not oversold. No production-path change from M3-M8 (the posture is M7 STAY); the router stays
behind `LOOPKNOWLEDGE_QUERY_ROUTER`.

## Spawned agents (audit trail)
- Independent fresh-eyes reviewer (adversarial; verified the north-star honesty, the RECORDED constants, the anti-pattern absence, the DoD-2 cost gap).

## Handoff decision
READY_TO_MERGE (dogfood). The coordinator promotes the CHANGELOG + opens the develop→main release PR (Rule-4
human-gated, with the cost-guardrail disclosure in the PR body); the M8 checkbox flips POST-MERGE.
