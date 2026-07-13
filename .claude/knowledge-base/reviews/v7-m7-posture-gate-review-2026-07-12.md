# Review: v7-m7-posture-gate

**Date:** 2026-07-12
**Reviewer:** independent fresh-eyes agent (adversarial)
**Verdict:** READY_TO_MERGE
**Findings:** 0 BLOCKER, 0 HIGH, 0 MEDIUM, 2 INFO (both disclosed, non-blocking)

## Outcome

ROADMAP-v7 M7 (reopened default-posture gate) emitted an **honest, correct, evidence-backed STAY-opt-in
verdict**. A live gate re-measured (same-run, real embeddings) the auto-selected router vs always-vector per
stratum: `global_sensemaking` router **0.3667** vs vector **0.7167**; `local_fact` 1.00/1.00; `multi_hop`
1.00/1.00 → `relax_condition_met=false` → **STAY**. The auto-selected router does NOT beat always-vector on
`global_sensemaking` — on this small entity-rich corpus vector already covers the corpus, so relaxing the
opt-in would REGRESS quality. The production `strategy:'global'` default is UNCHANGED; the gate never
auto-flips production (Rule 4 + out-of-scope #4); the audit records the next reopen trigger.

## DoD verification (all 4 met)

| DoD | Status | Evidence |
|---|---|---|
| Live gate computes whether auto-selected global beats always-vector without lf/mh regression | ✅ | same-run per-stratum measurement + `relax_condition_met` conjunction |
| Verdict audit: RELAX or STAY, evidence-backed, not a blanket flip | ✅ | dated audit records STAY + the per-stratum table (ADR-M7-2/3) |
| Default changes ONLY if RELAX; else stays opt-in + reopen trigger | ✅ | STAY → no `src/` diff; the reopen trigger recorded |
| Wiring triad: live integration test + verdict in a dated audit | ✅ | `v7-m7-posture-gate.integration.test.ts` (1/1 live) + the dated audit |

## Rigorous checks (verified by the reviewer)

- **Anti-pattern (M3 BLOCKER) ABSENT:** every audit/evidence field derived from `report.configs[...].by_stratum[...].recall_at_k`; grep for 0.3667/0.7167/STAY finds only the header-comment prose (documenting M2's prior numbers, unused in assertions); assertions validate interpolated structure.
- **`relax_condition_met` genuine conjunction:** `routerGs > vectorGs+1e-9 && routerLf >= vectorLf-1e-9 && routerMh >= vectorMh-1e-9` — would yield RELAX if the router beat vector; STAY correct (0.3667 < 0.7167).
- **Fair same-run + REAL embeddings:** the seed inserts real chunk embeddings (the M2 fix — vector_gs=0.7167 is genuine, NOT the M1 0-artifact); router + vector measured in ONE runEvaluation over the same graph.
- **Real router policy:** `createRouterRetriever(classifier, {global,vector,graph,hybrid})` dispatches via the shared `routerPolicy` (DRY with production).
- **Production unchanged:** `git show 3080816 --stat` = test + audit + evidence + M8 blueprint + CHANGELOG only; no `src/` diff; `LOOPKNOWLEDGE_QUERY_ROUTER` off-by-default; default strategy still vector.
- **Honest reading:** STAY presented as valid (Rule 3, ADR-M7-3), not spun/hidden; `outcome:partial` correct; reopen trigger stated.

## Findings (non-blocking, disclosed)

- **INFO** — small-N corpus (8 docs / 7 gold cases); disclosed in the audit + plan + CHANGELOG with the larger-corpus reopen trigger.
- **INFO** — router_gs=0.3667 is below M1/M2's 0.60; disclosed as LLM-extraction run-to-run variance (ADR-M7-1, plan risk #4) — the reason the gate re-measures same-run. Not hidden/contradictory.

## Spawned agents (audit trail)
- Independent fresh-eyes reviewer (adversarial; verified the conjunction, real embeddings, production-unchanged, anti-pattern absence, honesty).

## Handoff decision
READY_TO_MERGE — close M7 (checkbox flip + roadmap-run) and advance to M8 (the finale: dogfood + north-star + release).
